// R2 baseline-vs-candidate benchmark for the Living Ocean runtime.
//
// Uses only the public Trial / LivingWorld API, so the same file runs on the
// R1 base and on the R2 branch. It measures, it does not claim: report the
// environment and compare medians from the same machine and session only.
//
//   npx tsx benchmarks/living-r2.ts [label]
//
// Workloads (all deterministic, seeded):
//   step-N        ms per tick for N fish with food and an obstacle
//   churn         ms per add+remove command pair (exercises identity/storage)
//   snapshot      ms per snapshot() of a 100-fish world
//   restore       ms per LivingWorld.restore() of that snapshot
import { cpus, platform, release } from 'node:os';
import { Trial, LivingWorld, definition } from '../packages/core/src/living';

const REPEATS = 7;

function percentile(sorted: number[], p: number) {
  return sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))]!;
}

function summarize(samples: number[]) {
  const sorted = [...samples].sort((a, b) => a - b);
  return { medianMs: percentile(sorted, 0.5), p95Ms: percentile(sorted, 0.95), samples: sorted.length };
}

function busyTrial(count: number) {
  const trial = new Trial(definition(7, count));
  trial.command({ type: 'addFood', position: { x: 340, y: 250, z: 150 }, quantityG: 5 });
  trial.command({ type: 'addFood', position: { x: 800, y: 400, z: 200 }, quantityG: 5 });
  trial.command({ type: 'addObstacle', position: { x: 600, y: 120, z: 90 }, radiusCm: 30 });
  return trial;
}

/** Per-tick wall time for `ticks` ticks, after a warm-up, repeated. */
function stepWorkload(count: number, ticks: number) {
  const perTick: number[] = [];
  for (let r = 0; r < REPEATS; r++) {
    const trial = busyTrial(count);
    for (let i = 0; i < 30; i++) trial.step();
    const start = performance.now();
    for (let i = 0; i < ticks; i++) trial.step();
    perTick.push((performance.now() - start) / ticks);
  }
  return summarize(perTick);
}

/** Add then remove a food pellet: one command pair per sample. */
function churnWorkload(pairs: number) {
  const perPair: number[] = [];
  for (let r = 0; r < REPEATS; r++) {
    const trial = busyTrial(50);
    const start = performance.now();
    for (let i = 0; i < pairs; i++) {
      trial.command({ type: 'addFood', position: { x: 900, y: 50 + (i % 400), z: 280 }, quantityG: 0.01 });
      const food = trial.world.snapshot().food;
      trial.command({ type: 'remove', id: food[food.length - 1]!.id });
    }
    perPair.push((performance.now() - start) / pairs);
  }
  return summarize(perPair);
}

function snapshotWorkloads(iterations: number) {
  const trial = busyTrial(100);
  for (let i = 0; i < 60; i++) trial.step();
  const snap: number[] = [];
  const restore: number[] = [];
  for (let r = 0; r < REPEATS; r++) {
    let start = performance.now();
    let s = trial.world.snapshot();
    for (let i = 1; i < iterations; i++) s = trial.world.snapshot();
    snap.push((performance.now() - start) / iterations);
    start = performance.now();
    for (let i = 0; i < iterations; i++) LivingWorld.restore(s);
    restore.push((performance.now() - start) / iterations);
  }
  return { snapshot: summarize(snap), restore: summarize(restore), bytes: JSON.stringify(trial.world.snapshot()).length };
}

const label = process.argv[2] ?? 'unlabeled';
const result = {
  label,
  environment: { node: process.version, os: `${platform()} ${release()}`, cpu: cpus()[0]?.model, cores: cpus().length },
  repeats: REPEATS,
  step10: stepWorkload(10, 600),
  step50: stepWorkload(50, 300),
  step100: stepWorkload(100, 150),
  churn: churnWorkload(100),
  ...snapshotWorkloads(50),
};
console.log(JSON.stringify(result, null, 2));
