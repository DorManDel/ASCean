// LivingWorld: the single authoritative owner of Living Ocean state.
//
// Everything that affects the future (entities, clocks, PRNG, identity table, logs)
// is captured by snapshot(), a plain schema-2 object. Callers only ever receive
// detached copies. Entities live in EntityStorage (storage.ts): dense per-kind
// arrays with Swap-and-Pop removal, a generational slot table and an EntityId
// registry. Physical storage order is not semantic and is never saved.
// One step() advances one fixed tick in this order:
//   1. sense    – every fish samples vision from the same start-of-tick state
//   2. decide   – rule policy picks a goal from its own observations only
//   3. swim     – bounded turn and acceleration toward the desired direction
//   4. move     – add water current, clamp to the tank, stop on swept contact
//   5. ingest   – move eligible food mass into the gut (no digestion)
//   6. observe  – every 10 ticks, record a bounded observation sample
// Steps 2–6 run fish by fish in update order (ascending EntityId, identical to the
// V1 array order), so later fish see earlier fish's new positions during contact
// checks. Update order is part of replay; physical storage order is not.
import type { Vec3, Fish, Food, Obstacle, Snapshot, ExperimentDefinition, UserCommand, Action, SimulationEvent, Parameters, Habitat, Observation } from './contracts';
import { EntityStorage, type EntityKind } from './storage';
import { validateIdentity, type EntityId, type Handle } from './identity';
import {
  BOUNDS, DT, ZERO, add, sub, scale, length, unit, distance, turn, clamp, segmentDistance,
  vision, policy, sampleWater, type Intent,
} from './models';

// Instrument limits and fixture constants. Illustrative, not biological values.
const FISH_RADIUS_CM = 6;
/** Two fish bodies touch when their centres are closer than this. */
const FISH_CONTACT_CM = 2 * FISH_RADIUS_CM;
/** Fish start steering away from a wall inside this margin. */
const WALL_MARGIN_CM = 45;
const WALL_STEERING_WEIGHT = 3;
const CRUISER_SPEED_FACTOR = 0.8;
const EAT_DISTANCE_CM = 10;
/** Software experiment coefficient, not a species feeding constant. */
const INGEST_RATE_G_PER_S = 0.6;
const LOG_LIMIT = 512;
const OBSERVATION_INTERVAL_TICKS = 10;
const ENTITY_LIMIT = 500;
const TICK_LIMIT = 10_000_000;
// Fixture body stores (grams). Kept disjoint: structure, reserve and gut never overlap.
const STRUCTURAL_G = 2;
const RESERVE_G = 0.2;
const GUT_CAPACITY_G = 1;

// ---------------------------------------------------------------------------
// Validation helpers. They throw and never mutate.
// ---------------------------------------------------------------------------

export function requireValue(ok: unknown, message: string): asserts ok {
  if (!ok) throw Error(message);
}

const integer = (n: number, min = 0, max = Number.MAX_SAFE_INTEGER) => Number.isSafeInteger(n) && n >= min && n <= max;
const finite = (n: number, min: number, max: number) => Number.isFinite(n) && n >= min && n <= max;
const AXES = ['x', 'y', 'z'] as const;

export function validatePosition(p: Vec3, margin = 0) {
  requireValue(p && AXES.every(a => finite(p[a], margin, BOUNDS[a] - margin)), 'Position outside experimental tank');
}

function validateVelocity(p: Vec3) {
  requireValue(p && AXES.every(a => finite(p[a], -100, 100)), 'Invalid current');
}

export function validateParameters(p: Parameters) {
  requireValue(
    p && finite(p.speed, 0, 100) && finite(p.acceleration, 1, 200) && finite(p.turnRate, 0.1, 6)
      && finite(p.visionRange, 10, 1000) && finite(p.fovDegrees, 10, 360) && typeof p.passive === 'boolean',
    'Invalid experimental parameters',
  );
}

function validateHabitat(h: Habitat) {
  requireValue(h && ['marine', 'brackish', 'freshwater'].includes(h.kind) && typeof h.name === 'string' && h.name.length < 100, 'Invalid habitat');
  requireValue(
    finite(h.temperatureC, -2, 40) && finite(h.salinityPsu, 0, 45) && finite(h.oxygenMgL, 0, 20)
      && finite(h.turbidity, 0, 10) && finite(h.surfaceY, BOUNDS.y, 1000500) && finite(h.densityKgM3, 990, 1040)
      && finite(h.surfaceLight, 0, 1) && finite(h.attenuationPerM, 0, 5),
    'Invalid water field',
  );
  const salinityMatchesKind = h.kind === 'freshwater' ? h.salinityPsu <= 0.5
    : h.kind === 'brackish' ? h.salinityPsu > 0.5 && h.salinityPsu < 30
    : h.salinityPsu >= 30;
  requireValue(salinityMatchesKind, 'Habitat/salinity mismatch');
  validateVelocity(h.current);
}

function validateDefinition(d: ExperimentDefinition) {
  requireValue(d && d.schema === 1 && d.model === 'living-1' && typeof d.runId === 'string' && d.runId.length > 0 && d.runId.length <= 80, 'Unsupported experiment');
  requireValue(
    integer(d.seed, 0, 0xffffffff) && integer(d.count, 1, 100)
      && ['forager', 'cruiser'].includes(d.species) && ['steering', 'reflection'].includes(d.motion),
    'Invalid fixture',
  );
  validateParameters(d.parameters);
  validateHabitat(d.habitat);
}

function allFinite(input: unknown, depth = 0): void {
  requireValue(depth < 30, 'Snapshot nesting limit');
  if (typeof input === 'number') requireValue(Number.isFinite(input), 'Nonfinite state');
  else if (input && typeof input === 'object') for (const v of Object.values(input)) allFinite(v, depth + 1);
}

/** Floating-point sum in the given order. Callers pass update order so results replay bit-exactly. */
const sum = <T>(items: readonly T[], value: (item: T) => number) => items.reduce((n, item) => n + value(item), 0);

/** Food ledger error: introduced − removed − still in water − in guts. Zero when conserved. */
function foodBalanceError(ledger: { foodInputG: number; foodOutputG: number }, food: readonly Food[], fish: readonly Fish[]) {
  return ledger.foodInputG - ledger.foodOutputG - sum(food, f => f.quantityG) - sum(fish, f => f.gutG);
}

/** Snapshot schema written by this runtime. Older schemas go through snapshot-migration.ts. */
export const SNAPSHOT_SCHEMA_VERSION = 2;
/** Simulated model version. Bump only when outcomes change, together with golden hashes. */
export const MODEL_VERSION = 'living-1';

/** Mutable runtime state. Everything except entity storage is copied into snapshots as is. */
type State = {
  definition: ExperimentDefinition;
  tick: number; rng: number; sequence: number;
  entities: EntityStorage<Fish, Food, Obstacle>;
  foodInputG: number; foodOutputG: number;
  events: SimulationEvent[]; observations: Observation[];
  discardedEvents: number; discardedObservations: number;
};

// ---------------------------------------------------------------------------
// World
// ---------------------------------------------------------------------------

export class LivingWorld {
  #s: State;

  constructor(input: ExperimentDefinition) {
    validateDefinition(input);
    this.#s = {
      definition: structuredClone(input),
      tick: 0, rng: input.seed, sequence: 0,
      entities: new EntityStorage(),
      foodInputG: 0, foodOutputG: 0,
      events: [], observations: [], discardedEvents: 0, discardedObservations: 0,
    };
    // Lay the starting school out in columns of up to 10 on the left of the tank.
    for (let i = 0; i < input.count; i++) {
      const rows = input.count <= 10 ? Math.min(input.count, 5) : 10;
      const x = 150 + Math.floor(i / rows) * 70;
      const y = 50 + (i % rows) * (400 / Math.max(1, rows - 1));
      this.#addFish({ x, y: input.count === 1 ? 250 : y, z: 150 }, input.species);
    }
  }

  get tick() { return this.#s.tick; }
  get gutMassG() { return sum(this.#fish(), f => f.gutG); }

  /** Detached copy of the complete state (schema 2). Entity arrays are in update order. */
  snapshot(): Snapshot { return structuredClone(this.#view()); }

  /** Schema-2 view sharing live objects. Internal: only for read-only validation and cloning. */
  #view(): Snapshot {
    const s = this.#s;
    // Field order is part of the serialized snapshot and the golden hashes; keep it stable.
    return {
      schemaVersion: 2, modelVersion: 'living-1', definition: s.definition,
      tick: s.tick, rng: s.rng, sequence: s.sequence,
      identity: s.entities.identitySnapshot(),
      fish: this.#fish(), food: this.#food(), obstacles: this.#obstacles(),
      foodInputG: s.foodInputG, foodOutputG: s.foodOutputG,
      events: s.events, observations: s.observations,
      discardedEvents: s.discardedEvents, discardedObservations: s.discardedObservations,
    };
  }

  /** Detached copy of one fish, or undefined. */
  inspect(id: EntityId) {
    const f = this.#s.entities.get('fish', id);
    return f ? structuredClone(f) : undefined;
  }

  /** Current generational handle of a live entity, or undefined. Handles are runtime references, not identity. */
  handleOf(id: EntityId): Handle | undefined {
    const h = this.#s.entities.handleOf(id);
    return h ? { ...h } : undefined;
  }

  /** Detached copy of the entity behind `handle`, or undefined if the handle is stale. */
  resolve(handle: Handle): { kind: EntityKind; record: Fish | Food | Obstacle } | undefined {
    const hit = this.#s.entities.resolve(handle);
    return hit ? structuredClone(hit) : undefined;
  }

  // Update-order views. Each call builds a new array of live records.
  #fish() { return this.#s.entities.ordered('fish'); }
  #food() { return this.#s.entities.ordered('food'); }
  #obstacles() { return this.#s.entities.ordered('obstacle'); }

  /** Linear congruential PRNG (Numerical Recipes constants); its state is saved in snapshots. */
  #random() {
    this.#s.rng = (Math.imul(this.#s.rng, 1664525) + 1013904223) >>> 0;
    return this.#s.rng / 4294967296;
  }

  // Stable monotonic IDs shared by all entity kinds are issued by EntityStorage.create,
  // atomically with slot allocation, and are never reused.

  #addFish(position: Vec3, species: 'forager' | 'cruiser') {
    this.#s.entities.create('fish', id => this.#newFish(id, position, species));
  }

  /** The heading draw consumes one PRNG value; the id does not touch the PRNG. */
  #newFish(id: EntityId, position: Vec3, species: 'forager' | 'cruiser'): Fish {
    const heading = unit({ x: 1, y: (this.#random() - 0.5) * 0.08, z: 0 });
    // Field order is part of the serialized snapshot; keep it stable.
    return {
      id, species, habitatKind: this.#s.definition.habitat.kind,
      position: { ...position }, heading, desired: { ...heading },
      swimVelocity: ZERO(), waterDrift: ZERO(), worldVelocity: ZERO(),
      gutG: 0, structuralG: STRUCTURAL_G, reserveG: RESERVE_G, capacityG: GUT_CAPACITY_G,
      goal: 'ready', target: null, perceived: { tick: 0, candidates: 0, detected: [], rejected: [] },
      pathCm: 0, collisions: 0, firstFoodTick: null,
    };
  }

  /** Append to the bounded event log; the oldest entry is dropped and counted. */
  #event(event: Omit<SimulationEvent, 'schema' | 'tick'>) {
    this.#s.events.push({ schema: 1, tick: this.tick, ...event });
    if (this.#s.events.length > LOG_LIMIT) {
      this.#s.events.shift();
      this.#s.discardedEvents++;
    }
  }

  // ----- Commands ----------------------------------------------------------

  /**
   * Apply one recorded user command atomically.
   * The command must match this run, the current tick and the next sequence number.
   * It is applied to a temporary copy first; on any error the real state is untouched.
   */
  command(command: UserCommand) {
    requireValue(
      command?.schema === 1 && command.runId === this.#s.definition.runId
        && command.tick === this.tick && command.sequence === this.#s.sequence,
      'Stale, duplicate or out-of-order command',
    );
    const candidate = LivingWorld.restore(this.snapshot());
    candidate.#apply(structuredClone(command.action));
    candidate.#s.sequence++;
    candidate.#event({ type: 'command', detail: JSON.stringify(command.action) });
    LivingWorld.validate(candidate.#view());
    this.#s = candidate.#s;
  }

  #apply(a: Action) {
    const s = this.#s;
    switch (a.type) {
      case 'parameters':
        validateParameters(a.value);
        s.definition.parameters = a.value;
        return;
      case 'current':
        validateVelocity(a.velocity);
        s.definition.habitat.current = a.velocity;
        return;
      case 'remove': {
        const fish = s.entities.get('fish', a.id);
        const food = s.entities.get('food', a.id);
        requireValue(s.entities.kindOf(a.id), 'Unknown entity');
        // Removing a fish exports its gut contents; removing food exports the pellet.
        s.foodOutputG += (fish?.gutG ?? 0) + (food?.quantityG ?? 0);
        s.entities.remove(a.id);
        return;
      }
      case 'move': {
        const kind = s.entities.kindOf(a.id);
        requireValue(kind, 'Unknown entity');
        const entity = s.entities.get(kind, a.id)!;
        const radius = 'radiusCm' in entity ? entity.radiusCm : 'heading' in entity ? FISH_RADIUS_CM : 0;
        validatePosition(a.position, radius);
        this.#requireFreeSpace(a.position, radius, a.id);
        entity.position = a.position;
        return;
      }
    }
    requireValue(s.entities.size < ENTITY_LIMIT, `Fixture entity limit (${ENTITY_LIMIT})`);
    switch (a.type) {
      case 'addFood':
        validatePosition(a.position);
        requireValue(finite(a.quantityG, 0.001, 100), 'Invalid food grams');
        this.#requireFreeSpace(a.position, 0);
        s.entities.create('food', id => ({ id, position: a.position, quantityG: a.quantityG, kind: 'pellet' }));
        s.foodInputG += a.quantityG;
        return;
      case 'addFish':
        requireValue(['forager', 'cruiser'].includes(a.species), 'Unknown illustrative species');
        validatePosition(a.position, FISH_RADIUS_CM);
        this.#requireFreeSpace(a.position, FISH_RADIUS_CM);
        this.#addFish(a.position, a.species);
        return;
      case 'addObstacle':
        requireValue(finite(a.radiusCm, 5, 80), 'Invalid obstacle radius');
        validatePosition(a.position, a.radiusCm);
        this.#requireFreeSpace(a.position, a.radiusCm);
        requireValue(!s.entities.dense('food').some(f => distance(f.position, a.position) <= a.radiusCm), 'Obstacle overlaps food');
        s.entities.create('obstacle', id => ({ id, position: a.position, radiusCm: a.radiusCm }));
        return;
    }
    throw Error('Unknown command');
  }

  /** Reject placements that overlap an obstacle, or (for bodies with a radius) a fish. Order-independent. */
  #requireFreeSpace(position: Vec3, radius: number, ignoreId = -1) {
    requireValue(
      !this.#s.entities.dense('obstacle').some(o => o.id !== ignoreId && distance(position, o.position) <= radius + o.radiusCm),
      'Placement intersects obstacle',
    );
    if (radius > 0) {
      requireValue(
        !this.#s.entities.dense('fish').some(f => f.id !== ignoreId && distance(position, f.position) < radius + FISH_RADIUS_CM),
        'Placement intersects fish',
      );
    }
  }

  // ----- Simulation step ---------------------------------------------------

  /** Advance exactly one fixed tick (DT seconds). */
  step() {
    const s = this.#s;
    requireValue(this.tick < TICK_LIMIT, 'Trial tick limit reached');
    s.tick++;
    // Fish and obstacles cannot appear or disappear inside a tick, so these update-order
    // views stay valid. Food can be eaten up, so stages look it up by id instead.
    const fish = this.#fish();
    const food = this.#food();
    const obstacles = this.#obstacles();
    // 1. All sensors sample the same start-of-tick state, in update order
    //    (vision's candidate and rejection lists are ordered by its inputs).
    const sensed = fish.map(f => vision(f, fish, food, obstacles, s.definition.habitat, s.definition.parameters, s.tick));
    for (const [index, f] of fish.entries()) {
      f.perceived = sensed[index]!;
      const intent = this.#decide(f);
      this.#swim(f, intent);
      this.#move(f);
      this.#ingest(f);
      this.#observe(f);
    }
  }

  /** 2. Pick a goal from own state and detected stimuli; rejection diagnostics are never passed in. */
  #decide(f: Fish): Intent {
    const p = this.#s.definition.parameters;
    // The policy gets a detached projection of the fish's own state only.
    const intent = policy({ position: { ...f.position }, heading: { ...f.heading }, gutG: f.gutG, capacityG: f.capacityG }, f.perceived.detected);
    let desired = intent.desired;
    // Anticipatory wall steering uses the fish's own position, not hidden resource state.
    const wallPush = ZERO();
    for (const a of AXES) {
      if (f.position[a] < WALL_MARGIN_CM) wallPush[a] = 1;
      else if (f.position[a] > BOUNDS[a] - WALL_MARGIN_CM) wallPush[a] = -1;
    }
    if (length(wallPush) > 0) {
      desired = unit(add(desired, scale(wallPush, WALL_STEERING_WEIGHT)));
      intent.goal = 'wall avoidance';
    }
    if (p.passive) {
      intent.goal = 'passive drift';
      intent.speedScale = 0;
      intent.target = null;
    }
    if (intent.goal !== f.goal || intent.target !== f.target) {
      const hunger = (1 - f.gutG / f.capacityG).toFixed(3);
      const visible = f.perceived.detected.map(e => e.id).join(',');
      this.#event({ type: 'decision', entityId: f.id, detail: `${intent.goal}; hunger=${hunger}; visible=${visible}; target=${intent.target ?? 'none'}` });
    }
    f.goal = intent.goal;
    f.target = intent.target;
    f.desired = { ...desired };
    return intent;
  }

  /**
   * 3. Water-relative swimming. Heading turns at most turnRate·DT toward the desired
   * direction and velocity changes by at most acceleration·DT. Heading follows the
   * swim velocity, so drift from current never makes the body point backward.
   * Reflection mode ignores this and is handled in #move.
   */
  #swim(f: Fish, intent: Intent) {
    if (this.#s.definition.motion !== 'steering') return;
    const p = this.#s.definition.parameters;
    const rotated = turn(f.heading, f.desired, p.turnRate * DT);
    const speedFactor = f.species === 'cruiser' ? CRUISER_SPEED_FACTOR : 1;
    const targetVelocity = scale(rotated, p.speed * speedFactor * intent.speedScale);
    const delta = sub(targetVelocity, f.swimVelocity);
    f.swimVelocity = add(f.swimVelocity, scale(delta, Math.min(1, p.acceleration * DT / (length(delta) || 1))));
    if (length(f.swimVelocity) > 1e-8) f.heading = unit(f.swimVelocity);
  }

  /** 4. Displace by swim velocity plus current, clamp to the tank and stop on swept contact. */
  #move(f: Fish) {
    const s = this.#s;
    const p = s.definition.parameters;
    f.waterDrift = sampleWater(s.definition.habitat, f.position).current;
    const before = { ...f.position };
    let next = add(before, scale(add(f.swimVelocity, f.waterDrift), DT));
    if (s.definition.motion === 'reflection') {
      // Labeled comparison baseline: straight lines that bounce off walls and ignore steering.
      // Feeding still uses the same limited sensory pathway.
      if (length(f.swimVelocity) < 1e-6 && !p.passive) f.swimVelocity = scale(f.heading, p.speed);
      next = add(before, scale(add(scale(f.heading, p.passive ? 0 : p.speed), f.waterDrift), DT));
      for (const a of AXES) {
        if (next[a] < FISH_RADIUS_CM || next[a] > BOUNDS[a] - FISH_RADIUS_CM) {
          next[a] = clamp(next[a], FISH_RADIUS_CM, BOUNDS[a] - FISH_RADIUS_CM);
          f.heading[a] *= -1;
        }
      }
      f.swimVelocity = scale(f.heading, p.passive ? 0 : p.speed);
    }
    // Hard tank bounds are the final guard behind anticipatory wall steering.
    let contact = false;
    for (const a of AXES) {
      const bounded = clamp(next[a], FISH_RADIUS_CM, BOUNDS[a] - FISH_RADIUS_CM);
      if (bounded !== next[a]) contact = true;
      next[a] = bounded;
    }
    // Conservative swept-sphere stop: no tunneling, but bodies can jam.
    // Not a calibrated contact-force or hydrodynamic model; contact is not injury.
    const hitsObstacle = s.entities.dense('obstacle').some(o => segmentDistance(before, next, o.position) < o.radiusCm + FISH_RADIUS_CM);
    // `!hitsObstacle &&` keeps the original short-circuit: skip the fish scan once an obstacle already stops us.
    const hitsFish = !hitsObstacle && s.entities.dense('fish').some(other => other.id !== f.id && segmentDistance(before, next, other.position) < FISH_CONTACT_CM);
    if (hitsObstacle || hitsFish) {
      next = before;
      contact = true;
    }
    if (contact) {
      f.collisions++;
      this.#event({ type: 'contact', entityId: f.id, detail: 'Swept contact stop / wall clamp; no injury model' });
    }
    f.position = next;
    f.worldVelocity = scale(sub(next, before), 1 / DT);
    f.pathCm += distance(before, next);
  }

  /**
   * 5. Ingestion: food → gut transfer, not digestion.
   * Requires the target to be currently detected, within EAT_DISTANCE_CM after moving,
   * with a clear line past obstacles and room in the gut. Stable fish order resolves
   * competition, so mass is never consumed twice.
   */
  #ingest(f: Fish) {
    const s = this.#s;
    if (s.definition.parameters.passive || f.target === null) return;
    const food = s.entities.get('food', f.target);
    if (!food || !this.#canEat(f, food)) return;
    const amount = Math.min(food.quantityG, Math.max(0, f.capacityG - f.gutG), INGEST_RATE_G_PER_S * DT);
    if (amount > 1e-10) {
      food.quantityG -= amount;
      f.gutG += amount;
      f.firstFoodTick ??= s.tick;
      this.#event({ type: 'ingest', entityId: f.id, amountG: amount, detail: `Food ${food.id} → gut; visual eligibility + distance ≤10 cm` });
    }
    if (food.quantityG < 1e-10) {
      // Floating-point residue is booked as removed so the ledger stays exact.
      s.foodOutputG += food.quantityG;
      s.entities.remove(food.id);
    }
  }

  #canEat(f: Fish, food: Food) {
    return f.perceived.detected.some(e => e.id === food.id)
      && distance(f.position, food.position) <= EAT_DISTANCE_CM
      && !this.#s.entities.dense('obstacle').some(o => segmentDistance(f.position, food.position, o.position) <= o.radiusCm);
  }

  /** 6. Bounded observation sample every OBSERVATION_INTERVAL_TICKS ticks. */
  #observe(f: Fish) {
    const s = this.#s;
    if (s.tick % OBSERVATION_INTERVAL_TICKS !== 0) return;
    s.observations.push({
      schema: 1, tick: s.tick, fishId: f.id, position: { ...f.position }, goal: f.goal,
      detected: f.perceived.detected.map(e => e.id), gutG: f.gutG, pathCm: f.pathCm, status: 'sampled',
    });
    if (s.observations.length > LOG_LIMIT) {
      s.observations.shift();
      s.discardedObservations++;
    }
  }

  // ----- Read-only results -------------------------------------------------

  /** Modeled outcomes of the current state (not biological validation). */
  metrics() {
    const fish = this.#fish();
    const latencies = fish.flatMap(f => (f.firstFoodTick === null ? [] : [f.firstFoodTick * DT]));
    return {
      status: 'modeled' as const,
      reached: latencies.length,
      latencySeconds: latencies.length ? Math.min(...latencies) : null,
      pathCm: sum(fish, f => f.pathCm),
      collisions: sum(fish, f => f.collisions),
      foodBalanceErrorG: foodBalanceError(this.#s, this.#food(), fish),
    };
  }

  // ----- Snapshot validation and restore -----------------------------------

  /**
   * Throw unless `s` is a complete, self-consistent schema-2 snapshot.
   * Schema 1 input is rejected here on purpose: call migrateSnapshot() first.
   */
  static validate(s: Snapshot) {
    requireValue(s && typeof s === 'object', 'Unsupported snapshot');
    requireValue((s as { schema?: unknown }).schema !== 1, 'Snapshot schema 1 must be migrated explicitly (migrateSnapshot)');
    requireValue(s.schemaVersion === SNAPSHOT_SCHEMA_VERSION, 'Unsupported snapshot schema version');
    requireValue(s.modelVersion === MODEL_VERSION, 'Unsupported model version; models are never upgraded silently');
    allFinite(s);
    validateDefinition(s.definition);
    validateIdentity(s.identity);
    requireValue(
      integer(s.tick, 0, TICK_LIMIT) && integer(s.rng, 0, 0xffffffff) && integer(s.sequence)
        && integer(s.discardedEvents) && integer(s.discardedObservations),
      'Invalid clocks/allocator',
    );
    requireValue(
      Array.isArray(s.fish) && Array.isArray(s.food) && Array.isArray(s.obstacles)
        && s.fish.length + s.food.length + s.obstacles.length <= ENTITY_LIMIT,
      'Invalid entities',
    );
    const ids = new Set<number>();
    for (const list of [s.fish, s.food, s.obstacles]) {
      // Update order: strictly ascending EntityId inside each kind.
      for (const [i, e] of list.entries()) {
        requireValue(integer(e.id, 1) && e.id < s.identity.nextEntityId && !ids.has(e.id), 'Invalid entity identity');
        requireValue(i === 0 || list[i - 1]!.id < e.id, 'Entities not in update order');
        ids.add(e.id);
        validatePosition(e.position);
      }
    }
    // Every entity owns exactly one live slot and every live slot belongs to an entity.
    const live = s.identity.slots.filter(r => r.entityId !== null);
    requireValue(live.length === ids.size && live.every(r => ids.has(r.entityId!)), 'Identity table does not match entities');
    for (const f of s.fish) validateFish(s, f);
    for (const e of s.food) requireValue(e.kind === 'pellet' && finite(e.quantityG, 0, 100), 'Invalid food');
    for (const e of s.obstacles) {
      requireValue(finite(e.radiusCm, 5, 80), 'Invalid obstacle');
      validatePosition(e.position, e.radiusCm);
      requireValue(
        !s.food.some(food => distance(food.position, e.position) <= e.radiusCm)
          && !s.obstacles.some(o => o.id !== e.id && distance(o.position, e.position) <= o.radiusCm + e.radiusCm),
        'Overlapping obstacle/resource',
      );
    }
    requireValue(
      finite(s.foodInputG, 0, 1e12) && finite(s.foodOutputG, 0, s.foodInputG) && Math.abs(foodBalanceError(s, s.food, s.fish)) < 1e-7,
      'Food ledger mismatch',
    );
    requireValue(Array.isArray(s.events) && s.events.length <= LOG_LIMIT && Array.isArray(s.observations) && s.observations.length <= LOG_LIMIT, 'Invalid bounded logs');
    for (const e of s.events) {
      requireValue(
        e.schema === 1 && integer(e.tick, 0, s.tick) && ['command', 'decision', 'ingest', 'contact'].includes(e.type)
          && typeof e.detail === 'string' && e.detail.length < 2000,
        'Invalid event',
      );
    }
    for (const e of s.observations) {
      requireValue(
        e.schema === 1 && integer(e.tick, 0, s.tick) && integer(e.fishId, 1) && e.status === 'sampled'
          && Array.isArray(e.detected) && finite(e.gutG, 0, 1) && finite(e.pathCm, 0, 1e12) && typeof e.goal === 'string',
        'Invalid observation',
      );
      validatePosition(e.position);
    }
  }

  /** Build a World from a validated detached copy of a schema-2 snapshot. */
  static restore(input: unknown) {
    const s = structuredClone(input) as Snapshot;
    LivingWorld.validate(s);
    const world = new LivingWorld({ ...s.definition, count: 1 });
    const entities = EntityStorage.restore<Fish, Food, Obstacle>(s.identity, { fish: s.fish, food: s.food, obstacle: s.obstacles });
    world.#s = {
      definition: s.definition, tick: s.tick, rng: s.rng, sequence: s.sequence, entities,
      foodInputG: s.foodInputG, foodOutputG: s.foodOutputG,
      events: s.events, observations: s.observations,
      discardedEvents: s.discardedEvents, discardedObservations: s.discardedObservations,
    };
    return world;
  }
}

function validateFish(s: Snapshot, f: Fish) {
  validatePosition(f.position, FISH_RADIUS_CM);
  requireValue(
    ['forager', 'cruiser'].includes(f.species) && f.habitatKind === s.definition.habitat.kind
      && Math.abs(length(f.heading) - 1) < 1e-7 && Math.abs(length(f.desired) - 1) < 1e-7,
    'Invalid fish profile/heading',
  );
  requireValue(
    finite(f.gutG, 0, 1) && f.capacityG === GUT_CAPACITY_G && f.structuralG === STRUCTURAL_G && f.reserveG === RESERVE_G
      && finite(f.pathCm, 0, 1e12) && integer(f.collisions) && typeof f.goal === 'string'
      && (f.target === null || integer(f.target, 1)) && (f.firstFoodTick === null || integer(f.firstFoodTick, 0, s.tick)),
    'Invalid fish stores/state',
  );
  for (const v of [f.swimVelocity, f.worldVelocity, f.waterDrift]) {
    // Exactly the keys x, y, z (R1 review finding: V1 only counted three values).
    requireValue(v && Object.keys(v).length === 3 && AXES.every(a => finite(v[a], -300, 300)), 'Invalid motion');
  }
  const seen = f.perceived;
  requireValue(
    seen && integer(seen.tick, 0, s.tick) && integer(seen.candidates) && Array.isArray(seen.detected) && Array.isArray(seen.rejected)
      && seen.detected.length <= ENTITY_LIMIT && seen.rejected.length <= ENTITY_LIMIT,
    'Invalid perception',
  );
  for (const e of seen.detected) {
    requireValue(integer(e.id, 1) && ['fish', 'food'].includes(e.kind) && e.channel === 'vision' && finite(e.distanceCm, 0, 2000), 'Invalid stimulus');
    validatePosition(e.position);
  }
  for (const e of seen.rejected) {
    requireValue(integer(e.id, 1) && ['range', 'outside FOV', 'occluded', 'dark'].includes(e.reason), 'Invalid rejection diagnostic');
  }
  requireValue(
    !s.obstacles.some(o => distance(f.position, o.position) < o.radiusCm + FISH_RADIUS_CM - 1e-7)
      && !s.fish.some(other => other.id !== f.id && distance(f.position, other.position) < FISH_CONTACT_CM - 1e-7),
    'Snapshot contains penetrating bodies',
  );
}
