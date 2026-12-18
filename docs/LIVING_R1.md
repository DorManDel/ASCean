# Living Ocean R1: audit, replay contract and readability pass

Status: **proposed, owner review pending**. Branch `feature/claude-living-ocean-r1`, based on PR #7 head `355ed6011edfb009fd28fbeba16bc3d784bcdbbe`. No model change: simulated behavior is bit-identical to #7.

## Why #7 is the base

All refs matched `docs/ai/REPOSITORY_AUDIT.md` on 2026-12-18. #7 contains #6 (M0 World) plus the Hub carry-over from #4, so it is the only branch with World, movement, food, vision and replay together. #1 is an older competing M0. #8 (E-001–E-004 identity/storage design) and the #10–#13 UI chain do not touch `packages/core/src/living/`, so this branch does not conflict with them. They are not merged here.

## Baseline gates on #7 (rerun, not copied)

| Gate | Result on 355ed60 |
|---|---|
| `npm run typecheck` | pass |
| `npm test` | 34 pass (21 TS + 13 JS) |
| `npm run build` | pass |
| `npm run smoke`, `smoke:dev` (1280, 390 px) | pass |
| `npm run smoke:living`, `--dev` (1440, 390 px) | pass |

Environment: Linux container, Node 24.22.3 (unit tests also on Node 22.23.5), Chromium 158 headless, emulated viewports only.

The functional acceptance gates were already met. The one gap was readability: `world.ts`, `models.ts` and `trial.ts` were written as dense one-line statements, against the project rule for simple, human-readable TypeScript. R1 fixes only that and adds a stronger determinism guard.

## What changed

1. `tests/living-golden.test.ts`: five scenarios hashed on the unmodified #7 code. Together they cover 2–10 fish, all habitats, reflection mode, obstacles, current on/off, parameter changes, passive drift, move, remove, cruiser species and turbidity. Each also checks that replay rebuilds the same hash. The same hashes are produced on Node 22 and Node 24.
2. `packages/core/src/living/{models,world,trial}.ts`: same logic, laid out readably. `step()` is now six named phases (sense, decide, swim, move, ingest, observe). Magic numbers are named constants with units. Comments state the invariants. Arithmetic order, snapshot field order, event text and error messages are unchanged on purpose, because replay compares JSON strings.

## Deterministic replay: exact assertions

`Trial.replay(result)` passes only if every check below holds. Otherwise it throws and leaves no partial state.

- `result.schema === 1`, there are at most 4,096 commands, and both the `initial` and `final` snapshots pass `LivingWorld.validate`. Validation covers model `living-1`, finite numbers, clocks, the ID allocator, unique IDs, no penetrating bodies and the food ledger within 1e-7 g.
- `final.tick − initial.tick ≤ 100,000`.
- Commands are applied in recorded order at their stamped tick. Each command must match the run ID, the current tick and the next sequence number. Each one is applied to a temporary copy and rejected atomically.
- Commands must be in tick order, and none may be stamped after `final.tick`.
- `JSON.stringify(replayed.snapshot()) === JSON.stringify(final)`. This covers the complete state: entities, PRNG, allocator, sequence, perceptions, bounded logs and discard counts.
- `JSON.stringify(replayed.metrics()) === JSON.stringify(result.metrics)`.

Pause and step: `Trial.step()` advances exactly one tick of 1/30 s. `advance(seconds)` runs at most 8 ticks per call and drops the rest of the wall time (counted in `droppedWallSeconds`), so the render rate never changes the result. `pauseOnIngest` stops on the tick where gut mass rises. The browser smokes and `tests/living.test.ts` test 3 cover this.

## Known limits (unchanged from #7)

- Bit-exact replay is guaranteed only for the same model, schema and JavaScript engine arithmetic. It was checked on V8 (Node 22 and 24, Chromium). It is not proven on other engines.
- Event and observation logs keep 512 entries each, with discard counts. The command recorder rejects input after 4,096 commands. Imports are limited to 10 MB. A replay can cover at most 100,000 ticks. Longer runs need checkpoint segments.
- Fish are processed in a fixed order, so a later fish sees earlier fish's new positions during contact checks. This is deterministic but order-dependent.
- Species, vision, hunger and ingestion rate are illustrative. There is no digestion, energy, growth or calibrated contact model.

## Architecture decision (owner decided 2026-12-18)

The repository has three World implementations: the legacy JS `site/shared/world-prototype.mjs` (for `/ocean/`, `/lab/`), the M0 TS `World` in `packages/core/src/index.ts` (for `/…/foundation/`) and `LivingWorld` (for `/…/living/`). The rule is "one authoritative World". The Living routes satisfy it, but the repository as a whole does not. Recommendation: name `LivingWorld` the authoritative engine. Keep M0 and legacy as frozen, labeled reference baselines with no new features. Fold M0's useful parts (the fixed-clock Runner and the reflection oracle test) into the living package during R2, alongside the E-001–E-004 identity/storage migration from #8. That migration changes the snapshot schema, so it needs owner approval.

**Owner decision (Dor, 2026-12-18):** LivingWorld becomes the single authoritative engine. Legacy and M0 Worlds stay as frozen, labeled references; they are not deleted and their useful functionality is preserved. R2 direction is approved, including E-001–E-004 and a versioned snapshot migration. R2 is developed incrementally on a separate feature branch: ADR and migration contract first, then identity management, generational handles, storage and tests. Schema version is distinct from model version. No merge or deployment without explicit approval.
