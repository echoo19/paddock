/**
 * Seeded evolutionary search over the design space.
 *
 * Unlimited mode: a (mu + lambda) genetic algorithm. The starting population
 * is drawn by the random sampler; each generation breeds offspring by
 * tournament selection, uniform crossover by parameter group, and mutation
 * with a step size drawn log-uniformly per child, then repairs them to the
 * budget and minimum mass. Converged when the best score has not improved by
 * more than CONVERGENCE.minGain (relative) for CONVERGENCE.stallGenerations
 * generations; then a coordinate search polishes the winner until no single
 * step of any parameter improves it at the smallest step.
 *
 * Limited mode: the same operators under an agent's budget of exactly N test
 * runs (one run = one design on one public track). A (1 + 1) search: the best
 * of a few random designs, screened on one track, becomes the incumbent; each
 * child is raced track by track and dropped as soon as it is behind the
 * incumbent on the tracks run so far. Stops at exactly N runs.
 *
 * Every decision depends only on the seed and on simulator results, never on
 * timing or worker order, so a seed gives the same search on any machine.
 */
import type { Design, Ruleset } from '@paddock/shared';
import { round3, type Evaluator } from './harness.js';
import { canonicalJson, TT, type TrackRef } from './protocol.js';
import { Rng } from './rng.js';
import { scoredTime, type RunResult } from './run.js';
import { randomDesign } from './sampler.js';
import {
  CONTINUOUS_PARAMS,
  continuousParam,
  crossover,
  geometricGears,
  satisfies,
  type Fixed,
  mutate,
  repair,
  setOverall,
} from './operators.js';
import { COMPOUNDS, DRIVETRAINS, isLegal, performanceOnly, range, TIRE_WIDTHS, tidy } from './space.js';

export const GA = {
  initial: 48,
  mu: 12,
  lambda: 24,
  tournament: 3,
  crossoverRate: 0.6,
  sigmaMin: 0.01,
  sigmaMax: 0.35,
} as const;

export const CONVERGENCE = {
  minGain: 1e-4,
  stallGenerations: 10,
  minGenerations: 15,
  maxGenerations: 160,
  /** Coordinate-search steps, as fractions of each range, largest first. */
  polishSteps: [0.08, 0.04, 0.02, 0.01, 0.005] as readonly number[],
} as const;

export interface Scored {
  design: Design;
  total_s: number;
}

export interface UnlimitedResult {
  best: Design;
  total_s: number;
  perTrack: { track_id: string; scored_s: number; run: RunResult }[];
  generations: number;
  designsEvaluated: number;
  polishPasses: number;
  /** Best total after each generation, then after each polish pass. */
  trace: number[];
}

export interface OptimizeOptions {
  evaluator: Evaluator;
  ruleset: Ruleset;
  tracks: readonly TrackRef[];
  seed: number;
  laps?: number;
  runSeed?: number;
  /** Choices held fixed (a constrained search). */
  fixed?: Fixed;
  /** Progress callback, for the command line. */
  log?: (msg: string) => void;
}

function keyOf(d: Design): string {
  return canonicalJson(performanceOnly(d));
}

/** Scores designs on the objective tracks (sum of scored times). */
async function scoreAll(
  ev: Evaluator,
  designs: readonly Design[],
  tracks: readonly TrackRef[],
  laps: number,
  runSeed: number,
): Promise<number[]> {
  const s = await ev.score(designs, tracks, laps, runSeed);
  return s.map((x) => x.total_s);
}

function logUniform(rng: Rng, lo: number, hi: number): number {
  return Math.exp(rng.uniform(Math.log(lo), Math.log(hi)));
}

function tournament(pop: readonly Scored[], rng: Rng, k: number): Scored {
  let best: Scored | undefined;
  for (let i = 0; i < k; i++) {
    const c = rng.pick(pop);
    if (!best || c.total_s < best.total_s) best = c;
  }
  return best as Scored;
}

/** One child: select, cross, mutate, repair. Null if repair fails. */
function breed(pop: readonly Scored[], rng: Rng, rs: Ruleset, fixed: Fixed): Design | null {
  const a = tournament(pop, rng, GA.tournament);
  let child = a.design;
  if (rng.next() < GA.crossoverRate) {
    const b = tournament(pop, rng, GA.tournament);
    child = crossover(a.design, b.design, rng, rs);
  }
  const sigma = logUniform(rng, GA.sigmaMin, GA.sigmaMax);
  return repair(mutate(child, rng, sigma, rs), rng, rs, fixed);
}

function sortScored(xs: Scored[]): Scored[] {
  // Stable sort: ties keep their earlier position, which is seed-determined.
  return xs
    .map((x, i) => ({ x, i }))
    .sort((p, q) => p.x.total_s - q.x.total_s || p.i - q.i)
    .map((p) => p.x);
}

/** The unlimited search, run to convergence. */
export async function optimizeUnlimited(opts: OptimizeOptions): Promise<UnlimitedResult> {
  const { evaluator: ev, ruleset: rs, tracks } = opts;
  const laps = opts.laps ?? TT.laps;
  const runSeed = opts.runSeed ?? TT.seed;
  const log = opts.log ?? (() => {});
  const rng = new Rng(opts.seed);
  const fixed = opts.fixed ?? {};
  const seen = new Set<string>();
  let evaluated = 0;

  const evalNew = async (designs: Design[]): Promise<Scored[]> => {
    const totals = await scoreAll(ev, designs, tracks, laps, runSeed);
    evaluated += designs.length;
    return designs.map((design, i) => ({ design, total_s: totals[i] as number }));
  };

  const init: Design[] = [];
  for (let guard = 0; init.length < GA.initial && guard < GA.initial * 100; guard++) {
    const d = repair(randomDesign(rng, rs), rng, rs, fixed);
    if (!d) continue;
    const k = keyOf(d);
    if (seen.has(k)) continue;
    seen.add(k);
    init.push(d);
  }
  let pop = sortScored(await evalNew(init)).slice(0, GA.mu);
  const trace: number[] = [];
  let best = (pop[0] as Scored).total_s;
  let stall = 0;
  let gen = 0;
  for (gen = 1; gen <= CONVERGENCE.maxGenerations; gen++) {
    const kids: Design[] = [];
    let guard = 0;
    while (kids.length < GA.lambda && guard++ < GA.lambda * 50) {
      const child = breed(pop, rng, rs, fixed);
      if (!child) continue;
      const k = keyOf(child);
      if (seen.has(k)) continue;
      seen.add(k);
      kids.push(child);
    }
    pop = sortScored([...pop, ...(await evalNew(kids))]).slice(0, GA.mu);
    const now = (pop[0] as Scored).total_s;
    trace.push(now);
    if (now < best * (1 - CONVERGENCE.minGain)) stall = 0;
    else stall++;
    best = Math.min(best, now);
    if (gen % 10 === 0) log(`gen ${gen}: best ${now.toFixed(3)} s, stall ${stall}`);
    if (gen >= CONVERGENCE.minGenerations && stall >= CONVERGENCE.stallGenerations) break;
  }
  const generations = Math.min(gen, CONVERGENCE.maxGenerations);

  // Polish: steepest-descent coordinate search over every parameter.
  let cur = pop[0] as Scored;
  let passes = 0;
  for (const step of CONVERGENCE.polishSteps) {
    for (;;) {
      const moves = neighbours(cur.design, step, rs).filter((d) => {
        if (!satisfies(d, fixed)) return false;
        const k = keyOf(d);
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
      });
      if (moves.length === 0) break;
      const scored = sortScored(await evalNew(moves));
      passes++;
      const top = scored[0] as Scored;
      trace.push(Math.min(cur.total_s, top.total_s));
      if (top.total_s < cur.total_s) cur = top;
      else break;
    }
  }
  log(`converged after ${generations} generations and ${passes} polish passes: ${cur.total_s.toFixed(3)} s`);
  const final = (await ev.score([cur.design], tracks, laps, runSeed))[0];
  if (!final) throw new Error('no final score');
  return {
    best: cur.design,
    total_s: final.total_s,
    perTrack: final.tracks,
    generations,
    designsEvaluated: evaluated,
    polishPasses: passes,
    trace,
  };
}

/**
 * Every single-parameter step from `d` at `step` (fraction of range): each
 * continuous parameter up and down, each discrete parameter to each other
 * value, and the gearing scaled, its ends moved, and its gear count changed.
 * Only legal designs are returned, in a fixed order.
 */
export function neighbours(d: Design, step: number, rs: Ruleset): Design[] {
  const out: Design[] = [];
  const push = (x: Design): void => {
    const t = tidy(x, rs);
    if (isLegal(t, rs)) out.push(t);
  };
  for (const p of CONTINUOUS_PARAMS) {
    for (const dir of [-1, 1]) {
      const x = structuredClone(d);
      const c = continuousParam(x, p);
      if (!c) continue;
      const [lo, hi] = range(rs, c.key);
      c.set(c.value + dir * step * (hi - lo));
      push(x);
    }
  }
  const [elo, ehi] = range(rs, 'engine_tier');
  for (let t = elo; t <= ehi; t++) {
    if (t === d.powertrain.engine_tier) continue;
    const x = structuredClone(d);
    x.powertrain.engine_tier = t;
    push(x);
  }
  const [blo, bhi] = range(rs, 'brake_tier');
  for (let t = blo; t <= bhi; t++) {
    if (t === d.brakes.size_tier) continue;
    const x = structuredClone(d);
    x.brakes.size_tier = t;
    push(x);
  }
  for (const v of DRIVETRAINS) {
    if (v === d.powertrain.drivetrain) continue;
    const x = structuredClone(d);
    x.powertrain.drivetrain = v;
    push(x);
  }
  for (const v of COMPOUNDS) {
    if (v === d.tires.compound) continue;
    const x = structuredClone(d);
    x.tires.compound = v;
    push(x);
  }
  for (const v of TIRE_WIDTHS) {
    if (v === d.tires.width) continue;
    const x = structuredClone(d);
    x.tires.width = v;
    push(x);
  }
  // Gearing, on overall ratios. A step of 1 is the whole log range of an overall ratio.
  const overall = d.powertrain.gear_ratios.map((r) => r * d.powertrain.final_drive);
  const n = overall.length;
  const first = overall[0] ?? 1;
  const last = overall[n - 1] ?? 1;
  const f = Math.exp(step * Math.log(30));
  const gear = (o: number[]): void => {
    const x = structuredClone(d);
    setOverall(x, o, rs);
    push(x);
  };
  for (const s of [1 / f, f]) gear(overall.map((g) => g * s));
  if (n > 1) {
    for (const s of [1 / f, f]) {
      if (first * s > last) gear(geometricGears(n, first * s, last));
      if (first > last * s) gear(geometricGears(n, first, last * s));
    }
  }
  const [cmin, cmax] = range(rs, 'gear_count');
  if (n > cmin) gear(n - 1 === 1 ? [last] : geometricGears(n - 1, first, last));
  if (n < cmax) gear(geometricGears(n + 1, n === 1 ? last * 2 : first, last));
  return out;
}

/** One test run in the limited search's history. */
export interface LimitedRun {
  design: Design;
  track: TrackRef;
  result: RunResult;
}

export interface LimitedResult {
  best: Design;
  /** The incumbent's scored total on the public tracks. */
  total_s: number;
  runs: LimitedRun[];
}

/** The limited search: exactly `budget` single-track test runs on `tracks`. */
export async function optimizeLimited(
  opts: OptimizeOptions & { budget: number; screen?: number },
): Promise<LimitedResult> {
  const { evaluator: ev, ruleset: rs, tracks, budget } = opts;
  const laps = opts.laps ?? TT.laps;
  const runSeed = opts.runSeed ?? TT.seed;
  const screen = opts.screen ?? 4;
  const rng = new Rng(opts.seed);
  const runs: LimitedRun[] = [];
  const seen = new Set<string>();

  const test = async (design: Design, track: TrackRef): Promise<number | null> => {
    if (runs.length >= budget) return null;
    const [result] = await ev.run([{ design, track, laps, seed: runSeed }]);
    if (!result) throw new Error('no result');
    runs.push({ design, track, result });
    return scoredTime(result, laps, TT.dnf_seconds_per_lap);
  };

  // Screen a few random designs on the first track.
  const first = tracks[0];
  if (!first) throw new Error('no tracks');
  let incumbent: { design: Design; per: number[] } | null = null;
  let bestScreen = Infinity;
  for (let i = 0; i < screen && runs.length < budget; i++) {
    const d = randomDesign(rng, rs);
    seen.add(keyOf(d));
    const t = await test(d, first);
    if (t !== null && t < bestScreen) {
      bestScreen = t;
      incumbent = { design: d, per: [t] };
    }
  }
  if (!incumbent) throw new Error('budget too small to screen any design');
  // Complete the incumbent's evaluation.
  for (let j = 1; j < tracks.length; j++) {
    const t = await test(incumbent.design, tracks[j] as TrackRef);
    if (t === null) break;
    incumbent.per.push(t);
  }
  // (1 + 1) with racing.
  while (runs.length < budget && incumbent.per.length === tracks.length) {
    let child: Design | null = null;
    for (let guard = 0; guard < 100 && !child; guard++) {
      const sigma = logUniform(rng, GA.sigmaMin, GA.sigmaMax);
      const c = repair(mutate(incumbent.design, rng, sigma, rs), rng, rs);
      if (c && !seen.has(keyOf(c))) child = c;
    }
    if (!child) break;
    seen.add(keyOf(child));
    const per: number[] = [];
    let behind = false;
    for (let j = 0; j < tracks.length; j++) {
      const t = await test(child, tracks[j] as TrackRef);
      if (t === null) break;
      per.push(t);
      const sum = per.reduce((a, b) => a + b, 0);
      const ref = incumbent.per.slice(0, per.length).reduce((a, b) => a + b, 0);
      if (sum >= ref) {
        behind = true;
        break;
      }
    }
    if (!behind && per.length === tracks.length) incumbent = { design: child, per };
  }
  return {
    best: incumbent.design,
    total_s: round3(incumbent.per.reduce((a, b) => a + b, 0)),
    runs,
  };
}
