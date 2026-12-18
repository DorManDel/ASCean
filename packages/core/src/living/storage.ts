// Entity storage for the Living Ocean (E-001/E-003, ADR R2-001).
//
// Three orders exist and they are deliberately different:
//
//   physical order  – position in a kind's dense array. Removal uses Swap-and-Pop,
//                     so it is permuted by deletions. Never observable, never saved.
//   update order    – the semantic order in which the simulation visits entities.
//                     It is ascending EntityId, which equals the V1 array order
//                     (ids are monotonic and V1 removed with an order-preserving
//                     filter). Any computation whose result depends on order
//                     (contact checks, ingestion competition, float sums, logs,
//                     vision candidate lists) must use update order.
//   slot order      – the slot table. Only handles care about it.
//
// Records are still plain objects (array-of-structs) in this increment. The dense
// arrays are the place where hot SoA columns go next (E-001), once a benchmark
// shows the gain; see ADR R2-001 "Deferred".
import { SlotTable, type EntityId, type Handle, type IdentitySnapshot } from './identity';

export type EntityKind = 'fish' | 'food' | 'obstacle';
export const ENTITY_KINDS: readonly EntityKind[] = ['fish', 'food', 'obstacle'];

type Identified = { id: EntityId };

function check(ok: unknown, message: string): asserts ok {
  if (!ok) throw Error(message);
}

/**
 * Dense store for one kind. `slotOf[i]` is the reverse map from dense index to slot,
 * so Swap-and-Pop can tell the slot table where the moved record now lives.
 */
class DenseStore<T extends Identified> {
  readonly records: T[] = [];
  readonly slotOf: number[] = [];
  /** EntityIds of this kind in update order (ascending). */
  readonly order: EntityId[] = [];

  /** Throw unless `id` may be appended to update order. Callers check this before mutating anything. */
  requireAppendable(id: EntityId) {
    // Ids are issued monotonically, so a new id belongs at the end of update order.
    // Restore inserts in ascending order as well; anything else is rejected.
    check(this.order.length === 0 || this.order[this.order.length - 1]! < id, 'Update order must stay ascending');
  }

  push(record: T, slot: number) {
    this.requireAppendable(record.id);
    this.records.push(record);
    this.slotOf.push(slot);
    this.order.push(record.id);
    return this.records.length - 1;
  }

  /**
   * Remove dense index `index` by moving the last record into the hole.
   * Returns the slot of the record that moved, or undefined if the removed one was last.
   * O(1) for the dense arrays; O(n) for update order (binary search + splice), n ≤ ENTITY_LIMIT.
   */
  swapRemove(index: number): number | undefined {
    const removed = this.records[index]!;
    const last = this.records.length - 1;
    let movedSlot: number | undefined;
    if (index !== last) {
      this.records[index] = this.records[last]!;
      this.slotOf[index] = this.slotOf[last]!;
      movedSlot = this.slotOf[index];
    }
    this.records.pop();
    this.slotOf.pop();
    this.order.splice(lowerBound(this.order, removed.id), 1);
    return movedSlot;
  }
}

function lowerBound(sorted: readonly number[], value: number) {
  let lo = 0;
  let hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (sorted[mid]! < value) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/**
 * All entities of one world: slot table, id → handle registry and one dense store per kind.
 * Identity is shared across kinds (one id space, as in V1).
 */
export class EntityStorage<Fish extends Identified, Food extends Identified, Obstacle extends Identified> {
  #slots: SlotTable;
  /** Sparse stable registry: EntityId → handle. The only id-keyed lookup. */
  #byId = new Map<EntityId, { kind: EntityKind; handle: Handle }>();
  #stores: { fish: DenseStore<Fish>; food: DenseStore<Food>; obstacle: DenseStore<Obstacle> } = {
    fish: new DenseStore(), food: new DenseStore(), obstacle: new DenseStore(),
  };

  constructor(slots = new SlotTable()) {
    this.#slots = slots;
  }

  get nextEntityId() { return this.#slots.nextEntityId; }
  get size() { return this.#byId.size; }
  count(kind: EntityKind) { return this.#stores[kind].records.length; }

  /**
   * Create one entity atomically: the next EntityId is passed to `build`, and only
   * after `build` returns a record carrying exactly that id is anything committed.
   * If `build` throws or returns a wrong id, identity, dense storage and update order
   * are unchanged and the id is not consumed. Ids are never supplied by callers, so
   * an issued or removed id cannot be bound again.
   */
  create<K extends EntityKind>(kind: K, build: (id: EntityId) => KindRecord<K, Fish, Food, Obstacle>): Handle {
    this.#slots.requireIdAvailable();
    const id = this.#slots.nextEntityId;
    const record = build(id);
    check(record && record.id === id, 'Record must carry the issued entity id');
    const store = this.#store(kind);
    store.requireAppendable(id);
    const { id: issued, handle } = this.#slots.allocate(store.records.length);
    check(issued === id, 'Identity allocator moved during create'); // build must not create entities
    store.push(record, handle.slot);
    this.#byId.set(id, { kind, handle });
    return handle;
  }

  remove(id: EntityId): EntityKind {
    const entry = this.#byId.get(id);
    check(entry, 'Unknown entity');
    const store = this.#store(entry.kind);
    const index = this.#slots.denseIndexOf(entry.handle)!;
    const movedSlot = store.swapRemove(index);
    if (movedSlot !== undefined) this.#slots.moveDense(movedSlot, index);
    this.#slots.release(entry.handle);
    this.#byId.delete(id);
    return entry.kind;
  }

  kindOf(id: EntityId): EntityKind | undefined { return this.#byId.get(id)?.kind; }
  handleOf(id: EntityId): Handle | undefined { return this.#byId.get(id)?.handle; }
  isLive(handle: Handle | undefined) { return this.#slots.isLive(handle); }

  get<K extends EntityKind>(kind: K, id: EntityId): KindRecord<K, Fish, Food, Obstacle> | undefined {
    const entry = this.#byId.get(id);
    if (!entry || entry.kind !== kind) return undefined;
    return this.#store(kind).records[this.#slots.denseIndexOf(entry.handle)!];
  }

  /** Resolve a handle; a stale handle (removed, or slot reused) returns undefined. */
  resolve(handle: Handle): { kind: EntityKind; record: Fish | Food | Obstacle } | undefined {
    const id = this.#slots.entityIdOf(handle);
    if (id === undefined) return undefined;
    const kind = this.#byId.get(id)!.kind;
    return { kind, record: this.#store(kind).records[this.#slots.denseIndexOf(handle)!]! };
  }

  /** Records of one kind in update order (ascending EntityId). A new array; the records are live. */
  ordered<K extends EntityKind>(kind: K): KindRecord<K, Fish, Food, Obstacle>[] {
    const store = this.#store(kind);
    return store.order.map(id => store.records[this.#slots.denseIndexOf(this.#byId.get(id)!.handle)!]!);
  }

  /** Records of one kind in physical order. Only for order-independent work. */
  dense<K extends EntityKind>(kind: K): readonly KindRecord<K, Fish, Food, Obstacle>[] {
    return this.#store(kind).records;
  }

  identitySnapshot(): IdentitySnapshot { return this.#slots.toSnapshot(); }

  /**
   * Rebuild storage from a validated identity table and entity lists already in
   * update order. Every live slot must be claimed by exactly one entity.
   * Physical order after restore is update order; it is not saved state.
   */
  static restore<Fish extends Identified, Food extends Identified, Obstacle extends Identified>(
    identity: IdentitySnapshot,
    entities: { fish: Fish[]; food: Food[]; obstacle: Obstacle[] },
  ): EntityStorage<Fish, Food, Obstacle> {
    const slots = SlotTable.fromSnapshot(identity);
    const storage = new EntityStorage<Fish, Food, Obstacle>(slots);
    const slotById = new Map<EntityId, number>();
    identity.slots.forEach((r, slot) => { if (r.entityId !== null) slotById.set(r.entityId, slot); });
    for (const kind of ENTITY_KINDS) {
      const store = storage.#store(kind);
      for (const record of entities[kind]) {
        const slot = slotById.get(record.id);
        check(slot !== undefined, 'Entity has no live slot');
        check(!storage.#byId.has(record.id), 'Duplicate entity id');
        const index = store.push(record as never, slot);
        slots.moveDense(slot, index);
        storage.#byId.set(record.id, { kind, handle: slots.handleAt(slot) });
      }
    }
    check(storage.#byId.size === slotById.size, 'Live slot without entity');
    return storage;
  }

  #store<K extends EntityKind>(kind: K): DenseStore<KindRecord<K, Fish, Food, Obstacle>> {
    return this.#stores[kind] as never;
  }
}

export type KindRecord<K extends EntityKind, Fish, Food, Obstacle> =
  K extends 'fish' ? Fish : K extends 'food' ? Food : Obstacle;
