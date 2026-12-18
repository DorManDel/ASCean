import type { Vec3 } from '../index';
import type { IdentitySnapshot } from './identity';
export type { Vec3 };
export type Evidence = 'source_verified' | 'calibrated' | 'illustrative' | 'proposed' | 'unknown';
export type HabitatKind = 'marine' | 'brackish' | 'freshwater';
export type Habitat = { name: string; kind: HabitatKind; temperatureC: number; salinityPsu: number; oxygenMgL: number; turbidity: number; surfaceY: number; densityKgM3: number; surfaceLight: number; attenuationPerM: number; current: Vec3 };
export type Parameters = { speed: number; acceleration: number; turnRate: number; visionRange: number; fovDegrees: number; passive: boolean };
export type ExperimentDefinition = { schema: 1; model: 'living-1'; runId: string; seed: number; count: number; species: 'forager' | 'cruiser'; habitat: Habitat; parameters: Parameters; motion: 'steering' | 'reflection' };
export type Stimulus = { id: number; kind: 'food' | 'fish'; position: Vec3; distanceCm: number; channel: 'vision' };
export type Perception = { tick: number; candidates: number; detected: Stimulus[]; rejected: { id: number; reason: 'range' | 'outside FOV' | 'occluded' | 'dark' }[] };
export type Fish = { id: number; species: 'forager' | 'cruiser'; habitatKind: HabitatKind; position: Vec3; heading: Vec3; desired: Vec3; swimVelocity: Vec3; waterDrift: Vec3; worldVelocity: Vec3; gutG: number; structuralG: number; reserveG: number; capacityG: number; goal: string; target: number | null; perceived: Perception; pathCm: number; collisions: number; firstFoodTick: number | null };
export type Food = { id: number; position: Vec3; quantityG: number; kind: 'pellet' };
export type Obstacle = { id: number; position: Vec3; radiusCm: number };
export type Action =
 | { type: 'addFood'; position: Vec3; quantityG: number }
 | { type: 'addFish'; position: Vec3; species: 'forager' | 'cruiser' }
 | { type: 'addObstacle'; position: Vec3; radiusCm: number }
 | { type: 'move'; id: number; position: Vec3 }
 | { type: 'remove'; id: number }
 | { type: 'current'; velocity: Vec3 }
 | { type: 'parameters'; value: Parameters };
export type UserCommand = { schema: 1; runId: string; tick: number; sequence: number; action: Action };
export type SimulationEvent = { schema: 1; tick: number; type: 'command' | 'decision' | 'ingest' | 'contact'; entityId?: number; detail: string; amountG?: number };
export type Observation = { schema: 1; tick: number; fishId: number; position: Vec3; goal: string; detected: number[]; gutG: number; pathCm: number; status: 'sampled' };
/** Biological/behavioral model version. Changes only when simulated outcomes change. */
export type ModelVersion = 'living-1';
/** Snapshot schema 1 (R1 and earlier). Read-only legacy format: accepted only through explicit migration. */
export type SnapshotV1 = { schema: 1; model: ModelVersion; definition: ExperimentDefinition; tick: number; rng: number; nextId: number; sequence: number; fish: Fish[]; food: Food[]; obstacles: Obstacle[]; foodInputG: number; foodOutputG: number; events: SimulationEvent[]; observations: Observation[]; discardedEvents: number; discardedObservations: number };
/**
 * Snapshot schema 2 (ADR R2-001). `schemaVersion` versions this file format;
 * `modelVersion` versions the simulated biology/behavior. They change independently.
 * Entity arrays are in update order (ascending EntityId), never physical storage order.
 */
export type Snapshot = { schemaVersion: 2; modelVersion: ModelVersion; definition: ExperimentDefinition; tick: number; rng: number; sequence: number; identity: IdentitySnapshot; fish: Fish[]; food: Food[]; obstacles: Obstacle[]; foodInputG: number; foodOutputG: number; events: SimulationEvent[]; observations: Observation[]; discardedEvents: number; discardedObservations: number };
export type SnapshotV2 = Snapshot;
export type Metrics = { status: 'modeled'; reached: number; latencySeconds: number | null; pathCm: number; collisions: number; foodBalanceErrorG: number };
/** Trial record schema 1: wraps V1 snapshots. Replayed only through explicit migration. */
export type ExperimentResultV1 = { schema: 1; initial: SnapshotV1; commands: UserCommand[]; final: SnapshotV1; metrics: Metrics; note: string };
/** Trial record schema 2: wraps V2 snapshots. `migratedFrom` is set when the initial state came from an older schema. */
export type ExperimentResult = { schema: 2; initial: Snapshot; commands: UserCommand[]; final: Snapshot; metrics: Metrics; note: string; migratedFrom?: 1 };
export interface SensorChannel { readonly name: 'vision' | 'lateral-line' | 'hearing' | 'chemical' | 'touch' | 'physiology'; readonly status: 'implemented' | 'unavailable'; }
export const SENSORS: readonly SensorChannel[] = [{ name: 'vision', status: 'implemented' }, ...(['lateral-line','hearing','chemical','touch','physiology'] as const).map(name => ({ name, status: 'unavailable' as const }))];
