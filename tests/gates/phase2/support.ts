/**
 * Shared helpers for the gate 2 WASM suites (BUILD.md Phase 2): repo files, a pool of worker
 * threads that each load the canonical WASM simulator, telemetry and replay consistency checks
 * written from SIM_API.md and telemetry.schema.json, the "clean lap" rule, and QA's own seeded
 * generator of valid designs over the whole formula-a-v1 space.
 */
import { readdirSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import type {
  Design,
  Replay,
  Ruleset,
  SimEngine,
  Telemetry,
  TimeTrialRequest,
  Track,
  TrackGeometry,
} from '@paddock/shared';
import { Rng, assertSchema, readJson, repoRoot, type JsonObject } from '../phase1/support.js';

export { Rng, assertSchema, readJson, repoRoot };

export const RULESET_PATH = 'rules/formula-a-v1.json';
export const REFERENCE_DESIGN_PATH = 'schemas/examples/design.reference.json';
export const ruleset = readJson<Ruleset>(RULESET_PATH);
export const referenceDesign = readJson<Design>(REFERENCE_DESIGN_PATH);
export const PENALTY_S = ruleset.components.environment.track_limits_penalty_s;

/** Every public track in tracks/, sorted by file name. */
export function publicTracks(): Track[] {
  return readdirSync(join(repoRoot, 'tracks'))
    .filter((f) => f.endsWith('.json'))
    .sort()
    .map((f) => readJson<Track>(`tracks/${f}`));
}

export function timeTrial(
  design: Design,
  track: Track,
  laps: number,
  seed = 1,
  recordReplay = false,
): TimeTrialRequest {
  return { design, ruleset, track, laps, seed, record_replay: recordReplay };
}

// ---------------------------------------------------------------------------------------------
// Worker pool
// ---------------------------------------------------------------------------------------------

interface Pending {
  resolve: (value: { value: unknown; ms: number }) => void;
  reject: (err: Error) => void;
}

/** Worker threads running `sim-worker.mjs`, each with its own WASM instance. */
export class SimPool {
  private workers: Worker[] = [];
  private idle: Worker[] = [];
  private queue: { msg: { id: number; method: string; arg: unknown }; p: Pending }[] = [];
  private pending = new Map<number, Pending>();
  private nextId = 0;

  constructor(size = defaultPoolSize()) {
    for (let i = 0; i < size; i++) {
      // A clean execArgv: the worker loads the built @paddock/shared like any Node consumer,
      // not the TypeScript source condition vitest runs with.
      const w = new Worker(new URL('./sim-worker.mjs', import.meta.url), { execArgv: [] });
      w.on(
        'message',
        (m: {
          id: number;
          value?: unknown;
          error?: { code: string; message: string };
          ms: number;
        }) => {
          const p = this.pending.get(m.id);
          this.pending.delete(m.id);
          this.release(w);
          if (!p) return;
          if (m.error) p.reject(new Error(`${m.error.code}: ${m.error.message}`));
          else p.resolve({ value: m.value, ms: m.ms });
        },
      );
      w.on('error', (err) => {
        for (const p of this.pending.values()) p.reject(err);
        this.pending.clear();
      });
      this.workers.push(w);
      this.idle.push(w);
    }
  }

  get size(): number {
    return this.workers.length;
  }

  private release(w: Worker): void {
    const next = this.queue.shift();
    if (next) {
      this.pending.set(next.msg.id, next.p);
      w.postMessage(next.msg);
    } else {
      this.idle.push(w);
    }
  }

  call<T>(method: keyof SimEngine, arg: unknown): Promise<{ value: T; ms: number }> {
    return new Promise((resolve, reject) => {
      const msg = { id: this.nextId++, method, arg };
      const p: Pending = { resolve: resolve as Pending['resolve'], reject };
      const w = this.idle.pop();
      if (w) {
        this.pending.set(msg.id, p);
        w.postMessage(msg);
      } else {
        this.queue.push({ msg, p });
      }
    });
  }

  async close(): Promise<void> {
    await Promise.all(this.workers.map((w) => w.terminate()));
  }
}

/** Half the machine's cores, between 2 and 8: vitest runs other files alongside. */
export function defaultPoolSize(): number {
  return Math.max(2, Math.min(8, Math.floor(availableParallelism() / 2)));
}

// ---------------------------------------------------------------------------------------------
// Clean laps and consistency checks
// ---------------------------------------------------------------------------------------------

/** Incident types that make a lap unclean (lockup and wheelspin do not). */
export const UNCLEAN = new Set(['off_track', 'track_limits', 'spin', 'contact']);

/** Why lap `lap` of `t` is not clean (empty when it is). */
export function uncleanReasons(t: Telemetry, lap: number): string[] {
  const out: string[] = [];
  const row = t.laps[lap - 1];
  if (!row) return [`lap ${lap} not completed`];
  if (row.penalty_s) out.push(`lap ${lap} penalty ${row.penalty_s} s`);
  for (const i of t.incidents) {
    if (i.lap === lap && UNCLEAN.has(i.type)) {
      out.push(`lap ${lap} ${i.type} at ${i.s_m} m (${i.detail ?? ''})`);
    }
  }
  return out;
}

export function countIncidents(t: Telemetry, type: string): number {
  return t.incidents.filter((i) => i.type === type).length;
}

/** Incidents for a timing gate the car went around (an off_track incident naming the gate). */
export function missedGates(t: Telemetry): number {
  return t.incidents.filter((i) => i.type === 'off_track' && /gate/.test(i.detail ?? '')).length;
}

const near = (a: number, b: number, tol: number) => Math.abs(a - b) <= tol;

/**
 * Internal consistency of one time-trial telemetry document against SIM_API.md and
 * telemetry.schema.json. Returns the problems found (empty when consistent).
 */
export function telemetryProblems(
  t: Telemetry,
  geom: TrackGeometry,
  req: { laps: number; seed: number },
): string[] {
  const p: string[] = [];
  try {
    assertSchema('telemetry', t);
  } catch (err) {
    p.push(String(err));
  }
  if (t.laps_requested !== req.laps) p.push(`laps_requested ${t.laps_requested}`);
  if (t.seed !== req.seed) p.push(`seed ${t.seed}`);
  if (t.track_id !== geom.track_id) p.push(`track_id ${t.track_id}`);
  if (t.ruleset !== ruleset.id) p.push(`ruleset ${t.ruleset}`);
  const n = t.laps.length;
  if (n !== t.laps_completed) p.push(`laps[] has ${n}, laps_completed ${t.laps_completed}`);
  t.laps.forEach((l, i) => {
    if (l.lap !== i + 1) p.push(`lap numbering ${l.lap} at index ${i}`);
    const sectors = l.sectors_s.reduce((a, b) => a + b, 0);
    if (!near(sectors, l.time_s, 0.0021)) p.push(`lap ${l.lap}: sectors ${sectors} vs ${l.time_s}`);
  });
  if ((t.status === 'finished') !== (t.laps_completed === t.laps_requested)) {
    p.push(`status ${t.status} with ${t.laps_completed}/${t.laps_requested} laps`);
  }
  // total = time on track to the last completed crossing + penalties (rounding 0.5 ms each).
  const penalty = t.penalty_s ?? 0;
  const lapSum = t.laps.reduce((a, l) => a + l.time_s, 0);
  if (!near(t.total_time_s, lapSum + penalty, 0.0005 * (n + 2))) {
    p.push(`total ${t.total_time_s} vs laps ${lapSum} + penalty ${penalty}`);
  }
  const lapPenalties = t.laps.reduce((a, l) => a + (l.penalty_s ?? 0), 0);
  const tl = countIncidents(t, 'track_limits');
  if (t.penalty_s !== undefined && !(t.penalty_s > 0))
    p.push(`penalty_s present but ${t.penalty_s}`);
  if (!near(penalty, tl * PENALTY_S, 1e-9))
    p.push(`penalty ${penalty} vs ${tl} track_limits incidents`);
  if (
    t.status === 'finished' ? !near(lapPenalties, penalty, 1e-9) : lapPenalties > penalty + 1e-9
  ) {
    p.push(`lap penalties ${lapPenalties} vs run ${penalty}`);
  }
  // Best lap: the fastest lap within track limits.
  const flaggedForSure = new Set(
    t.incidents.filter((i) => i.type === 'track_limits').map((i) => i.lap),
  );
  t.laps.forEach((l) => {
    if (l.penalty_s) flaggedForSure.add(l.lap);
  });
  const eligible = t.laps.filter((l) => !flaggedForSure.has(l.lap));
  if (t.best_lap_s !== undefined) {
    if (!eligible.some((l) => l.time_s === t.best_lap_s)) {
      p.push(`best_lap_s ${t.best_lap_s} is not an unflagged lap's time`);
    }
    if (tl === 0 && t.best_lap_s !== Math.min(...t.laps.map((l) => l.time_s))) {
      p.push(`best_lap_s ${t.best_lap_s} is not the minimum with no track-limits incident`);
    }
  } else if (tl === 0 && n > 0) {
    p.push('best_lap_s missing with laps completed and no track-limits incident');
  }
  // Trace and corners come from the best lap.
  const samples = geom.centerline.length;
  if (t.best_lap_s !== undefined) {
    if (!t.trace) {
      p.push('trace missing');
    } else {
      const lap = t.laps[t.trace.lap - 1];
      if (!lap || lap.time_s !== t.best_lap_s)
        p.push(`trace lap ${t.trace.lap} is not the best lap`);
      if (!near(t.trace.ds_m, geom.ds_m, 1e-6)) p.push(`trace ds ${t.trace.ds_m} vs ${geom.ds_m}`);
      for (const key of [
        'speed_kph',
        'throttle_pct',
        'brake_pct',
        'gear',
        'lateral_g',
        'longitudinal_g',
      ] as const) {
        if (t.trace[key].length !== samples)
          p.push(`trace.${key} has ${t.trace[key].length}, track ${samples}`);
      }
    }
  } else if (t.trace) {
    p.push('trace present without a best lap');
  }
  const cornerIds = new Set(geom.corners.map((c) => c.id));
  let prev = 0;
  let cornerTime = 0;
  for (const c of t.corners) {
    if (!cornerIds.has(c.corner_id)) p.push(`corner ${c.corner_id} not in the geometry`);
    if (c.corner_id <= prev) p.push(`corner ids not ascending at ${c.corner_id}`);
    prev = c.corner_id;
    if (!(c.time_s > 0)) p.push(`corner ${c.corner_id} time ${c.time_s}`);
    if (c.min_speed_kph > Math.min(c.entry_speed_kph, c.exit_speed_kph) + 0.011) {
      p.push(`corner ${c.corner_id} min speed above entry or exit`);
    }
    cornerTime += c.time_s;
  }
  if (t.best_lap_s !== undefined && cornerTime > t.best_lap_s + 0.01) {
    p.push(`corner times ${cornerTime} exceed the best lap`);
  }
  if (t.best_lap_s === undefined && t.corners.length) p.push('corners without a best lap');
  // Incidents: sorted, in a lap that was in progress, on the track.
  for (let i = 0; i < t.incidents.length; i++) {
    const inc = t.incidents[i]!;
    if (i > 0 && inc.t_s < t.incidents[i - 1]!.t_s) p.push('incidents not sorted by time');
    if (inc.lap < 1 || inc.lap > t.laps_completed + 1) p.push(`incident lap ${inc.lap}`);
    if (inc.s_m < 0 || inc.s_m > geom.length_m + 0.01) p.push(`incident s_m ${inc.s_m}`);
  }
  // Speeds and wear.
  const lapTop = Math.max(0, ...t.laps.map((l) => l.top_speed_kph));
  if (t.top_speed_kph + 0.011 < lapTop)
    p.push(`top speed ${t.top_speed_kph} below a lap's ${lapTop}`);
  if (t.status === 'finished' && !near(t.top_speed_kph, lapTop, 0.011)) {
    p.push(`top speed ${t.top_speed_kph} vs laps' ${lapTop}`);
  }
  for (const w of ['fl', 'fr', 'rl', 'rr'] as const) {
    let last = 0;
    for (const l of t.laps) {
      if (l.tire_wear_end[w] + 1e-12 < last) p.push(`wear ${w} decreased at lap ${l.lap}`);
      last = l.tire_wear_end[w];
    }
    if (t.tire_wear[w] + 1e-12 < last) p.push(`final wear ${w} below the last lap's`);
  }
  if (!(t.theoretical_lap_s && t.theoretical_lap_s > 0)) p.push('theoretical_lap_s missing');
  return p;
}

/** Consistency of a recorded replay with its telemetry (SIM_API.md "Replay playback"). */
export function replayProblems(r: Replay, t: Telemetry, geom: TrackGeometry): string[] {
  const p: string[] = [];
  try {
    assertSchema('replay', r);
  } catch (err) {
    p.push(String(err));
  }
  if (r.hash !== t.replay_hash) p.push('replay hash differs from telemetry');
  if (r.kind !== 'time_trial') p.push(`kind ${r.kind}`);
  if (r.laps !== t.laps_requested || r.seed !== t.seed) p.push('laps or seed differ');
  if (JSON.stringify(r.track) !== JSON.stringify(geom))
    p.push('replay track differs from track_geometry');
  const frames = r.frames[0] ?? [];
  if (frames.length !== r.frame_count * 12)
    p.push(`frames ${frames.length} vs ${r.frame_count} x 12`);
  const ev = (type: string) => r.events.filter((e) => e.type === type);
  const laps = ev('lap');
  if (laps.length !== t.laps_completed)
    p.push(`${laps.length} lap events, ${t.laps_completed} laps`);
  laps.forEach((e, i) => {
    const row = t.laps[i];
    if (!row || e.lap !== i + 1 || !near(e.time_s ?? -1, row.time_s, 0.0006)) {
      p.push(`lap event ${i + 1} (${e.time_s}) vs telemetry ${row?.time_s}`);
    }
  });
  const pens = ev('penalty');
  const penSum = pens.reduce((a, e) => a + (e.time_s ?? 0), 0);
  if (!near(penSum, t.penalty_s ?? 0, 1e-9)) p.push(`penalty events ${penSum} vs ${t.penalty_s}`);
  if ((ev('finish').length === 1) !== (t.status === 'finished')) p.push('finish event vs status');
  if ((ev('retire').length === 1) !== (t.status === 'dnf')) p.push('retire event vs status');
  const fin = ev('finish')[0];
  if (fin && !near(fin.time_s ?? -1, t.total_time_s, 0.0006))
    p.push(`finish ${fin.time_s} vs total ${t.total_time_s}`);
  for (let i = 1; i < r.events.length; i++) {
    if (r.events[i]!.t_s < r.events[i - 1]!.t_s) p.push('events not in time order');
  }
  // Progress lap * length + s never decreases.
  const lengthCm = Math.round(geom.length_m * 100);
  let last = -Infinity;
  for (let f = 0; f < r.frame_count; f++) {
    const lap = frames[f * 12 + 8]!;
    const s = frames[f * 12 + 9]!;
    const progress = lap * lengthCm + s;
    if (progress < last - 1) {
      p.push(`progress decreased at frame ${f}`);
      break;
    }
    last = Math.max(last, progress);
  }
  const lastLap = frames[(r.frame_count - 1) * 12 + 8];
  if (t.status === 'finished' && lastLap !== t.laps_completed) p.push(`last frame lap ${lastLap}`);
  return p;
}

// ---------------------------------------------------------------------------------------------
// Designs
// ---------------------------------------------------------------------------------------------

type Limits = Record<string, [number, number]>;
const limits = ruleset.limits as unknown as Limits;
const lim = (name: string): [number, number] => {
  const pair = limits[name];
  if (!pair) throw new Error(`no limit ${name}`);
  return pair;
};

export const DRIVETRAINS = ['FWD', 'RWD', 'AWD'] as const;
export const COMPOUNDS = ['soft', 'medium', 'hard'] as const;
export const WIDTHS = ['narrow', 'standard', 'wide'] as const;

export interface GeneratedDesign {
  index: number;
  kind: 'corner' | 'random';
  label: string;
  design: Design;
}

/** Strictly descending gear ratios inside the limits, in one of several styles. */
function gears(rng: Rng, count: number, style: 'spread' | 'short' | 'tall' | 'wide'): number[] {
  const [lo, hi] = lim('gear_ratio');
  for (;;) {
    let ratios: number[];
    if (style === 'short') {
      // Packed at the top of the range: every gear very short.
      ratios = Array.from({ length: count }, (_, i) => hi - i * rng.range(0.01, 0.2));
    } else if (style === 'tall') {
      ratios = Array.from({ length: count }, (_, i) => lo + (count - 1 - i) * rng.range(0.01, 0.2));
    } else {
      ratios = Array.from({ length: count }, () => rng.range(lo, hi)).sort((a, b) => b - a);
      if (style === 'wide') {
        ratios[0] = hi;
        if (count > 1) ratios[count - 1] = lo;
      }
    }
    ratios = ratios.map((r) => Math.round(r * 1000) / 1000);
    const ok = ratios.every((r, i) => r >= lo && r <= hi && (i === 0 || r < ratios[i - 1]!));
    if (ok) return ratios;
  }
}

function randomDesign(rng: Rng, engine: number, drivetrain: string, gearCount: number): Design {
  const e = (name: string) => {
    const [lo, hi] = lim(name);
    return Math.round(rng.edgy(lo, hi, 0.3) * 1000) / 1000;
  };
  const style = rng.pick(['spread', 'spread', 'short', 'tall', 'wide'] as const);
  return {
    ruleset: ruleset.id,
    chassis: {
      wheelbase_m: e('wheelbase_m'),
      track_width_m: e('track_width_m'),
      weight_dist_front_pct: e('weight_dist_front_pct'),
      roll_stiffness_front_pct: e('roll_stiffness_front_pct'),
    },
    powertrain: {
      engine_tier: engine,
      drivetrain,
      gear_ratios: gears(rng, gearCount, style),
      final_drive: e('final_drive'),
    },
    aero: { front_wing_pct: e('front_wing_pct'), rear_wing_pct: e('rear_wing_pct') },
    tires: { compound: rng.pick(COMPOUNDS), width: rng.pick(WIDTHS) },
    brakes: { size_tier: rng.int(...lim('brake_tier')), bias_front_pct: e('brake_bias_front_pct') },
  } as unknown as Design;
}

/** Hand-picked corners of the legal space, each a change to the reference car. */
function cornerDesigns(): { label: string; design: Design }[] {
  const base = (): JsonObject => structuredClone(referenceDesign) as unknown as JsonObject;
  const with_ = (label: string, edit: (d: Record<string, Record<string, unknown>>) => void) => {
    const d = base() as unknown as Record<string, Record<string, unknown>>;
    delete d.cosmetic;
    edit(d);
    return { label, design: d as unknown as Design };
  };
  const [wbLo, wbHi] = lim('wheelbase_m');
  const [twLo, twHi] = lim('track_width_m');
  const [wdLo, wdHi] = lim('weight_dist_front_pct');
  const [rsLo, rsHi] = lim('roll_stiffness_front_pct');
  const [grLo, grHi] = lim('gear_ratio');
  const [fdLo, fdHi] = lim('final_drive');
  const [bbLo, bbHi] = lim('brake_bias_front_pct');
  const chassis = (wb: number, tw: number, wd: number, rs: number) => ({
    wheelbase_m: wb,
    track_width_m: tw,
    weight_dist_front_pct: wd,
    roll_stiffness_front_pct: rs,
  });
  // Under the frozen formula-a-v1 prices a tier 5 engine with RWD is 70 of the 100 points, so
  // soft and wide tires together (33) no longer fit beside it. The most power on the smallest
  // car with no downforce is the stress; it is kept with each of the two grippiest tire choices
  // that fit, so the soft compound and the wide width are both still covered.
  const out = [
    with_('all chassis minimum, tier 5 RWD, soft standard, no wings', (d) => {
      d.chassis = chassis(wbLo, twLo, wdLo, rsLo);
      d.powertrain!.engine_tier = 5;
      d.tires = { compound: 'soft', width: 'standard' };
      d.aero = { front_wing_pct: 0, rear_wing_pct: 0 };
      d.brakes = { size_tier: 2, bias_front_pct: bbHi };
    }),
    with_('all chassis minimum, tier 5 RWD, medium wide, no wings', (d) => {
      d.chassis = chassis(wbLo, twLo, wdLo, rsLo);
      d.powertrain!.engine_tier = 5;
      d.tires = { compound: 'medium', width: 'wide' };
      d.aero = { front_wing_pct: 0, rear_wing_pct: 0 };
      d.brakes = { size_tier: 2, bias_front_pct: bbHi };
    }),
    with_('all chassis maximum, tier 1 FWD, full wings', (d) => {
      d.chassis = chassis(wbHi, twHi, wdHi, rsHi);
      d.powertrain = {
        engine_tier: 1,
        drivetrain: 'FWD',
        gear_ratios: [3.2, 2.1, 1.5, 1.15],
        final_drive: 3.9,
      };
      d.aero = { front_wing_pct: 100, rear_wing_pct: 100 };
      d.brakes = { size_tier: 1, bias_front_pct: bbLo };
    }),
    // Soft tires (17) took it to 111 points; the chassis, engine and aero split are the stress.
    with_('tail-heavy short car, tier 5 RWD, hard, oversteer roll split', (d) => {
      d.chassis = chassis(wbLo, twLo, wdLo, rsHi);
      d.powertrain!.engine_tier = 5;
      d.tires = { compound: 'hard', width: 'standard' };
      d.aero = { front_wing_pct: 100, rear_wing_pct: 0 };
    }),
    with_('nose-heavy long car, tier 5 FWD, understeer roll split', (d) => {
      d.chassis = chassis(wbHi, twHi, wdHi, rsLo);
      d.powertrain = {
        engine_tier: 5,
        drivetrain: 'FWD',
        gear_ratios: [3.1, 2.2, 1.65, 1.3, 1.05, 0.88],
        final_drive: 3.7,
      };
      d.aero = { front_wing_pct: 0, rear_wing_pct: 100 };
    }),
    with_('tail-heavy tier 5 FWD (little front load)', (d) => {
      d.chassis = chassis(2.7, 1.75, wdLo, 50);
      d.powertrain = {
        engine_tier: 5,
        drivetrain: 'FWD',
        gear_ratios: [3.1, 2.2, 1.65, 1.3, 1.05, 0.88],
        final_drive: 3.7,
      };
    }),
    // Soft wide tires and tier 3 brakes took it to 111.5 points. Standard width and tier 2
    // brakes keep every bias at the rear and land on the cap exactly, which must be legal.
    with_('tier 5 AWD soft, rear-biased everything, exactly at the budget cap', (d) => {
      d.chassis = chassis(wbLo, twHi, wdLo, rsLo);
      d.powertrain = {
        engine_tier: 5,
        drivetrain: 'AWD',
        gear_ratios: [3.1, 2.2, 1.65, 1.3, 1.05, 0.88],
        final_drive: 3.7,
      };
      d.tires = { compound: 'soft', width: 'standard' };
      d.aero = { front_wing_pct: 0, rear_wing_pct: 0 };
      d.brakes = { size_tier: 2, bias_front_pct: bbLo };
    }),
    // Tier 5 RWD on the reference car is 104.4 points; hard tires bring it under the cap and
    // leave the gearing, the thing under test, as it was.
    with_('one tall gear, minimum final drive, tier 5, hard tires', (d) => {
      d.powertrain = { engine_tier: 5, drivetrain: 'RWD', gear_ratios: [grLo], final_drive: fdLo };
      d.tires = { compound: 'hard', width: 'standard' };
    }),
    with_('one short gear, maximum final drive, tier 1', (d) => {
      d.powertrain = { engine_tier: 1, drivetrain: 'RWD', gear_ratios: [grHi], final_drive: fdHi };
    }),
    with_('six gears packed short, maximum final drive', (d) => {
      d.powertrain = {
        engine_tier: 3,
        drivetrain: 'RWD',
        gear_ratios: [5, 4.99, 4.98, 4.97, 4.96, 4.95],
        final_drive: fdHi,
      };
    }),
    with_('six gears packed tall, minimum final drive, tier 5, hard tires', (d) => {
      d.powertrain = {
        engine_tier: 5,
        drivetrain: 'RWD',
        gear_ratios: [0.55, 0.54, 0.53, 0.52, 0.51, 0.5],
        final_drive: fdLo,
      };
      d.tires = { compound: 'hard', width: 'standard' };
    }),
    with_('six gears full range 5 to 0.5', (d) => {
      d.powertrain = {
        engine_tier: 4,
        drivetrain: 'AWD',
        gear_ratios: [grHi, 3.2, 2.0, 1.2, 0.8, grLo],
        final_drive: 4.5,
      };
    }),
    with_('front brake bias maximum, tier 3 brakes', (d) => {
      d.brakes = { size_tier: 3, bias_front_pct: bbHi };
    }),
    with_('front brake bias minimum, tier 3 brakes', (d) => {
      d.brakes = { size_tier: 3, bias_front_pct: bbLo };
    }),
    with_('front brake bias minimum, tier 1 brakes', (d) => {
      d.brakes = { size_tier: 1, bias_front_pct: bbLo };
    }),
    with_('front wing only, hard narrow', (d) => {
      d.aero = { front_wing_pct: 100, rear_wing_pct: 0 };
      d.tires = { compound: 'hard', width: 'narrow' };
    }),
    with_('rear wing only, soft wide', (d) => {
      d.aero = { front_wing_pct: 0, rear_wing_pct: 100 };
      d.tires = { compound: 'soft', width: 'wide' };
    }),
    with_('two gears, tier 2 FWD', (d) => {
      d.powertrain = {
        engine_tier: 2,
        drivetrain: 'FWD',
        gear_ratios: [2.4, 1.1],
        final_drive: 4.2,
      };
    }),
  ];
  return out;
}

/**
 * `count` valid designs: the hand-picked corners first, then random designs with engine tier,
 * drivetrain and gear count stratified by index (every combination appears), continuous
 * parameters at a bound 30% of the time, and gearing in several styles. A random draw that
 * fails validation (over budget, under minimum mass) is redrawn with the same stratified
 * choices, so every combination stays covered.
 */
export function generateDesigns(sim: SimEngine, count: number, seed: number): GeneratedDesign[] {
  const out: GeneratedDesign[] = [];
  for (const c of cornerDesigns()) {
    const v = sim.validateDesign(c.design, ruleset);
    if (!v.valid)
      throw new Error(`corner design "${c.label}" is invalid: ${JSON.stringify(v.errors)}`);
    out.push({ index: out.length, kind: 'corner', label: c.label, design: c.design });
  }
  const rng = new Rng(seed);
  const [eLo, eHi] = lim('engine_tier');
  const [gLo, gHi] = lim('gear_count');
  const engines = eHi - eLo + 1;
  const gearsN = gHi - gLo + 1;
  let k = 0;
  while (out.length < count) {
    const engine = eLo + (k % engines);
    const drivetrain = DRIVETRAINS[Math.floor(k / engines) % 3]!;
    const gearCount = gLo + (Math.floor(k / (engines * 3)) % gearsN);
    k++;
    let design: Design | undefined;
    for (let attempt = 0; attempt < 200; attempt++) {
      const candidate = randomDesign(rng, engine, drivetrain, gearCount);
      if (sim.validateDesign(candidate, ruleset).valid) {
        design = candidate;
        break;
      }
    }
    if (!design)
      throw new Error(`no valid design for tier ${engine} ${drivetrain} ${gearCount} gears`);
    const label = `T${engine} ${drivetrain} ${gearCount}g`;
    out.push({ index: out.length, kind: 'random', label, design });
  }
  return out;
}

/** A one-line summary of a design's parameters for reports. */
export function describeDesign(d: Design): string {
  const c = d.chassis;
  const p = d.powertrain;
  return (
    `wb ${c.wheelbase_m} tw ${c.track_width_m} wd ${c.weight_dist_front_pct} roll ${c.roll_stiffness_front_pct} | ` +
    `T${p.engine_tier} ${p.drivetrain} gears [${p.gear_ratios.join(', ')}] fd ${p.final_drive} | ` +
    `wings ${d.aero.front_wing_pct}/${d.aero.rear_wing_pct} | ${d.tires.compound} ${d.tires.width} | ` +
    `brakes T${d.brakes.size_tier} bias ${d.brakes.bias_front_pct}`
  );
}

// ---------------------------------------------------------------------------------------------
// Statistics
// ---------------------------------------------------------------------------------------------

export function quantile(values: number[], q: number): number {
  if (!values.length) return NaN;
  const s = [...values].sort((a, b) => a - b);
  const pos = (s.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return s[lo]! + (s[hi]! - s[lo]!) * (pos - lo);
}

export function mean(values: number[]): number {
  return values.length ? values.reduce((a, b) => a + b, 0) / values.length : NaN;
}

/** Percent by which `x` is above `ref`. */
export function pctOff(x: number, ref: number): number {
  return (100 * (x - ref)) / ref;
}

export function fmt(x: number, digits = 2): string {
  return Number.isFinite(x) ? x.toFixed(digits) : String(x);
}
