// R2 identity, storage and snapshot-migration tests (ADR R2-001).
//
// Covers: stale handles, slot reuse with generation bump, generation exhaustion
// (retire, never wrap), Swap-and-Pop mapping, update order vs physical order,
// handle survival across save/restore, explicit V1 → V2 migration, and the
// separation of snapshot schema version from model version.
// Review fixes (PR #16 review 6408969254): single-use atomic id allocation,
// generation max-1/max round trip, canonical V2 conversion of V1 trials with
// removals, rejection of non-canonical V1 order, slot bounds.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  SlotTable, EntityStorage, LivingWorld, Trial, definition, LAST_GENERATION, FIRST_GENERATION,
  migrateSnapshot, migrateV1ToV2, planV1TrialReplay, projectToV1, validateIdentity, parseTrial, exportCsv, convertTrialToV2,
  type Handle, type SnapshotV1, type Snapshot, type ExperimentResultV1,
} from '../packages/core/src/living/index';

type Rec = { id: number; tag: string };
const newStorage = () => new EntityStorage<Rec, Rec, Rec>();
const addRec = (s: EntityStorage<Rec, Rec, Rec>, kind: 'fish' | 'food' | 'obstacle') => {
  let id = 0;
  const handle = s.create(kind, issued => ({ id: (id = issued), tag: `${kind}-${issued}` }));
  return { id, handle };
};
const storageState = (s: EntityStorage<Rec, Rec, Rec>) => JSON.stringify({
  identity: s.identitySnapshot(), size: s.size, next: s.nextEntityId,
  order: (['fish', 'food', 'obstacle'] as const).map(k => s.ordered(k).map(r => r.id)),
  dense: (['fish', 'food', 'obstacle'] as const).map(k => s.dense(k).map(r => r.id)),
});

/** Deterministic LCG for property tests (same constants as the world PRNG). */
function lcg(seed: number) {
  let state = seed >>> 0;
  return () => (state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 4294967296;
}

// ---------------------------------------------------------------------------
// Slot table
// ---------------------------------------------------------------------------

test('released handle is stale; reused slot gets a new generation and the old handle stays stale', () => {
  const t = new SlotTable();
  const a = t.allocate(0).handle;
  assert.deepEqual(a, { slot: 0, generation: FIRST_GENERATION });
  assert.ok(t.isLive(a));
  t.release(a);
  assert.equal(t.isLive(a), false);
  assert.equal(t.entityIdOf(a), undefined);
  assert.throws(() => t.release(a), /Stale/);
  const b = t.allocate(0).handle;
  assert.equal(b.slot, a.slot, 'free slot is reused');
  assert.equal(b.generation, a.generation + 1, 'generation bumped on reuse');
  assert.equal(t.isLive(a), false, 'old handle never resolves to the new entity');
  assert.equal(t.entityIdOf(b), 2, 'entity ids are never reused even when slots are');
});

test('free list is a stack: most recently freed slot is reused first', () => {
  const t = new SlotTable();
  const h = [0, 1, 2, 3].map(i => t.allocate(i).handle);
  t.release(h[1]!);
  t.release(h[3]!);
  assert.equal(t.allocate(0).handle.slot, 3);
  assert.equal(t.allocate(0).handle.slot, 1);
  assert.equal(t.allocate(0).handle.slot, 4, 'empty free list grows the table');
});

test('zeroed, forged and out-of-range handles never resolve', () => {
  const t = new SlotTable();
  t.allocate(0);
  for (const h of [{ slot: 0, generation: 0 }, { slot: 1, generation: 1 }, { slot: -1, generation: 1 }, { slot: 0.5, generation: 1 },
    { slot: 0, generation: 2 }, { slot: 0, generation: 2 ** 32 }, undefined] as (Handle | undefined)[]) {
    assert.equal(t.isLive(h), false, JSON.stringify(h));
  }
});

test('a slot whose generation is exhausted is retired, never wrapped', () => {
  const t = SlotTable.fromSnapshot({ nextEntityId: 2, slots: [{ generation: LAST_GENERATION, entityId: 1 }], freeSlots: [] });
  const old = t.handleAt(0);
  t.release(old);
  assert.equal(t.isLive(old), false);
  assert.equal(t.isLive({ slot: 0, generation: 0 }), false);
  const next = t.allocate(0).handle;
  assert.equal(next.slot, 1, 'retired slot is not reused');
  const snap = t.toSnapshot();
  assert.deepEqual(snap.freeSlots, []);
  assert.doesNotThrow(() => validateIdentity(snap), 'retired slot is a valid state');
});

test('generation max-1 → max → retired, with snapshot/restore at each step (review P1-2)', () => {
  let t = SlotTable.fromSnapshot({ nextEntityId: 2, slots: [{ generation: LAST_GENERATION - 1, entityId: 1 }], freeSlots: [] });
  const atMaxMinus1 = t.handleAt(0);
  t.release(atMaxMinus1);
  let snap = t.toSnapshot();
  assert.deepEqual(snap.slots[0], { generation: LAST_GENERATION, entityId: null });
  assert.deepEqual(snap.freeSlots, [0], 'released at max-1: free at max');
  t = SlotTable.fromSnapshot(snap); // must validate
  const { handle: atMax } = t.allocate(0);
  assert.deepEqual(atMax, { slot: 0, generation: LAST_GENERATION }, 'one final allocation at max');
  assert.equal(t.isLive(atMaxMinus1), false);
  t = SlotTable.fromSnapshot(t.toSnapshot());
  assert.ok(t.isLive(atMax), 'live handle at max survives restore');
  t.release(atMax);
  snap = t.toSnapshot();
  assert.deepEqual(snap.slots[0], { generation: LAST_GENERATION, entityId: null }, 'never wrapped');
  assert.deepEqual(snap.freeSlots, [], 'released at max: retired');
  t = SlotTable.fromSnapshot(snap);
  assert.equal(t.isLive(atMax), false);
  assert.equal(t.allocate(0).handle.slot, 1, 'retired slot is never reused after restore');
});

test('slot accessors reject out-of-range and free slots (review P2)', () => {
  const t = new SlotTable();
  const { handle } = t.allocate(0);
  for (const slot of [-1, 1, 99, 0.5, NaN]) {
    assert.throws(() => t.moveDense(slot, 0), /slot/, String(slot));
    assert.throws(() => t.handleAt(slot), /not live/, String(slot));
  }
  t.release(handle);
  assert.throws(() => t.moveDense(0, 0));
  assert.throws(() => t.handleAt(0));
});

test('ids are single-use: allocation issues the id itself, and removed ids are never rebound (review P1-1)', () => {
  const t = new SlotTable();
  const first = t.allocate(0);
  t.release(first.handle);
  const second = t.allocate(0);
  assert.notEqual(second.id, first.id);
  assert.equal(second.id, first.id + 1);
  const s = newStorage();
  const a = addRec(s, 'fish');
  s.remove(a.id);
  const b = addRec(s, 'fish');
  assert.ok(b.id > a.id, 'storage never hands a removed id out again');
  assert.equal(s.get('fish', a.id), undefined);
});

test('a rejected create leaves identity, dense storage and update order unchanged (review P1-1)', () => {
  const s = newStorage();
  addRec(s, 'fish');
  addRec(s, 'food');
  s.remove(1); // leave a free slot, so a rejected create must not consume it
  const before = storageState(s);
  assert.throws(() => s.create('fish', () => { throw Error('builder failed'); }), /builder failed/);
  assert.equal(storageState(s), before);
  assert.throws(() => s.create('fish', id => ({ id: id + 1, tag: 'wrong id' })), /issued entity id/);
  assert.equal(storageState(s), before);
  assert.throws(() => s.create('fish', () => ({ id: 2, tag: 'reused live id' })), /issued entity id/);
  assert.equal(storageState(s), before);
  assert.throws(() => s.create('fish', () => ({ id: 1, tag: 'reused removed id' })), /issued entity id/);
  assert.equal(storageState(s), before);
  // The next valid create gets the id that the rejected ones did not consume.
  assert.equal(addRec(s, 'fish').id, 3);
});

test('identity validation rejects leaks, duplicates and impossible states', () => {
  const ok = { nextEntityId: 4, slots: [{ generation: 1, entityId: 1 }, { generation: 2, entityId: null }, { generation: 1, entityId: 3 }], freeSlots: [1] };
  assert.doesNotThrow(() => validateIdentity(ok));
  const bad: [string, (s: any) => void][] = [
    ['leaked slot', s => { s.freeSlots = []; }],
    ['free list names live slot', s => { s.freeSlots = [0]; }],
    ['duplicate free entry', s => { s.freeSlots = [1, 1]; }],
    ['generation zero', s => { s.slots[0].generation = 0; }],
    ['id not yet issued', s => { s.slots[2].entityId = 4; }],
    ['same id in two slots', s => { s.slots[2].entityId = 1; }],
    ['extra key', s => { s.slots[0].dense = 0; }],
    ['retired slot left out of free list at max-1', s => { s.freeSlots = []; s.slots[1].generation = LAST_GENERATION - 1; }],
  ];
  // A free slot at LAST_GENERATION is valid: it gets one final allocation before retiring.
  assert.doesNotThrow(() => validateIdentity({ ...structuredClone(ok), slots: [ok.slots[0]!, { generation: LAST_GENERATION, entityId: null }, ok.slots[2]!] }));
  for (const [name, mutate] of bad) {
    const s = structuredClone(ok);
    mutate(s);
    assert.throws(() => validateIdentity(s), Error, name);
  }
});

// ---------------------------------------------------------------------------
// Dense storage
// ---------------------------------------------------------------------------

test('Swap-and-Pop moves the last record into the hole and keeps its handle valid', () => {
  const s = newStorage();
  const items = [0, 1, 2, 3, 4].map(() => addRec(s, 'fish'));
  s.remove(items[1]!.id);
  // Physical order: last (id 5) moved into index 1.
  assert.deepEqual(s.dense('fish').map(r => r.id), [1, 5, 3, 4]);
  // Update order is unaffected.
  assert.deepEqual(s.ordered('fish').map(r => r.id), [1, 3, 4, 5]);
  assert.equal(s.isLive(items[1]!.handle), false);
  assert.equal(s.resolve(items[4]!.handle)?.record.id, 5, 'moved entity is still found by its handle');
  assert.equal(s.get('fish', 5)?.id, 5);
  assert.deepEqual(s.handleOf(5), items[4]!.handle, 'moving in dense storage does not change the handle');
  // Removing the last record needs no swap.
  s.remove(4);
  assert.deepEqual(s.dense('fish').map(r => r.id), [1, 5, 3]);
});

test('kinds have separate dense stores but one id space', () => {
  const s = newStorage();
  const fish = addRec(s, 'fish');
  const food = addRec(s, 'food');
  assert.equal(s.kindOf(food.id), 'food');
  assert.equal(s.get('fish', food.id), undefined, 'kind mismatch does not resolve');
  assert.equal(s.resolve(food.handle)?.kind, 'food');
  s.remove(fish.id);
  assert.equal(s.resolve(food.handle)?.record.id, food.id);
  assert.throws(() => s.remove(fish.id), /Unknown entity/);
});

test('property: random add/remove keeps handles, ids, dense map and update order consistent', () => {
  const random = lcg(2026);
  const s = newStorage();
  const live = new Map<number, { kind: 'fish' | 'food' | 'obstacle'; handle: Handle }>();
  const dead: Handle[] = [];
  const kinds = ['fish', 'food', 'obstacle'] as const;
  for (let step = 0; step < 5000; step++) {
    if (live.size === 0 || random() < 0.55) {
      const kind = kinds[Math.floor(random() * 3)]!;
      const { id, handle } = addRec(s, kind);
      live.set(id, { kind, handle });
    } else {
      const ids = [...live.keys()];
      const id = ids[Math.floor(random() * ids.length)]!;
      dead.push(live.get(id)!.handle);
      s.remove(id);
      live.delete(id);
    }
    if (step % 250 !== 0) continue;
    for (const [id, { kind, handle }] of live) {
      assert.equal(s.resolve(handle)?.record.id, id);
      assert.equal(s.get(kind, id)?.id, id);
    }
    for (const h of dead) {
      // A dead handle may share a slot with a live entity, but never its generation.
      assert.equal(s.isLive(h), false);
    }
    for (const kind of kinds) {
      const ordered = s.ordered(kind).map(r => r.id);
      assert.deepEqual(ordered, [...ordered].sort((a, b) => a - b), 'update order ascending');
      assert.deepEqual([...s.dense(kind).map(r => r.id)].sort((a, b) => a - b), ordered, 'dense holds the same set');
    }
  }
  // Round-trip through the identity snapshot preserves every live handle.
  const restored = EntityStorage.restore<Rec, Rec, Rec>(s.identitySnapshot(), {
    fish: s.ordered('fish'), food: s.ordered('food'), obstacle: s.ordered('obstacle'),
  });
  for (const [id, { handle }] of live) assert.equal(restored.resolve(handle)?.record.id, id);
  for (const h of dead) assert.equal(restored.isLive(h), false);
  assert.equal(addRec(restored, 'food').id, addRec(s, 'food').id, 'allocator continues identically');
  assert.equal(restored.nextEntityId, s.nextEntityId);
});

test('restore rejects entities without slots and slots without entities', () => {
  const s = newStorage();
  addRec(s, 'fish');
  addRec(s, 'food');
  const identity = s.identitySnapshot();
  assert.throws(() => EntityStorage.restore(identity, { fish: s.ordered('fish'), food: [], obstacle: [] }), /Live slot without entity/);
  assert.throws(() => EntityStorage.restore(identity, { fish: [...s.ordered('fish'), { id: 3, tag: '' }], food: s.ordered('food'), obstacle: [] }));
});

// ---------------------------------------------------------------------------
// World integration
// ---------------------------------------------------------------------------

test('world handles go stale on removal and survive snapshot/restore', () => {
  const t = new Trial(definition(42, 3));
  const h2 = t.world.handleOf(2)!;
  const h3 = t.world.handleOf(3)!;
  assert.equal(t.world.resolve(h2)?.kind, 'fish');
  t.command({ type: 'remove', id: 2 });
  assert.equal(t.world.resolve(h2), undefined, 'stale after remove');
  assert.equal(t.world.handleOf(2), undefined);
  t.command({ type: 'addFood', position: { x: 340, y: 250, z: 150 }, quantityG: 0.3 });
  const food = t.world.handleOf(4)!;
  assert.equal(food.slot, h2.slot, 'removed slot is recycled');
  assert.equal(food.generation, h2.generation + 1);
  assert.equal(t.world.resolve(h2), undefined, 'old handle does not resolve to the food that reused its slot');
  const restored = LivingWorld.restore(t.world.snapshot());
  assert.deepEqual(restored.handleOf(3), h3);
  assert.equal(restored.resolve(food)?.kind, 'food');
  assert.equal(restored.resolve(h2), undefined);
  // Mutating a resolved copy never reaches the world.
  (t.world.resolve(h3)!.record as { position: { x: number } }).position.x = 999;
  assert.notEqual(t.world.inspect(3)!.position.x, 999);
});

test('simulation does not depend on physical storage order', () => {
  // Removing fish 2 of 6 swaps fish 6 into its dense index, so physical order is 1,6,3,4,5.
  const t = new Trial(definition(7, 6));
  t.command({ type: 'addFood', position: { x: 340, y: 250, z: 150 }, quantityG: 0.4 });
  t.command({ type: 'addFood', position: { x: 600, y: 120, z: 90 }, quantityG: 0.2 });
  t.command({ type: 'remove', id: 2 });
  // A restored world starts with physical order = update order.
  const restored = LivingWorld.restore(t.world.snapshot());
  for (let i = 0; i < 400; i++) {
    t.step();
    restored.step();
  }
  assert.equal(JSON.stringify(restored.snapshot()), JSON.stringify(t.world.snapshot()));
  assert.equal(JSON.stringify(restored.metrics()), JSON.stringify(t.world.metrics()));
  const snap = t.world.snapshot();
  assert.deepEqual(snap.fish.map(f => f.id), [1, 3, 4, 5, 6], 'snapshot lists update order');
  assert.ok(snap.food.length < 2 || snap.food[0]!.id < snap.food[1]!.id);
});

test('commands and steps keep the identity table consistent with entities', () => {
  const t = new Trial(definition(7, 4));
  t.command({ type: 'addFood', position: { x: 340, y: 250, z: 150 }, quantityG: 0.05 });
  t.command({ type: 'addObstacle', position: { x: 600, y: 400, z: 150 }, radiusCm: 20 });
  t.command({ type: 'remove', id: 1 });
  for (let i = 0; i < 300; i++) t.step();
  const s = t.world.snapshot();
  assert.doesNotThrow(() => LivingWorld.validate(s));
  const live = s.identity.slots.filter(r => r.entityId !== null).map(r => r.entityId).sort((a, b) => a! - b!);
  assert.deepEqual(live, [...s.fish, ...s.food, ...s.obstacles].map(e => e.id).sort((a, b) => a - b));
  assert.equal(s.identity.nextEntityId, 7);
});

// ---------------------------------------------------------------------------
// Snapshot schema and migration
// ---------------------------------------------------------------------------

const v1Trial = (): ExperimentResultV1 => JSON.parse(readFileSync('tests/fixtures/v1/living-seed42.json', 'utf8'));

test('V1 snapshots are migrated explicitly; restore refuses them directly', () => {
  const v1 = v1Trial().final;
  assert.throws(() => LivingWorld.restore(v1), /migrated explicitly/);
  const v2 = migrateSnapshot(v1);
  assert.equal(v2.schemaVersion, 2);
  assert.equal(v2.modelVersion, 'living-1', 'migration never changes the model version');
  assert.equal(v2.rng, v1.rng);
  assert.equal(v2.tick, v1.tick);
  assert.equal(v2.sequence, v1.sequence);
  assert.equal(v2.identity.nextEntityId, v1.nextId);
  assert.deepEqual(v2.identity.freeSlots, []);
  assert.deepEqual(projectToV1(v2), v1, 'V1 fields survive migration unchanged');
  assert.equal(JSON.stringify(projectToV1(v2)), JSON.stringify(v1), 'byte-identical V1 view, including field order');
});

test('migrated V1 state continues exactly like the V1 runtime would', () => {
  // The V1 fixture was produced by 600 ticks of seed 42. Build the same run at tick 300
  // as a V1 view, migrate it, continue, and compare with an uninterrupted run.
  const make = () => {
    const t = new Trial(definition(42));
    t.command({ type: 'addFood', position: { x: 340, y: 250, z: 150 }, quantityG: 0.3 });
    return t;
  };
  const a = make();
  for (let i = 0; i < 300; i++) a.step();
  const v1Mid: SnapshotV1 = projectToV1(a.world.snapshot());
  const migrated = LivingWorld.restore(migrateSnapshot(v1Mid));
  for (let i = 0; i < 300; i++) {
    a.step();
    migrated.step();
  }
  assert.equal(JSON.stringify(projectToV1(migrated.snapshot())), JSON.stringify(projectToV1(a.world.snapshot())));
  assert.equal(JSON.stringify(projectToV1(a.world.snapshot())), JSON.stringify(v1Trial().final), 'matches the frozen R1 fixture');
});

test('V1 trial files (JSON and CSV) reopen through migration and re-export as schema 2', () => {
  const text = readFileSync('tests/fixtures/v1/living-seed42.csv', 'utf8');
  for (const input of [v1Trial(), parseTrial(text)]) {
    const reopened = Trial.replay(input);
    const result = reopened.result();
    assert.equal(result.schema, 2);
    assert.equal(result.migratedFrom, 1);
    assert.equal(result.initial.schemaVersion, 2);
    // The re-exported schema-2 trial replays natively.
    assert.equal(JSON.stringify(Trial.replay(result).world.snapshot()), JSON.stringify(reopened.world.snapshot()));
    assert.equal(JSON.stringify(Trial.replay(parseTrial(exportCsv(result))).world.snapshot()), JSON.stringify(reopened.world.snapshot()));
  }
  const tampered = v1Trial();
  tampered.final.rng = (tampered.final.rng + 1) >>> 0;
  assert.throws(() => Trial.replay(tampered), /mismatch/);
});

test('V1 trial with removals and slot reuse converts to a canonical, natively replayable V2 trial (review P1-3)', () => {
  const t = new Trial(definition(2024, 4));
  t.command({ type: 'addFood', position: { x: 300, y: 260, z: 140 }, quantityG: 0.25 });
  for (let i = 0; i < 50; i++) t.step();
  t.command({ type: 'remove', id: 2 });
  t.command({ type: 'addFish', position: { x: 700, y: 300, z: 200 }, species: 'cruiser' }); // reuses fish 2's slot
  for (let i = 0; i < 50; i++) t.step();
  const native = t.result();
  const v1: ExperimentResultV1 = { schema: 1, initial: projectToV1(native.initial), commands: native.commands, final: projectToV1(native.final), metrics: native.metrics, note: native.note };
  // The replay plan has no schema-2 final: it is not an ExperimentResult.
  const plan = planV1TrialReplay(v1);
  assert.equal('final' in plan, false);
  assert.equal(JSON.stringify(plan.v1Final), JSON.stringify(v1.final));
  // Public conversion replays and exports, so slot history comes from the replay.
  const converted = convertTrialToV2(v1);
  assert.equal(converted.schema, 2);
  assert.equal(converted.migratedFrom, 1);
  assert.deepEqual(converted.final.identity, native.final.identity, 'slot history reconstructed by replay, not packed');
  assert.equal(JSON.stringify(converted.final), JSON.stringify(native.final));
  // Export → read → native replay must be exact, for JSON and CSV.
  for (const text of [JSON.stringify(converted), exportCsv(converted)]) {
    const replayed = Trial.replay(parseTrial(text));
    assert.equal(JSON.stringify(replayed.world.snapshot()), JSON.stringify(converted.final));
    assert.equal(JSON.stringify(replayed.world.metrics()), JSON.stringify(converted.metrics));
  }
});

test('V1 snapshots with non-canonical entity order are rejected, not reordered (review P2)', () => {
  const t = new Trial(definition(7, 3));
  t.command({ type: 'addFood', position: { x: 340, y: 250, z: 150 }, quantityG: 0.3 });
  t.command({ type: 'addFood', position: { x: 600, y: 120, z: 90 }, quantityG: 0.2 });
  const v1 = projectToV1(t.world.snapshot());
  for (const key of ['fish', 'food'] as const) {
    const reordered = structuredClone(v1);
    (reordered[key] as { id: number }[]).reverse();
    assert.throws(() => migrateSnapshot(reordered), /ascending id order/, key);
    assert.throws(() => migrateV1ToV2(reordered), /ascending id order/, key);
  }
  assert.doesNotThrow(() => migrateSnapshot(v1));
});

test('schema version and model version are checked separately', () => {
  const v1 = v1Trial().final;
  assert.throws(() => migrateSnapshot({ ...v1, schema: 7 }), /Unsupported snapshot schema 7/);
  assert.throws(() => migrateSnapshot({ ...v1, model: 'living-2' }), /model version/);
  assert.throws(() => migrateSnapshot({ ...v1, schema: undefined }), /Missing snapshot schema/);
  const v2 = migrateSnapshot(v1);
  assert.throws(() => LivingWorld.restore({ ...v2, schemaVersion: 3 }), /schema version/);
  assert.throws(() => LivingWorld.restore({ ...v2, modelVersion: 'living-2' }), /model version/);
  assert.doesNotThrow(() => migrateSnapshot(v2), 'current schema passes through unchanged');
  assert.deepEqual(migrateSnapshot(v2), v2);
});

test('V1 import with malformed velocity keys is rejected (R1 review finding)', () => {
  const v1 = v1Trial().final;
  const bad = structuredClone(v1) as any;
  const v = bad.fish[0].swimVelocity;
  bad.fish[0].swimVelocity = { a: v.x, b: v.y, c: v.z };
  assert.throws(() => migrateSnapshot(bad), /Invalid motion/);
  const extra = structuredClone(v1) as any;
  extra.fish[0].worldVelocity.w = 0;
  assert.throws(() => migrateSnapshot(extra), /Invalid motion/);
});

test('V2 snapshots with inconsistent identity or order are rejected', () => {
  const t = new Trial(definition(7, 3));
  t.command({ type: 'addFood', position: { x: 340, y: 250, z: 150 }, quantityG: 0.3 });
  t.command({ type: 'remove', id: 2 });
  const good = t.world.snapshot();
  assert.doesNotThrow(() => LivingWorld.restore(good));
  const cases: [string, (s: Snapshot) => void][] = [
    ['entity without slot', s => { const i = s.identity.slots.findIndex(r => r.entityId === 3); s.identity.slots[i]!.entityId = null; s.identity.freeSlots.push(i); }],
    ['slot without entity', s => { s.fish.pop(); }],
    ['out of update order', s => { s.fish.reverse(); }],
    ['allocator behind ids', s => { s.identity.nextEntityId = 3; }],
    ['generation rewound', s => { s.identity.slots[0]!.generation = 0; }],
  ];
  for (const [name, mutate] of cases) {
    const s = structuredClone(good);
    mutate(s);
    assert.throws(() => LivingWorld.restore(s), Error, name);
  }
});

test('committed schema-2 fixture replays natively', () => {
  const result = JSON.parse(readFileSync('tests/fixtures/v2/living-seed42.json', 'utf8'));
  assert.equal(result.schema, 2);
  assert.equal(Trial.replay(result).world.metrics().reached, 1);
  assert.equal(JSON.stringify(projectToV1(result.final)), JSON.stringify(v1Trial().final), 'schema-2 fixture is the R1 fixture plus identity');
});

test('migrateV1ToV2 is pure', () => {
  const v1 = v1Trial().final;
  const before = JSON.stringify(v1);
  migrateV1ToV2(v1);
  assert.equal(JSON.stringify(v1), before);
});
