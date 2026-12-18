// Pure, replaceable model functions for the Living Ocean slice.
// Nothing here owns state: World passes inputs in and stores the outputs.
// Units: centimetres, seconds, grams. Axes: X right, Y up, Z into the screen.
import type { Vec3, Habitat, Parameters, ExperimentDefinition, Fish, Food, Obstacle, Perception } from './contracts';

/** Experimental tank size in cm. A bounded lab fixture, not the full ocean target. */
export const BOUNDS = Object.freeze({ x: 1000, y: 500, z: 300 });
/** Fixed simulation step in seconds (30 ticks per modeled second). */
export const DT = 1 / 30;

// ---------------------------------------------------------------------------
// Vector helpers. Operation order matters for bit-exact replay; keep it stable.
// ---------------------------------------------------------------------------

export const ZERO = (): Vec3 => ({ x: 0, y: 0, z: 0 });
export const add = (a: Vec3, b: Vec3): Vec3 => ({ x: a.x + b.x, y: a.y + b.y, z: a.z + b.z });
export const sub = (a: Vec3, b: Vec3): Vec3 => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });
export const scale = (a: Vec3, n: number): Vec3 => ({ x: a.x * n, y: a.y * n, z: a.z * n });
export const dot = (a: Vec3, b: Vec3) => a.x * b.x + a.y * b.y + a.z * b.z;
export const length = (a: Vec3) => Math.hypot(a.x, a.y, a.z);
/** Unit vector; a zero vector falls back to +X so heading is always defined. */
export const unit = (a: Vec3): Vec3 => (length(a) > 1e-12 ? scale(a, 1 / length(a)) : { x: 1, y: 0, z: 0 });
export const distance = (a: Vec3, b: Vec3) => length(sub(a, b));
export const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, n));

/**
 * Rotate unit vector `from` toward unit vector `to` by at most `maxAngle` radians.
 * When the two are opposite, an arbitrary perpendicular (up, else Z) breaks the tie.
 */
export function turn(from: Vec3, to: Vec3, maxAngle: number): Vec3 {
  const angle = Math.acos(clamp(dot(from, to), -1, 1));
  if (angle <= maxAngle) return { ...to };
  let tangent = sub(to, scale(from, dot(from, to)));
  if (length(tangent) < 1e-9) {
    tangent = Math.abs(from.y) < 0.9
      ? sub({ x: 0, y: 1, z: 0 }, scale(from, from.y))
      : sub({ x: 0, y: 0, z: 1 }, scale(from, from.z));
  }
  return unit(add(scale(from, Math.cos(maxAngle)), scale(unit(tangent), Math.sin(maxAngle))));
}

/** Shortest distance from point `c` to the segment `a`–`b`. Used for occlusion and swept contact. */
export function segmentDistance(a: Vec3, b: Vec3, c: Vec3) {
  const ab = sub(b, a);
  const t = clamp(dot(sub(c, a), ab) / (dot(ab, ab) || 1), 0, 1);
  return distance(add(a, scale(ab, t)), c);
}

// ---------------------------------------------------------------------------
// Fixtures. All values are illustrative, not calibrated habitat data.
// ---------------------------------------------------------------------------

/** Named habitat presets. Deep marine places the surface 300 m above the tank. */
export function habitat(name = 'shallow marine'): Habitat {
  const kind = name === 'freshwater' ? 'freshwater' : name === 'brackish' ? 'brackish' : 'marine';
  const deep = name === 'deep marine';
  return {
    name,
    kind,
    temperatureC: deep ? 8 : 24,
    salinityPsu: kind === 'marine' ? 35 : kind === 'brackish' ? 15 : 0,
    oxygenMgL: 7,
    turbidity: 0,
    surfaceY: BOUNDS.y + (deep ? 30000 : 0),
    densityKgM3: kind === 'freshwater' ? 1000 : 1025,
    surfaceLight: 1,
    attenuationPerM: deep ? 0.005 : 0.05,
    current: ZERO(),
  };
}

export const DEFAULT_PARAMETERS: Parameters = { speed: 45, acceleration: 60, turnRate: 2, visionRange: 320, fovDegrees: 140, passive: false };

/** Default experiment: one synthetic forager with steering motion. */
export function definition(seed = 42, count = 1, name = 'shallow marine'): ExperimentDefinition {
  return {
    schema: 1,
    model: 'living-1',
    runId: `trial-${seed}`,
    seed,
    count,
    species: 'forager',
    habitat: habitat(name),
    parameters: { ...DEFAULT_PARAMETERS },
    motion: 'steering',
  };
}

// ---------------------------------------------------------------------------
// Water field
// ---------------------------------------------------------------------------

/**
 * Sample the (uniform) water field at a point.
 * Depth comes from vertical position Y, never from Z camera depth:
 * depthM = (surfaceY - y) / 100, pressurePa = 101325 + density * g * depthM.
 */
export function sampleWater(h: Habitat, p: Vec3) {
  const depthM = Math.max(0, h.surfaceY - p.y) / 100;
  return {
    depthM,
    pressurePa: 101325 + h.densityKgM3 * 9.80665 * depthM,
    temperatureC: h.temperatureC,
    salinityPsu: h.salinityPsu,
    oxygenMgL: h.oxygenMgL,
    turbidity: h.turbidity,
    light: h.surfaceLight * Math.exp(-h.attenuationPerM * depthM),
    current: { ...h.current },
    status: 'illustrative' as const,
  };
}

// ---------------------------------------------------------------------------
// Vision: the only implemented sense
// ---------------------------------------------------------------------------

type Rejection = Perception['rejected'][number]['reason'];

/**
 * Limited local vision for one fish.
 * Every food item and other fish within `visionRange` is a candidate. A candidate is
 * only detected if there is enough light, it is within the turbidity-reduced range,
 * inside the field of view, and not hidden behind an obstacle.
 * Candidate distance alone never grants perception. No camera inputs.
 */
export function vision(
  f: Fish, fish: readonly Fish[], food: readonly Food[], obstacles: readonly Obstacle[],
  h: Habitat, p: Parameters, tick: number,
): Perception {
  const out: Perception = { tick, candidates: 0, detected: [], rejected: [] };
  const light = sampleWater(h, f.position).light;
  const effectiveRange = p.visionRange / (1 + h.turbidity);
  const halfFovCos = Math.cos(p.fovDegrees * Math.PI / 360);
  // Food is listed before fish; this order is part of the replayed state.
  const items = [
    ...food.map(e => ({ id: e.id, position: e.position, kind: 'food' as const })),
    ...fish.filter(e => e.id !== f.id).map(e => ({ id: e.id, position: e.position, kind: 'fish' as const })),
  ];
  for (const item of items) {
    const d = distance(f.position, item.position);
    if (d > p.visionRange) continue;
    out.candidates++;
    let reason: Rejection | undefined;
    if (light < 0.01) reason = 'dark';
    else if (d > effectiveRange) reason = 'range';
    else if (d > 1e-9 && dot(f.heading, unit(sub(item.position, f.position))) < halfFovCos) reason = 'outside FOV';
    else if (obstacles.some(o => segmentDistance(f.position, item.position, o.position) <= o.radiusCm)) reason = 'occluded';
    if (reason) out.rejected.push({ id: item.id, reason });
    else out.detected.push({ id: item.id, kind: item.kind, position: { ...item.position }, distanceCm: d, channel: 'vision' });
  }
  out.detected.sort((a, b) => a.distanceCm - b.distanceCm || a.id - b.id);
  return out;
}

// ---------------------------------------------------------------------------
// Policy: deterministic rule baseline
// ---------------------------------------------------------------------------

export type Intent = { goal: string; target: number | null; desired: Vec3; speedScale: number };

/**
 * Choose what to do from limited observations plus the fish's own state.
 * Rejected candidates are diagnostics only and never reach this function.
 * Priority: avoid a close visible neighbor, approach the nearest visible food while
 * the gut has room, stop when full, otherwise search with a slow turn.
 * Hunger here is only `1 - gut / capacity`; there is no digestion yet.
 */
export function policy(f: Pick<Fish, 'position' | 'heading' | 'gutG' | 'capacityG'>, detected: Perception['detected']): Intent {
  const hunger = 1 - f.gutG / f.capacityG;
  const neighbor = detected.find(e => e.kind === 'fish' && e.distanceCm < 35);
  if (neighbor) {
    return { goal: 'avoid visible neighbor', target: null, desired: unit(sub(f.position, neighbor.position)), speedScale: 0.5 };
  }
  const food = detected.find(e => e.kind === 'food');
  if (hunger > 0.01 && food) {
    return { goal: 'approach visible food', target: food.id, desired: unit(sub(food.position, f.position)), speedScale: Math.min(1, food.distanceCm / 30) };
  }
  if (hunger <= 0.01) return { goal: 'satiated', target: null, desired: f.heading, speedScale: 0 };
  const left: Vec3 = { x: -f.heading.y, y: f.heading.x, z: f.heading.z };
  return { goal: 'search (no visible food)', target: null, desired: turn(f.heading, left, 0.012), speedScale: 0.35 };
}
