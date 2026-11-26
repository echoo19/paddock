/**
 * Seeded evolutionary search over the design space.
 *
 * Unlimited mode: a (mu + lambda) genetic algorithm, restarted from several
 * independent random populations (drawn by the random sampler) whose final
 * populations are then merged and evolved together. Each generation breeds offspring by
 * tournament selection, uniform crossover by parameter group, and mutation
 * with a step size drawn log-uniformly per child, then repairs them to the
 * budget and minimum mass. A population has converged when its best score has
 * gone CONVERGENCE.stallGenerations generations without improving by more than
 * CONVERGENCE.minGain (relative) on the best score at its last significant
 * improvement (so a run of tiny gains cannot reset the counter forever), or stops
 * at CONVERGENCE.maxGenerations; which of the two happened is reported. Then a
 * coordinate search polishes the winner until no single step of any parameter,
 * any single effective gear, or a constant-spend wing reallocation improves it
 * at the smallest step.
 *
 * Limited mode: the same operators under an agent's budget of exactly N test
 * runs (one run = one design on one public track), using only complete public
 * results to decide: a few random designs are screened on the mixed track, the
 * best two are completed on every public track, and the rest of the budget goes
 * to (1 + 1) mutations of the best complete design, each run on every public
 * track (no child is dropped on a partial result, which would favour cars that
 * are quick on the first track run). Stops at exactly N runs.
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
import {
  COMPOUNDS,
  DRIVETRAINS,
  isLegal,
  performanceOnly,
  range,
  TIRE_WIDTHS,
  tidy,
} from './space.js';

export const GA = {
  restarts: 3,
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

export interface SearchConfig {
  restarts: number;
  initial: number;
  mu: number;
  lambda: number;
  tournament: number;
  crossoverRate: number;
  sigmaMin: number;
  sigmaMax: number;
  minGain: number;
  stallGenerations: number;
  minGenerations: number;
  maxGenerations: number;
  polishSteps: readonly number[];
}

export const DEFAULT_CONFIG: SearchConfig = { ...GA, ...CONVERGENCE };

export interface Scored {
  design: Design;
  total_s: number;
}

/** How one population's evolution ended. */
export interface Phase {
  label: string;
  generations: number;
  /** 'stalled' when the convergence rule fired, 'cap' at the generation limit. */
  stop: 'stalled' | 'cap';
  best_s: number;
}

export interface UnlimitedResult {
  best: Design;
  /** Every evolve phase (each restart, then the merged population), in order. */
  phases: Phase[];
  total_s: number;
  perTrack: { track_id: string; scored_s: number; run: RunResult }[];
  generations: number;
  designsEvaluated: number;
  polishPasses: number;
  /** Best total reached by each independent restart before merging. */
  restartBests: number[];
  /** Best total so far after each generation, then after each polish pass. */
  trace: number[];
}

export interface OptimizeOptions {
  evaluator: Evaluator;
  ruleset: Ruleset;
  tracks: readonly TrackRef[];
  seed: number;
  laps?: number;
  runSeed?: number;
  /** Overrides of GA and CONVERGENCE, for small test runs. Defaults are the published search. */
  config?: Partial<SearchConfig>;
  /** Choices held fixed (a constrained search). */
  fixed?: Fixed;
  /**
   * Known good designs (for example other objectives' winners) added to the
   * merged population, so a multi-track search is never worse than one of
   * them on its own objective.
   */
  inject?: readonly Design[];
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
function breed(
  pop: readonly Scored[],
  rng: Rng,
  rs: Ruleset,
  fixed: Fixed,
  cfg: SearchConfig,
): Design | null {
  const a = tournament(pop, rng, cfg.tournament);
  let child = a.design;
  if (rng.next() < cfg.crossoverRate) {
    const b = tournament(pop, rng, cfg.tournament);
    child = crossover(a.design, b.design, rng, rs);
  }
  const sigma = logUniform(rng, cfg.sigmaMin, cfg.sigmaMax);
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
  const cfg: SearchConfig = { ...DEFAULT_CONFIG, ...opts.config };
  const seen = new Set<string>();
  let evaluated = 0;

  const evalNew = async (designs: Design[]): Promise<Scored[]> => {
    const totals = await scoreAll(ev, designs, tracks, laps, runSeed);
    evaluated += designs.length;
    return designs.map((design, i) => ({ design, total_s: totals[i] as number }));
  };

  const trace: number[] = [];
  let bestSoFar = Infinity;
  const note = (t: number): void => {
    bestSoFar = Math.min(bestSoFar, t);
    trace.push(bestSoFar);
  };
  let generations = 0;
  const phases: Phase[] = [];

  // Evolves a population until it stalls or hits the cap; returns the final population.
  const evolve = async (start: Scored[], r: Rng, label: string): Promise<Scored[]> => {
    let pop = sortScored(start).slice(0, cfg.mu);
    // The best score at the last significant improvement: progress is measured from here.
    let anchor = (pop[0] as Scored).total_s;
    let stall = 0;
    let gens = 0;
    let stop: Phase['stop'] = 'cap';
    for (let gen = 1; gen <= cfg.maxGenerations; gen++) {
      const kids: Design[] = [];
      let guard = 0;
      while (kids.length < cfg.lambda && guard++ < cfg.lambda * 50) {
        const child = breed(pop, r, rs, fixed, cfg);
        if (!child) continue;
        const k = keyOf(child);
        if (seen.has(k)) continue;
        seen.add(k);
        kids.push(child);
      }
      pop = sortScored([...pop, ...(await evalNew(kids))]).slice(0, cfg.mu);
      const now = (pop[0] as Scored).total_s;
      note(now);
      generations++;
      gens++;
      if (now < anchor * (1 - cfg.minGain)) {
        stall = 0;
        anchor = now;
      } else stall++;
      if (gen % 10 === 0) log(`${label} gen ${gen}: best ${now.toFixed(3)} s, stall ${stall}`);
      if (gen >= cfg.minGenerations && stall >= cfg.stallGenerations) {
        stop = 'stalled';
        break;
      }
    }
    phases.push({ label, generations: gens, stop, best_s: (pop[0] as Scored).total_s });
    return pop;
  };

  // Independent restarts, each from its own random population.
  const finals: Scored[][] = [];
  const restartBests: number[] = [];
  for (let k = 0; k < cfg.restarts; k++) {
    const r = rng.fork();
    const init: Design[] = [];
    for (let guard = 0; init.length < cfg.initial && guard < cfg.initial * 100; guard++) {
      const d = repair(randomDesign(r, rs), r, rs, fixed);
      if (!d) continue;
      const key = keyOf(d);
      if (seen.has(key)) continue;
      seen.add(key);
      init.push(d);
    }
    const pop = await evolve(await evalNew(init), r, `restart ${k + 1}`);
    finals.push(pop);
    restartBests.push((pop[0] as Scored).total_s);
    log(`restart ${k + 1}: ${(pop[0] as Scored).total_s.toFixed(3)} s`);
  }
  // Merge: the restarts' populations, plus any injected designs, breed together until they stall again.
  const injected: Design[] = [];
  for (const d of opts.inject ?? []) {
    const key = keyOf(d);
    if (seen.has(key) || !satisfies(d, fixed)) continue;
    seen.add(key);
    injected.push(d);
  }
  let pop = [...finals.flat(), ...(injected.length ? await evalNew(injected) : [])];
  if (cfg.restarts > 1 || injected.length) pop = await evolve(pop, rng.fork(), 'merged');
  pop = sortScored(pop);

  // Polish: steepest-descent coordinate search over every parameter.
  const polished = await polish(pop[0] as Scored, rs, fixed, seen, evalNew, cfg.polishSteps);
  const cur = polished.best;
  const passes = polished.passes;
  for (const t of polished.trace) note(t);
  log(
    `converged after ${generations} generations and ${passes} polish passes: ${cur.total_s.toFixed(3)} s`,
  );
  const final = (await ev.score([cur.design], tracks, laps, runSeed))[0];
  if (!final) throw new Error('no final score');
  return {
    best: cur.design,
    phases,
    total_s: final.total_s,
    perTrack: final.tracks,
    generations,
    designsEvaluated: evaluated,
    polishPasses: passes,
    restartBests,
    trace,
  };
}

/**
 * Steepest-descent coordinate search from `start`: every neighbour at the
 * largest step, move to the best if it improves, repeat; at no improvement
 * halve to the next step. Ends when the smallest step finds nothing better.
 */
export async function polish(
  start: Scored,
  rs: Ruleset,
  fixed: Fixed,
  seen: Set<string>,
  evalNew: (ds: Design[]) => Promise<Scored[]>,
  steps: readonly number[] = CONVERGENCE.polishSteps,
): Promise<{ best: Scored; passes: number; trace: number[] }> {
  let cur = start;
  let passes = 0;
  const trace: number[] = [];
  for (const step of steps) {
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
  return { best: cur, passes, trace };
}

/**
 * Wings resized, in their current proportion, to spend exactly the budget
 * left by everything else (cut if over, grown if under, each capped at its
 * range). Null if the rest alone is over budget.
 */
export function fitWings(d: Design, rs: Ruleset): Design | null {
  const x = structuredClone(d);
  const c = rs.costs;
  const rest =
    (c.engine_tier[x.powertrain.engine_tier - 1] ?? 0) +
    c.drivetrain[x.powertrain.drivetrain] +
    c.tire_compound[x.tires.compound] +
    c.tire_width[x.tires.width] +
    (c.brake_tier[x.brakes.size_tier - 1] ?? 0);
  const avail = rs.budget_cap - rest - 1e-6;
  if (avail < 0) return null;
  const [, fmax] = range(rs, 'front_wing_pct');
  const [, rmax] = range(rs, 'rear_wing_pct');
  let f = x.aero.front_wing_pct;
  let r = x.aero.rear_wing_pct;
  if (f + r <= 0) {
    f = 1;
    r = 1;
  }
  const cost = (k: number): number =>
    Math.min(fmax, f * k) * c.front_wing_per_pct + Math.min(rmax, r * k) * c.rear_wing_per_pct;
  // Largest k with cost(k) <= avail (cost is monotone in k).
  let lo = 0;
  let hi = 1e4;
  for (let i = 0; i < 80; i++) {
    const mid = (lo + hi) / 2;
    if (cost(mid) <= avail) lo = mid;
    else hi = mid;
  }
  x.aero.front_wing_pct = Math.floor(Math.min(fmax, f * lo) * 10) / 10;
  x.aero.rear_wing_pct = Math.floor(Math.min(rmax, r * lo) * 10) / 10;
  return x;
}

/**
 * Every single-parameter step from `d` at `step` (fraction of range): each
 * continuous parameter up and down, each discrete parameter to each other
 * value, the wings traded front for rear at constant spend, and the gearing
 * scaled, each effective gear moved on its own, its ends moved with the gears
 * between respaced, and its gear count changed. Only legal designs are
 * returned, in a fixed order.
 */
export function neighbours(d: Design, step: number, rs: Ruleset): Design[] {
  const out: Design[] = [];
  const push = (x: Design): void => {
    const t = tidy(x, rs);
    if (isLegal(t, rs)) out.push(t);
  };
  // A discrete change, plain and with the wings resized to spend the budget it frees or needs.
  const pushTrade = (x: Design): void => {
    push(x);
    const w = fitWings(x, rs);
    if (w) push(w);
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
  // Wings traded front for rear (and back) at the same spend, so a design on the cap can rebalance.
  {
    const cf = rs.costs.front_wing_per_pct;
    const cr = rs.costs.rear_wing_per_pct;
    const [fl, fh] = range(rs, 'front_wing_pct');
    for (const dir of [-1, 1]) {
      const x = structuredClone(d);
      const df = dir * step * (fh - fl);
      x.aero.front_wing_pct += df;
      x.aero.rear_wing_pct -= cr > 0 ? (df * cf) / cr : df;
      // Round toward spending less, so the trade never pushes a capped design over.
      x.aero.front_wing_pct = Math.floor(x.aero.front_wing_pct * 10 + 1e-9) / 10;
      x.aero.rear_wing_pct = Math.floor(x.aero.rear_wing_pct * 10 + 1e-9) / 10;
      if (x.aero.front_wing_pct >= 0 && x.aero.rear_wing_pct >= 0) push(x);
    }
  }
  const [elo, ehi] = range(rs, 'engine_tier');
  for (let t = elo; t <= ehi; t++) {
    if (t === d.powertrain.engine_tier) continue;
    const x = structuredClone(d);
    x.powertrain.engine_tier = t;
    pushTrade(x);
  }
  const [blo, bhi] = range(rs, 'brake_tier');
  for (let t = blo; t <= bhi; t++) {
    if (t === d.brakes.size_tier) continue;
    const x = structuredClone(d);
    x.brakes.size_tier = t;
    pushTrade(x);
  }
  for (const v of DRIVETRAINS) {
    if (v === d.powertrain.drivetrain) continue;
    const x = structuredClone(d);
    x.powertrain.drivetrain = v;
    pushTrade(x);
  }
  for (const v of COMPOUNDS) {
    if (v === d.tires.compound) continue;
    const x = structuredClone(d);
    x.tires.compound = v;
    pushTrade(x);
  }
  for (const v of TIRE_WIDTHS) {
    if (v === d.tires.width) continue;
    const x = structuredClone(d);
    x.tires.width = v;
    pushTrade(x);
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
  // Each effective gear on its own, as long as the order of the gears is kept.
  for (let i = 0; i < n; i++) {
    for (const s of [1 / f, f]) {
      const o = [...overall];
      o[i] = (o[i] as number) * s;
      if (i > 0 && !((o[i] as number) < (o[i - 1] as number))) continue;
      if (i < n - 1 && !((o[i] as number) > (o[i + 1] as number))) continue;
      gear(o);
    }
  }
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

/**
 * How the limited search spends `budget` runs on `tracks` public tracks: as many complete
 * public results as fit after two runs of extra screening, of which two come from screening.
 */
export function limitedPlan(
  budget: number,
  trackCount: number,
): { screen: number; complete: number; children: number } {
  if (trackCount < 1 || budget < trackCount) {
    throw new Error(`a budget of ${budget} cannot complete one design on ${trackCount} tracks`);
  }
  const triples = Math.floor(Math.max(0, budget - 2) / trackCount) || 1;
  const complete = Math.min(2, triples);
  const children = triples - complete;
  // Every run not spent on a complete result screens one more random design.
  const screen = budget - triples * trackCount + complete;
  return { screen, complete, children };
}

/** The limited search: exactly `budget` single-track test runs on `tracks`. */
export async function optimizeLimited(
  opts: OptimizeOptions & { budget: number },
): Promise<LimitedResult> {
  const { evaluator: ev, ruleset: rs, tracks, budget } = opts;
  const laps = opts.laps ?? TT.laps;
  const runSeed = opts.runSeed ?? TT.seed;
  const cfg: SearchConfig = { ...DEFAULT_CONFIG, ...opts.config };
  const rng = new Rng(opts.seed);
  const runs: LimitedRun[] = [];
  const seen = new Set<string>();
  const plan = limitedPlan(budget, tracks.length);

  const test = async (design: Design, track: TrackRef): Promise<number> => {
    if (runs.length >= budget) throw new Error('limited search overspent its budget');
    const [result] = await ev.run([{ design, track, laps, seed: runSeed }]);
    if (!result) throw new Error('no result');
    runs.push({ design, track, result });
    return scoredTime(result, laps, TT.dnf_seconds_per_lap);
  };
  const sum = (xs: readonly number[]): number => xs.reduce((a, b) => a + b, 0);

  // Screen random designs on the mixed track (the middle one when no track says it is mixed).
  const mixed = tracks.findIndex((t) => t.kind === 'mixed');
  const screenTrack = tracks[mixed >= 0 ? mixed : Math.floor(tracks.length / 2)] as TrackRef;
  const screened: { design: Design; t: number; i: number }[] = [];
  for (let i = 0; i < plan.screen; i++) {
    const d = randomDesign(rng, rs);
    seen.add(keyOf(d));
    screened.push({ design: d, t: await test(d, screenTrack), i });
  }
  screened.sort((a, b) => a.t - b.t || a.i - b.i);
  // Complete the best screened designs on every other public track.
  const complete: { design: Design; per: number[] }[] = [];
  for (const s0 of screened.slice(0, plan.complete)) {
    const per: number[] = [];
    for (const track of tracks)
      per.push(track === screenTrack ? s0.t : await test(s0.design, track));
    complete.push({ design: s0.design, per });
  }
  let incumbent = complete.reduce((a, b) => (sum(b.per) < sum(a.per) ? b : a));
  // (1 + 1): each child runs on every public track and replaces the incumbent if its total is lower.
  for (let k = 0; k < plan.children; k++) {
    let child: Design | null = null;
    for (let guard = 0; guard < 100 && !child; guard++) {
      const sigma = logUniform(rng, cfg.sigmaMin, cfg.sigmaMax);
      const c = repair(mutate(incumbent.design, rng, sigma, rs), rng, rs);
      if (c && !seen.has(keyOf(c))) child = c;
    }
    if (!child) break;
    seen.add(keyOf(child));
    const per: number[] = [];
    for (const track of tracks) per.push(await test(child, track));
    if (sum(per) < sum(incumbent.per)) incumbent = { design: child, per };
  }
  if (runs.length !== budget)
    throw new Error(`limited search used ${runs.length} of ${budget} runs`);
  return {
    best: incumbent.design,
    total_s: round3(sum(incumbent.per)),
    runs,
  };
}
