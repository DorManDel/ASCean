// Explicit snapshot migration (ADR R2-001, migration contract).
//
// Rules:
//  - The runtime only ever loads the current schema (2). Older files are accepted
//    only by calling migrateSnapshot / migrateTrial; LivingWorld.restore rejects them.
//  - A migration changes the file format, never simulated outcomes. It therefore
//    keeps `modelVersion` unchanged and refuses models it does not know.
//  - Every migration step is a pure function from one schema to the next, so a
//    future schema 3 adds one step and keeps the V1 → V2 step untouched.
//  - Migrated output is validated by the current validator before it is returned.
//
// projectToV1 is the reverse direction, but only as a read-only view for
// comparison: it is how the R1 golden hashes and V1 trial files are checked
// bit-for-bit against the schema-2 runtime. It drops the identity table.
//
// Trials are different from snapshots: a schema-2 trial's final identity table
// records slot history (removals, reuse) that a V1 file never stored. So a V1
// trial is never converted field by field into an ExperimentResult. It is turned
// into a replay plan (planV1TrialReplay), replayed, and the canonical schema-2
// record is exported from the replayed trial (convertTrialToV2 in trial.ts).
import type { SnapshotV1, Snapshot, ExperimentResultV1, Fish, Food, Obstacle, UserCommand, Metrics } from './contracts';
import type { IdentitySnapshot, SlotRecord } from './identity';
import { FIRST_GENERATION } from './identity';
import { LivingWorld, requireValue, MODEL_VERSION, SNAPSHOT_SCHEMA_VERSION } from './world';

/** Schemas this build can read. */
export const READABLE_SNAPSHOT_SCHEMAS = [1, 2] as const;

const KNOWN_MODELS: readonly string[] = [MODEL_VERSION];

type Versioned = { schema?: unknown; schemaVersion?: unknown };

/** Schema version of an unknown snapshot-shaped value, or undefined. */
export function snapshotSchemaOf(input: unknown): number | undefined {
  if (!input || typeof input !== 'object') return undefined;
  const v = input as Versioned;
  if (v.schemaVersion !== undefined) return typeof v.schemaVersion === 'number' ? v.schemaVersion : undefined;
  return typeof v.schema === 'number' ? v.schema : undefined;
}

/**
 * V1 → V2. Pure; does not validate (migrateSnapshot does).
 *
 * Identity: V1 had no slot table. Live entities get slots 0..n-1 in ascending
 * EntityId order (fish, food and obstacles share one id space), all at
 * FIRST_GENERATION, with an empty free list. `nextId` becomes
 * `identity.nextEntityId`, so no id is ever reissued.
 * Entities, logs, PRNG state, ticks and sequence are copied unchanged.
 *
 * Order: the V1 runtime simulated in array order, and schema 2 simulates in
 * ascending EntityId. They agree for every file the V1 runtime wrote. A V1 file
 * whose arrays are not ascending is rejected rather than sorted, because sorting
 * could change simulated outcomes while keeping the same modelVersion.
 */
export function migrateV1ToV2(v1: SnapshotV1): Snapshot {
  requireValue(v1 && v1.schema === 1, 'Not a schema-1 snapshot');
  requireValue(KNOWN_MODELS.includes(v1.model), 'Unsupported model version; models are never upgraded silently');
  requireValue(Array.isArray(v1.fish) && Array.isArray(v1.food) && Array.isArray(v1.obstacles), 'Invalid entities');
  for (const list of [v1.fish, v1.food, v1.obstacles] as { id: number }[][]) {
    requireValue(
      list.every((e, i) => i === 0 || list[i - 1]!.id < e.id),
      'V1 migration: entity arrays are not in ascending id order; refusing to reorder because it could change outcomes',
    );
  }
  const { fish, food, obstacles } = v1;
  const allIds = [...fish, ...food, ...obstacles].map(e => e.id).sort((a, b) => a - b);
  const slots: SlotRecord[] = allIds.map(entityId => ({ generation: FIRST_GENERATION, entityId }));
  const identity: IdentitySnapshot = { nextEntityId: v1.nextId, slots, freeSlots: [] };
  // Field order matches LivingWorld.snapshot().
  return structuredClone({
    schemaVersion: 2, modelVersion: v1.model, definition: v1.definition,
    tick: v1.tick, rng: v1.rng, sequence: v1.sequence,
    identity,
    fish, food, obstacles,
    foodInputG: v1.foodInputG, foodOutputG: v1.foodOutputG,
    events: v1.events, observations: v1.observations,
    discardedEvents: v1.discardedEvents, discardedObservations: v1.discardedObservations,
  });
}

/**
 * Bring any readable snapshot to the current schema and validate it.
 * Throws on unknown schemas, unknown models or any invalid content.
 */
export function migrateSnapshot(input: unknown): Snapshot {
  const schema = snapshotSchemaOf(input);
  requireValue(schema !== undefined, 'Missing snapshot schema version');
  requireValue((READABLE_SNAPSHOT_SCHEMAS as readonly number[]).includes(schema), `Unsupported snapshot schema ${schema}`);
  let s = structuredClone(input) as SnapshotV1 | Snapshot;
  if (schema === 1) s = migrateV1ToV2(s as SnapshotV1);
  requireValue((s as Snapshot).schemaVersion === SNAPSHOT_SCHEMA_VERSION, 'Migration did not reach the current schema');
  LivingWorld.validate(s as Snapshot);
  return s as Snapshot;
}

/**
 * Read-only V1 view of a schema-2 snapshot, field for field in V1 order.
 * Used to compare against R1 golden hashes and V1 trial files. Lossy: drops the
 * slot table, keeps `nextId`. Not a supported save format.
 */
export function projectToV1(s: Snapshot): SnapshotV1 {
  requireValue(s && s.schemaVersion === 2, 'projectToV1 expects a schema-2 snapshot');
  return structuredClone({
    schema: 1, model: s.modelVersion, definition: s.definition,
    tick: s.tick, rng: s.rng, nextId: s.identity.nextEntityId, sequence: s.sequence,
    fish: s.fish as Fish[], food: s.food as Food[], obstacles: s.obstacles as Obstacle[],
    foodInputG: s.foodInputG, foodOutputG: s.foodOutputG,
    events: s.events, observations: s.observations,
    discardedEvents: s.discardedEvents, discardedObservations: s.discardedObservations,
  });
}

/**
 * How to replay a schema-1 trial on the schema-2 runtime. Deliberately NOT an
 * ExperimentResult: it has no schema-2 final state, because that can only come
 * from actually replaying the commands (see convertTrialToV2).
 */
export type V1TrialReplayPlan = {
  /** Migrated initial state: the starting point for the replay. */
  initial: Snapshot;
  commands: UserCommand[];
  /** The replayed final state must equal this byte for byte in the V1 view (projectToV1). */
  v1Final: SnapshotV1;
  metrics: Metrics;
  note: string;
};

/** Build the replay plan for a schema-1 trial. Validates both V1 snapshots through migration. */
export function planV1TrialReplay(input: unknown): V1TrialReplayPlan {
  const r = input as ExperimentResultV1;
  requireValue(r && r.schema === 1 && Array.isArray(r.commands), 'Not a schema-1 trial');
  migrateSnapshot(r.final); // reject an invalid V1 final before spending a replay on it
  return {
    initial: migrateSnapshot(r.initial),
    commands: structuredClone(r.commands),
    v1Final: structuredClone(r.final),
    metrics: structuredClone(r.metrics),
    note: r.note,
  };
}
