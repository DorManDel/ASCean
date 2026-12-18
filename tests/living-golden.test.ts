// Golden determinism guard for the Living Ocean runtime.
//
// Why: the committed seed-42 fixture covers one fish and one pellet. These
// scenarios also cover many fish, every habitat, reflection mode, obstacles,
// currents, parameter changes, passive drift, moves and removals. Each run's
// final snapshot and metrics are hashed. The expected hashes were recorded on
// feature/living-ocean-v1 at 355ed6011edfb009fd28fbeba16bc3d784bcdbbe, so any
// change that alters a single bit of simulated state (or the snapshot field
// order) fails here. A deliberate model change must update model version and
// these hashes together, with a written reason.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { Trial, definition, projectToV1, type Action } from '../packages/core/src/living/index';

type Scenario = {
  name: string;
  seed: number;
  count: number;
  habitat: string;
  motion: 'steering' | 'reflection';
  ticks: number;
  species?: 'forager' | 'cruiser';
  turbidity?: number;
  // Commands keyed by the tick at which they are issued.
  script: Record<number, Action[]>;
};

const SCENARIOS: Scenario[] = [
  {
    name: 'ten foragers, three pellets and an obstacle',
    seed: 7, count: 10, habitat: 'shallow marine', motion: 'steering', ticks: 900,
    script: {
      0: [
        { type: 'addFood', position: { x: 340, y: 250, z: 150 }, quantityG: 0.4 },
        { type: 'addFood', position: { x: 600, y: 120, z: 90 }, quantityG: 0.2 },
        { type: 'addObstacle', position: { x: 450, y: 250, z: 150 }, radiusCm: 30 },
      ],
      300: [{ type: 'addFood', position: { x: 800, y: 400, z: 200 }, quantityG: 0.5 }],
    },
  },
  {
    name: 'reflection baseline with two fish',
    seed: 1, count: 2, habitat: 'shallow marine', motion: 'reflection', ticks: 600,
    script: { 0: [{ type: 'addFood', position: { x: 340, y: 300, z: 150 }, quantityG: 0.3 }] },
  },
  {
    name: 'deep marine with a current switched on and off',
    seed: 99, count: 3, habitat: 'deep marine', motion: 'steering', ticks: 700,
    script: {
      0: [{ type: 'addFood', position: { x: 500, y: 200, z: 100 }, quantityG: 0.6 }],
      120: [{ type: 'current', velocity: { x: -12, y: 3, z: 1.5 } }],
      400: [{ type: 'current', velocity: { x: 0, y: 0, z: 0 } }],
    },
  },
  {
    name: 'freshwater with parameter change, passive drift, move and remove',
    seed: 2024, count: 4, habitat: 'freshwater', motion: 'steering', ticks: 800,
    script: {
      0: [
        { type: 'addFood', position: { x: 300, y: 260, z: 140 }, quantityG: 0.25 },
        { type: 'addFish', position: { x: 700, y: 300, z: 200 }, species: 'cruiser' },
      ],
      150: [{ type: 'parameters', value: { speed: 30, acceleration: 40, turnRate: 1.5, visionRange: 250, fovDegrees: 200, passive: false } }],
      250: [{ type: 'current', velocity: { x: 5, y: 0, z: 0 } }],
      260: [{ type: 'parameters', value: { speed: 30, acceleration: 40, turnRate: 1.5, visionRange: 250, fovDegrees: 200, passive: true } }],
      330: [{ type: 'parameters', value: { speed: 45, acceleration: 60, turnRate: 2, visionRange: 320, fovDegrees: 140, passive: false } }],
      400: [{ type: 'move', id: 6, position: { x: 500, y: 250, z: 150 } }],
      500: [{ type: 'remove', id: 1 }],
    },
  },
  {
    name: 'brackish cruisers in low light',
    seed: 31337, count: 5, habitat: 'brackish', motion: 'steering', ticks: 600,
    species: 'cruiser', turbidity: 1.5,
    script: { 0: [{ type: 'addFood', position: { x: 200, y: 100, z: 60 }, quantityG: 1 }] },
  },
];

function run(scenario: Scenario): Trial {
  const fixture = definition(scenario.seed, scenario.count, scenario.habitat);
  fixture.motion = scenario.motion;
  if (scenario.species) fixture.species = scenario.species;
  if (scenario.turbidity !== undefined) fixture.habitat.turbidity = scenario.turbidity;
  const trial = new Trial(fixture);
  for (let tick = 0; tick <= scenario.ticks; tick++) {
    for (const action of scenario.script[tick] ?? []) trial.command(action);
    if (tick < scenario.ticks) trial.step();
  }
  return trial;
}

// R2 (snapshot schema 2): the hashes below are the unchanged R1 hashes. They are
// computed over the V1 view of the schema-2 snapshot (projectToV1), which rebuilds
// the exact V1 JSON field by field. Passing proves the schema-2 runtime simulates
// bit-identically to R1. Do not re-record these to make a test pass.
function fingerprint(trial: Trial): string {
  const text = JSON.stringify({ final: projectToV1(trial.world.snapshot()), metrics: trial.world.metrics() });
  return createHash('sha256').update(text).digest('hex');
}

const EXPECTED: Record<string, string> = {
  'ten foragers, three pellets and an obstacle': '17cc9a6fb7863d237a7d71515ad70826b201f0f5710d9ab28242db46a45669ef',
  'reflection baseline with two fish': 'b73358c8cd4b2cfd7dc868454be143b21ff184081998ef333c59233ee5385b29',
  'deep marine with a current switched on and off': '78b801dac29822482bddd737d785338d62d44f5e704993a9044ae8d9c2d15384',
  'freshwater with parameter change, passive drift, move and remove': '6a5f57b0313e78336796f1eaf2ec7ee5644217455dc08f13e15fe9dac5f28715',
  'brackish cruisers in low light': 'e2aab14d7f54a7ad30b15a63ad7a7356973402a337a4dc28e20257bc78116c95',
};

for (const scenario of SCENARIOS) {
  test(`golden state: ${scenario.name}`, () => {
    const trial = run(scenario);
    assert.equal(fingerprint(trial), EXPECTED[scenario.name]);
    // Replaying the recorded commands must rebuild the identical final state.
    assert.equal(fingerprint(Trial.replay(trial.result())), EXPECTED[scenario.name]);
  });
}

test('golden scenarios exercise ingestion, contact and conservation', () => {
  for (const scenario of SCENARIOS) {
    const metrics = run(scenario).world.metrics();
    assert.ok(Math.abs(metrics.foodBalanceErrorG) < 1e-9, `${scenario.name}: food ledger`);
  }
  // Scenario 0 has ten fish and an obstacle: recorded baseline is 3 fish fed and 228 contact stops.
  const busy = run(SCENARIOS[0]!).world.metrics();
  assert.ok(busy.reached > 0, 'at least one fish ingests food');
  assert.ok(busy.collisions > 0, 'swept contact stops occur');
  const contacts = run(SCENARIOS[0]!).world.snapshot().events.filter(e => e.type === 'contact');
  assert.ok(contacts.length > 0, 'contact events are logged');
});

// Prints current fingerprints so a deliberate model change can update EXPECTED.
if (process.env.PRINT_GOLDEN) {
  for (const s of SCENARIOS) console.log(JSON.stringify(s.name), fingerprint(run(s)), JSON.stringify(run(s).world.metrics()));
}
