// Trial: records user commands against a LivingWorld so a run can be exported and
// replayed exactly. Wall-clock pacing lives here, outside deterministic state.
import type { Action, ExperimentDefinition, ExperimentResult, Snapshot, SnapshotV1, UserCommand } from './contracts';
import { LivingWorld, requireValue } from './world';
import { planV1TrialReplay, projectToV1 } from './snapshot-migration';
import { DT, definition } from './models';

/** Commands beyond this are rejected rather than silently losing replay inputs. */
const COMMAND_LIMIT = 4096;
/** A single replay may cover at most this many ticks; longer runs need checkpoint segments. */
const REPLAY_TICK_LIMIT = 100_000;
/** At most this many ticks run per advance() call; any extra wall time is dropped and counted. */
const MAX_TICKS_PER_ADVANCE = 8;
const TRIAL_FILE_LIMIT = 10_000_000;

export class Trial {
  #world: LivingWorld;
  #initial: Snapshot;
  #commands: UserCommand[] = [];
  /** Set when this trial was reopened from an older trial schema. */
  #migratedFrom: 1 | undefined;
  paused = true;
  pauseOnIngest = false;
  /** Unspent wall time in seconds, always below one advance budget. */
  #accumulatorS = 0;
  droppedWallSeconds = 0;

  constructor(d: ExperimentDefinition = definition()) {
    this.#world = new LivingWorld(d);
    this.#initial = this.#world.snapshot();
  }

  get world() { return this.#world; }

  /** Record and apply a command at the current tick. Rejected commands are not recorded. */
  command(action: Action) {
    requireValue(this.#commands.length < COMMAND_LIMIT, 'Command recorder full; export and start a new trial');
    const command: UserCommand = {
      schema: 1,
      runId: this.#initial.definition.runId,
      tick: this.world.tick,
      sequence: this.#initial.sequence + this.#commands.length,
      action: structuredClone(action),
    };
    this.#world.command(command);
    this.#commands.push(command);
  }

  pause() { this.paused = true; this.#accumulatorS = 0; }
  resume() { this.paused = false; this.#accumulatorS = 0; }

  /** Advance one tick; optionally pause right after any food reaches a gut. */
  step() {
    const gutBefore = this.#world.gutMassG;
    this.#world.step();
    if (this.pauseOnIngest && this.#world.gutMassG > gutBefore) this.pause();
  }

  /**
   * Run as many fixed ticks as `seconds` of wall time allows (capped).
   * Render rate never changes the simulated result, only how fast it is reached.
   * Returns the number of ticks run.
   */
  advance(seconds: number) {
    requireValue(Number.isFinite(seconds) && seconds >= 0, 'Invalid wall interval');
    if (this.paused) return 0;
    const budget = MAX_TICKS_PER_ADVANCE * DT;
    const total = this.#accumulatorS + seconds;
    this.droppedWallSeconds += Math.max(0, total - budget);
    this.#accumulatorS = Math.min(total, budget);
    let ticks = 0;
    while (this.#accumulatorS + 1e-12 >= DT && ticks < MAX_TICKS_PER_ADVANCE && !this.paused) {
      this.#accumulatorS = Math.max(0, this.#accumulatorS - DT);
      this.step();
      ticks++;
    }
    return ticks;
  }

  /** Versioned, self-contained record (schema 2): initial state, ordered commands, final state, metrics. */
  result(): ExperimentResult {
    return {
      schema: 2,
      initial: structuredClone(this.#initial),
      commands: structuredClone(this.#commands),
      final: this.#world.snapshot(),
      metrics: this.world.metrics(),
      note: 'Illustrative model; logs are bounded samples. Metrics describe modeled outcomes, not biological validation. Timings are not replay state.',
      ...(this.#migratedFrom ? { migratedFrom: this.#migratedFrom } : {}),
    };
  }

  /**
   * Rebuild a trial from its initial snapshot and recorded commands, then require the
   * complete final snapshot and metrics to match exactly (JSON string equality).
   * Returns the replayed trial, paused at the final tick. Throws on any mismatch.
   *
   * Schema-1 trial files are migrated explicitly (planV1TrialReplay). Their final state
   * is compared in the V1 view (projectToV1), because V1 never recorded slots. The
   * replayed trial's result() is then a canonical, self-contained schema-2 record.
   */
  static replay(input: unknown) {
    const schema = (input as { schema?: unknown })?.schema;
    requireValue(schema === 1 || schema === 2, 'Unsupported trial');
    let r: Pick<ExperimentResult, 'initial' | 'commands' | 'metrics'> & { final?: Snapshot; migratedFrom?: 1 };
    let v1Final: SnapshotV1 | undefined;
    if (schema === 1) {
      const plan = planV1TrialReplay(input);
      r = { initial: plan.initial, commands: plan.commands, metrics: plan.metrics, migratedFrom: 1 };
      v1Final = plan.v1Final;
    } else {
      r = structuredClone(input) as ExperimentResult;
      LivingWorld.validate(r.final!);
    }
    requireValue(Array.isArray(r.commands) && r.commands.length <= COMMAND_LIMIT, 'Unsupported trial');
    LivingWorld.validate(r.initial);
    const finalTick = v1Final ? v1Final.tick : r.final!.tick;
    requireValue(finalTick >= r.initial.tick && finalTick - r.initial.tick <= REPLAY_TICK_LIMIT, `Replay limit ${REPLAY_TICK_LIMIT} ticks`);
    const t = new Trial(r.initial.definition);
    t.#world = LivingWorld.restore(r.initial);
    t.#initial = r.initial;
    t.#migratedFrom = r.migratedFrom;
    let cursor = 0;
    while (true) {
      // Apply every command stamped for this tick, in recorded order, before stepping.
      while (cursor < r.commands.length && r.commands[cursor]!.tick === t.world.tick) {
        const c = r.commands[cursor++]!;
        t.world.command(c);
        t.#commands.push(c);
      }
      if (t.world.tick === finalTick) break;
      requireValue(cursor === r.commands.length || r.commands[cursor]!.tick > t.world.tick, 'Commands not tick ordered');
      t.step();
    }
    requireValue(cursor === r.commands.length, 'Commands exceed final tick');
    const replayed = t.world.snapshot();
    if (v1Final) requireValue(JSON.stringify(projectToV1(replayed)) === JSON.stringify(v1Final), 'Replay mismatch: state, model or log changed');
    else requireValue(JSON.stringify(replayed) === JSON.stringify(r.final!), 'Replay mismatch: state, model or log changed');
    requireValue(JSON.stringify(t.world.metrics()) === JSON.stringify(r.metrics), 'Replay mismatch: reported outcomes changed');
    return t;
  }
}

/**
 * Public conversion of any readable trial (schema 1 or 2) to a canonical schema-2
 * record: replay it, then export from the replayed trial. The result is
 * self-contained and replays natively with exact state and metrics.
 */
export function convertTrialToV2(input: unknown): ExperimentResult {
  return Trial.replay(input).result();
}

const quote = (value: unknown) => `"${String(value).replaceAll('"', '""')}"`;

/** CSV rows carry the exact versioned trial as a quoted payload, plus human-readable samples. */
export function exportCsv(result: ExperimentResult) {
  const header = 'record,tick,fishId,detail';
  const trialRow = 'trial,,,"' + JSON.stringify(result).replaceAll('"', '""') + '"';
  const eventRows = result.final.events.map(e => ['event', e.tick, e.entityId ?? '', e.detail].map(quote).join(','));
  const observationRows = result.final.observations.map(o => ['observation', o.tick, o.fishId, JSON.stringify(o)].map(quote).join(','));
  return [header, trialRow, ...eventRows, ...observationRows].join('\r\n');
}

/** Parse a JSON trial or the trial payload row of an exported CSV. */
export function parseTrial(text: string): unknown {
  requireValue(text.length <= TRIAL_FILE_LIMIT, 'Trial file limit 10 MB');
  if (text.trimStart().startsWith('{')) return JSON.parse(text);
  const match = text.match(/^record,tick,fishId,detail\r?\ntrial,,,"((?:[^"\r\n]|"")*)"(?:\r?\n|$)/);
  requireValue(match, 'Unsupported CSV trial envelope');
  return JSON.parse(match[1]!.replaceAll('""', '"'));
}

export type MeterRow = {
  seed: number; mode: 'steering' | 'reflection'; ticks: number; metrics: ExperimentResult['metrics'];
  cpuMs: number; cpuStatus: 'measured'; snapshotBytes: number;
  memoryStatus: 'measured serialized UTF-8 bytes; heap/GPU unavailable';
};

/** Same seeded offset-food fixture, reflection vs steering. CPU time is measured, not replay state. */
export function meter(seeds = [1, 7, 42], ticks = 600): MeterRow[] {
  return seeds.flatMap(seed => (['reflection', 'steering'] as const).map(mode => {
    const d = definition(seed);
    d.motion = mode;
    const t = new Trial(d);
    t.command({ type: 'addFood', position: { x: 340, y: 300, z: 150 }, quantityG: 0.3 });
    const start = performance.now();
    for (let i = 0; i < ticks; i++) t.step();
    const cpuMs = performance.now() - start;
    return {
      seed, mode, ticks, metrics: t.world.metrics(), cpuMs, cpuStatus: 'measured' as const,
      snapshotBytes: new TextEncoder().encode(JSON.stringify(t.world.snapshot())).length,
      memoryStatus: 'measured serialized UTF-8 bytes; heap/GPU unavailable' as const,
    };
  }));
}
