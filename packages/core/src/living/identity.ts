// Entity identity for the Living Ocean (E-003, ADR R2-001).
//
// Two different things identify an entity, and they must never be confused:
//
//   EntityId  – stable, permanent, never reused inside one world. It is what
//               commands, logs, observations, saved files and people refer to.
//   Handle    – { slot, generation }: a cheap, checkable runtime reference into
//               the slot table. A slot is recycled after removal, and its
//               generation is bumped, so an old handle stops resolving instead
//               of silently pointing at a different entity.
//
// Neither is a storage position. The slot table maps a live slot to the entity's
// current dense index; that index may change at any time (Swap-and-Pop), which is
// why nothing outside storage.ts may keep one.

/**
 * Stable entity identity. Conceptually uint64 (E-003); represented as a JS safe
 * integer in [1, 2^53 - 1]. See ADR R2-001 for why this is enough and how to widen it.
 */
export type EntityId = number;

/** Checkable runtime reference. Both fields are uint32. */
export type Handle = Readonly<{ slot: number; generation: number }>;

/** One slot-table row as stored in a snapshot. `entityId` is null when the slot is free or retired. */
export type SlotRecord = { generation: number; entityId: EntityId | null };

/** Serialized identity allocator state (snapshot schema 2). */
export type IdentitySnapshot = {
  /** Next EntityId to hand out. Every live or past id is smaller. */
  nextEntityId: EntityId;
  /** Slot table, indexed by slot number. */
  slots: SlotRecord[];
  /** Free list, used as a stack: the last element is reused first. */
  freeSlots: number[];
};

export const UINT32_MAX = 0xffffffff;
/** First generation a slot gets. 0 is never a live generation, so a zeroed handle never resolves. */
export const FIRST_GENERATION = 1;
/** A slot whose generation reaches this value is retired instead of being reused (no wraparound). */
export const LAST_GENERATION = UINT32_MAX;

export const isEntityId = (n: unknown): n is EntityId => Number.isSafeInteger(n) && (n as number) >= 1;
const isUint32 = (n: unknown): n is number => Number.isInteger(n) && (n as number) >= 0 && (n as number) <= UINT32_MAX;

function check(ok: unknown, message: string): asserts ok {
  if (!ok) throw Error(message);
}

/**
 * Generational slot table with a free list.
 *
 * Invariants:
 *  - a slot is live iff `entityId[slot] !== null`;
 *  - a free slot is in the free list exactly once; a retired slot (generation
 *    exhausted) is in neither state and is never handed out again;
 *  - generations only increase, so a released handle can never become valid again.
 *
 * Complexity: allocate, release, resolve are O(1) time and O(1) extra space
 * (amortized for allocate when the table grows).
 */
export class SlotTable {
  #generation: number[] = [];
  #entityId: (EntityId | null)[] = [];
  /** Dense index of the live entity in its kind's store. Runtime only, never serialized. */
  #dense: number[] = [];
  #free: number[] = [];
  #nextEntityId: EntityId = 1;

  get nextEntityId() { return this.#nextEntityId; }
  get capacity() { return this.#generation.length; }

  /** Reserve the next EntityId. Throws rather than ever reusing an id. */
  issueEntityId(): EntityId {
    check(this.#nextEntityId < Number.MAX_SAFE_INTEGER, 'ID exhausted');
    return this.#nextEntityId++;
  }

  /** Bind `id` to a slot (recycled from the free list first) and return its handle. */
  allocate(id: EntityId, denseIndex: number): Handle {
    check(isEntityId(id) && id < this.#nextEntityId, 'Entity id was not issued by this table');
    const reused = this.#free.pop();
    const slot = reused ?? this.#generation.length;
    if (reused === undefined) {
      check(slot <= UINT32_MAX, 'Slot table exhausted');
      this.#generation.push(FIRST_GENERATION);
      this.#entityId.push(null);
      this.#dense.push(-1);
    }
    this.#entityId[slot] = id;
    this.#dense[slot] = denseIndex;
    return { slot, generation: this.#generation[slot]! };
  }

  /**
   * Free a live slot. Its generation is bumped so every existing handle to it is stale.
   * A slot that would need a generation beyond LAST_GENERATION is retired, not wrapped.
   */
  release(handle: Handle) {
    check(this.isLive(handle), 'Stale or invalid handle');
    const { slot } = handle;
    this.#entityId[slot] = null;
    this.#dense[slot] = -1;
    if (this.#generation[slot]! >= LAST_GENERATION) return; // retired
    this.#generation[slot]!++;
    this.#free.push(slot);
  }

  /** True only for the exact current generation of a live slot. */
  isLive(handle: Handle | undefined): boolean {
    if (!handle || !isUint32(handle.slot) || !isUint32(handle.generation)) return false;
    return handle.slot < this.#generation.length
      && this.#generation[handle.slot] === handle.generation
      && this.#entityId[handle.slot] !== null;
  }

  entityIdOf(handle: Handle): EntityId | undefined {
    return this.isLive(handle) ? this.#entityId[handle.slot]! : undefined;
  }

  denseIndexOf(handle: Handle): number | undefined {
    return this.isLive(handle) ? this.#dense[handle.slot] : undefined;
  }

  /** Called by storage after Swap-and-Pop moved a live entity to a new dense index. */
  moveDense(slot: number, denseIndex: number) {
    check(this.#entityId[slot] !== null, 'Cannot move a free slot');
    this.#dense[slot] = denseIndex;
  }

  /** Current handle for a live slot (storage keeps slot numbers, not handles). */
  handleAt(slot: number): Handle {
    check(this.#entityId[slot] !== null, 'Slot is not live');
    return { slot, generation: this.#generation[slot]! };
  }

  toSnapshot(): IdentitySnapshot {
    return {
      nextEntityId: this.#nextEntityId,
      slots: this.#generation.map((generation, slot) => ({ generation, entityId: this.#entityId[slot]! })),
      freeSlots: [...this.#free],
    };
  }

  /**
   * Rebuild from a snapshot. Dense indices are supplied by storage afterwards via
   * moveDense, because physical order is not part of the saved state.
   */
  static fromSnapshot(s: IdentitySnapshot): SlotTable {
    validateIdentity(s);
    const table = new SlotTable();
    table.#nextEntityId = s.nextEntityId;
    table.#generation = s.slots.map(r => r.generation);
    table.#entityId = s.slots.map(r => r.entityId);
    table.#dense = s.slots.map(() => -1);
    table.#free = [...s.freeSlots];
    return table;
  }
}

/** Structural validation of a serialized slot table. Cross-checks against entities live in the world. */
export function validateIdentity(s: IdentitySnapshot) {
  check(s && isEntityId(s.nextEntityId) && Array.isArray(s.slots) && Array.isArray(s.freeSlots), 'Invalid identity table');
  check(s.slots.length <= UINT32_MAX + 1 && s.freeSlots.length <= s.slots.length, 'Invalid identity table size');
  const ids = new Set<EntityId>();
  for (const r of s.slots) {
    check(r && Object.keys(r).length === 2 && isUint32(r.generation) && r.generation >= FIRST_GENERATION, 'Invalid slot generation');
    if (r.entityId === null) continue;
    check(isEntityId(r.entityId) && r.entityId < s.nextEntityId && !ids.has(r.entityId), 'Invalid slot entity id');
    ids.add(r.entityId);
  }
  const free = new Set<number>();
  for (const slot of s.freeSlots) {
    check(Number.isInteger(slot) && slot >= 0 && slot < s.slots.length && !free.has(slot), 'Invalid free list');
    check(s.slots[slot]!.entityId === null && s.slots[slot]!.generation < LAST_GENERATION, 'Free list names a live or retired slot');
    free.add(slot);
  }
  for (const [slot, r] of s.slots.entries()) {
    // A slot that is neither live nor free must be retired; otherwise it leaked.
    if (r.entityId === null && !free.has(slot)) check(r.generation >= LAST_GENERATION, 'Leaked slot: free but not in free list');
  }
}
