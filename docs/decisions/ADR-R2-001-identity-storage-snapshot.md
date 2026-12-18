# ADR R2-001 | Living Ocean identity, storage and snapshot schema 2

- **Date:** 2026-12-18
- **Status:** PROPOSED IMPLEMENTATION of owner-approved decisions. Not merged.
- **Owner decisions this implements (Dor, 2026-12-18):** LivingWorld becomes the single authoritative engine; Legacy World and M0 World stay as frozen, labeled references; R2 direction approved, including E-001–E-004 (PR #8) and a versioned snapshot migration.
- **Related:** E-001, E-003 (PR #8, `docs/FOUNDATIONS_REFINEMENT.md` on `docs/foundations-refinement`), P-001, `docs/LIVING_R1.md`, R1 handoff `docs/checkpoints/2026-12-18-claude-r1-handoff.md`.
- **Base:** `feature/claude-living-ocean-r1` @ `e119286` (PR #15, on #7).

## 1. Context

R1 left one authoritative runtime candidate (`LivingWorld`) with a schema-1 snapshot. In schema 1:

- `id` is a stable monotonic integer, and entities live in three plain arrays.
- Removal uses an order-preserving `filter`, so "array order" was both physical storage and simulation order.
- There are no runtime handles, so a stale reference to a removed entity can't be detected without an id search.
- `schema: 1` and `model: 'living-1'` exist, but they were checked together as one gate. There was no migration path, so any format change would have broken every saved trial.

E-003 asks for stable EntityIDs, generational handles, a free list, dense storage with Swap-and-Pop, and stable registries where they are needed. Swap-and-Pop permutes physical order, so R2 has to separate update order from storage order before it can use it.

## 2. Decisions

### D1. One authoritative engine
`LivingWorld` (`packages/core/src/living/`) is the only engine that new behavior goes into. Legacy `site/shared/world-prototype.mjs` and the M0 `World` in `packages/core/src/index.ts` are **frozen references**. Their code, routes, pages and tests are kept unchanged, apart from a header comment and one visible label on the M0 foundation page.

### D2. EntityId representation
**ACCEPTED by Dor, 2026-12-18.**

EntityId is conceptually uint64 (E-003). In R2 it is a **JS safe integer in [1, 2^53 − 1]**, serialized as a JSON number.

- *Why:* it keeps the existing command, log and observation formats and the R1 golden hashes, avoids BigInt in hot loops, and JSON has no BigInt type. At one million spawns per second, 2^53 ids last about 285 years.
- *Guard:* `SlotTable.issueEntityId` throws `ID exhausted` and never wraps or reuses an id.
- *Widening path (if ever needed):* a future snapshot schema serializes ids as decimal strings, adds a migration step, and keeps the numeric form inside a world while ids stay below 2^53. Nothing in R2 prevents this.

### D3. Generational handles
`Handle = { slot: uint32, generation: uint32 }`, implemented in `identity.ts` (`SlotTable`).

- Generations start at 1, so a zeroed handle never resolves. Releasing a slot bumps its generation.
- A slot released at generation `0xFFFFFFFE` becomes free at `0xFFFFFFFF` (LAST_GENERATION) and gets one final allocation there. Released at LAST_GENERATION, it is **retired**: it leaves the free list and is never reused or wrapped. The runtime, the validator and the tests use this one rule (review fix).
- **Ids are single-use.** `SlotTable.allocate` issues the EntityId itself, and `EntityStorage.create(kind, id => record)` is atomic. All checks run before any state changes, so a rejected create leaves identity, dense storage and update order unchanged and does not consume an id. No API accepts a caller-supplied id outside `restore` (review fix).
- The free list is a LIFO stack.
- Handles are runtime references for engine code and tools. **Commands, logs, observations and saved files keep using EntityId.**

### D4. Dense storage with Swap-and-Pop
`storage.ts` (`EntityStorage`) keeps one dense array per kind (fish, food, obstacle), plus a reverse map from dense index to slot.

- Removal moves the last record into the hole and updates the moved entity's slot entry.
- Kinds share one id space, as in V1.
- An `EntityId → {kind, handle}` map is the single sparse, stable registry.

### D5. Update order is separate from physical order
- **Update order** is ascending EntityId within each kind. Because ids are monotonic and V1 removal preserved order, this is exactly the V1 array order.
- Every order-sensitive computation uses update order: the per-fish step loop, vision input lists, ingestion competition, floating-point sums in metrics and the ledger, and snapshot arrays.
- **Physical order** is never observable and never saved. Order-independent predicates (`some` checks for contact and free space) may scan dense arrays.
- A test restores a world whose physical order was permuted and requires bit-identical continuation. A mutation check that switched the step loop to physical order failed that test and golden scenario 4, as intended.

### D6. Snapshot schema 2 and the version split
```text
schemaVersion: 2            file format version (this ADR)
modelVersion: 'living-1'    simulated biology/behavior version (unchanged)
definition, tick, rng, sequence,
identity: { nextEntityId, slots: [{generation, entityId|null}], freeSlots },
fish[], food[], obstacles[]  in update order
foodInputG, foodOutputG, events, observations, discardedEvents, discardedObservations
```
- `schemaVersion` changes when the file shape changes. `modelVersion` changes only when simulated outcomes change. They are validated with separate error messages.
- A migration may never change `modelVersion`, and an unknown model is rejected, never upgraded silently.
- The identity table is saved, so handles stay valid across save and restore, and a restored world allocates the same slots as the original would.
- Sub-records that did not change keep their own `schema: 1`: definition, command, event and observation.

### D7. Explicit migration (migration contract)
`snapshot-migration.ts`:

| Function | Contract |
|---|---|
| `migrateSnapshot(x)` | Reads schemas 1 and 2. Applies pure steps in order up to the current schema, then runs the full current validator. Rejects unknown schemas or models. |
| `migrateV1ToV2(v1)` | Pure. Live entities get slots 0..n−1 in ascending id order at generation 1, with an empty free list. `nextId` becomes `identity.nextEntityId`. Everything else is copied unchanged. Arrays that are not in ascending id order are **rejected**, not sorted, because sorting could change outcomes under the same `modelVersion` (review fix). |
| `projectToV1(v2)` | A read-only V1 view, field-for-field in V1 order. It is used only to compare against R1 evidence. It is not a save format. |
| `planV1TrialReplay(x)` | Builds a replay plan for a schema-1 trial: the migrated initial state, the commands, the metrics and the original V1 final state. It is deliberately **not** an `ExperimentResult`, because a schema-2 final state can only come from replaying the commands (review fix). |
| `convertTrialToV2(x)` | The public conversion: `Trial.replay(x).result()`. The output is a canonical, self-contained schema-2 trial whose final identity table reflects the replayed slot history. It replays natively with exact state and metrics. |
| `LivingWorld.restore` | Accepts schema 2 only. A schema-1 input fails with "must be migrated explicitly". |
| `Trial.replay` | Migrates schema-1 trials explicitly, replays them, and requires `projectToV1(replayed) === v1.final` byte for byte. V1 never recorded slots, so slot layout after removals may legitimately differ, but V1-visible state may not. |

A future schema 3 adds one `migrateV2ToV3` step. The V1 → V2 step stays frozen, and so do the `tests/fixtures/v1/` and `tests/fixtures/v2/` files.

### D8. Validation tightened (R1 review finding)
Velocity vectors must have exactly the keys `x`, `y` and `z`. V1 only counted three values. Malformed V1 imports are rejected during migration.

## 3. Fields (stage 3)

| Field | Type | Unit/range | Owner | Persistence |
|---|---|---|---|---|
| `identity.nextEntityId` | safe integer | ≥ 1, greater than every id ever issued | SlotTable | snapshot |
| `identity.slots[i].generation` | uint32 | 1..0xFFFFFFFF | SlotTable | snapshot |
| `identity.slots[i].entityId` | EntityId or null | null means free or retired | SlotTable | snapshot |
| `identity.freeSlots` | uint32[] | free, non-retired slots, each listed once | SlotTable | snapshot |
| dense index | int | 0..count−1 | storage | runtime only |
| `schemaVersion` | 2 | – | snapshot format | snapshot |
| `modelVersion` | `'living-1'` | – | simulation model | snapshot |

## 4. Memory and complexity (stage 4)

| Operation | Time | Extra space |
|---|---|---|
| Handle validation and resolve | O(1) | O(1) |
| Add entity | O(1) amortized | O(1) |
| Remove entity | O(1) for dense, slot and map. O(n) for update-order splice (n ≤ 500 fixture limit) | O(1) |
| Update-order view per tick | O(n) allocation of one array per kind | O(n) |
| Snapshot and restore | O(n + slots) | O(n + slots) |

The slot table grows to the historic peak count of live entities, not the total ever spawned, because slots are reused. A retired slot costs one row forever, and that only happens after 2^32 reuses of a single slot.

**Measured** with `npx tsx benchmarks/living-r2.ts`, 7 repeats, medians. Base and R2 were run back to back in the same container session on Node 24.22.3, Linux, 4-core Intel Xeon:

| Workload | R1 base median | R2 median | Ratio |
|---|---|---|---|
| step, 10 fish (ms/tick) | 0.0417 | 0.0438 | 1.05 |
| step, 50 fish | 0.714 | 0.685 | 0.96 |
| step, 100 fish | 2.129 | 2.093 | 0.98 |
| add+remove command pair, 50 fish | 2.112 | 2.118 | 1.00 |
| snapshot(), 100 fish | 5.49 | 5.32 | 0.97 |
| restore(), 100 fish | 8.84 | 8.43 | 0.95 |

Conclusion: **parity within run-to-run noise, about ±5%. No performance improvement is claimed.** A first R2 draft measured the command pair at 1.25×, caused by an extra deep clone during validation. Validating an internal view removed it. Not measured: heap per entity, GC pauses, browsers, phones, and entity counts above the 100-fish fixture limit.

## 5. Implementation and Lab (stage 5)

The code is in `identity.ts`, `storage.ts`, `snapshot-migration.ts`, plus changes to `world.ts`, `trial.ts` and `contracts.ts`. The UI is unchanged. The Living Ocean and Lab pages read the same `fish`, `food` and `obstacles` arrays, and the V1 trial reopen path in the UI now migrates explicitly. The browser smoke reopens the frozen V1 fixture.

**Not done in this increment:** a Lab page that visualizes handles, slots and Swap-and-Pop on the real `EntityStorage`. PR #8's Foundations Explorer illustrates the concept but uses its own code. A Lab page wired to the real storage is the proposed next increment.

## 6. Validation (stage 6)

- The **R1 golden hashes are unchanged.** `tests/living-golden.test.ts` hashes `projectToV1(snapshot)`, so the schema-2 runtime is bit-identical to R1 in all five scenarios, including replay.
- `tests/living-identity.test.ts` (26 tests) covers:
  - stale handles and slot reuse
  - a LIFO free list
  - single-use ids, and a rejected create that leaves all state unchanged
  - generation max−1 → max → retired, across snapshot and restore
  - slot accessor bounds
  - forged and zeroed handles
  - generation retirement
  - identity validation
  - Swap-and-Pop mapping
  - a 5,000-operation randomized property test
  - handle survival across restore
  - physical-order independence
  - V1 migration and V1 continuation, including JSON and CSV trial reopen and re-export
  - V1 trials with removals and slot reuse converting to canonical V2 that replays natively from JSON and CSV
  - rejection of non-canonical V1 order
  - the schema/model split
  - malformed velocity keys
  - corrupted V2 identity
  - the native V2 fixture
  - purity of the migration functions

## 7. Deferred (each needs its own increment)

1. **Hot SoA columns (E-001).** Records are still objects inside dense arrays. Moving position, heading and velocity into Float64Array columns needs a benchmark that shows a gain first, and must stay bit-exact, since Float64 storage is lossless for JS numbers.
2. **Ring buffers (E-003).** Events and observations are still arrays with `shift()` and drop counters. A ring buffer with an explicit overflow policy for each stream is a follow-up.
3. **Field Dictionary IDs, Blueprint resolver (E-002/E-004, E-005).** Not started. They need scope approval.
4. **Merging M0 behavior into LivingWorld.** M0's reflection-only motion is already covered by LivingWorld's `reflection` mode, so nothing is ported yet. M0 stays frozen until a concrete gap is found.
5. **Run-qualified handles.** Handles are not stamped with `runId`. A tool that keeps handles across worlds must not mix them.
