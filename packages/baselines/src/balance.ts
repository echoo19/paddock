/**
 * Every heavy search behind the balance report and the baselines, run with
 * fixed seeds and written to data/balance.json. The unit tests never run
 * this; `node packages/baselines/dist/cli.js balance` regenerates it.
 *
 * Order of work:
 *   1. an independent unlimited search per objective (tight, mixed, fast, all
 *      public, protocol), the archetypes, and the constrained choice searches;
 *   2. every design found is scored on all eight protocol tracks (the
 *      candidate pool), and for each objective the best candidate in the pool
 *      is polished on that objective; repeated until no objective's winner is
 *      beaten by another candidate, so each winner is the best car anyone found
 *      for its objective;
 *   3. the endpoint test: an interior winner has to beat the same car pinned at
 *      the bound with everything else re-polished; pinned designs join the pool
 *      (and a pinned design that wins sends the pool back to step 2);
 *   4. the 20-run searches, the random sample, the sweep, the wear table, the
 *      brake-hold and ten-lap checks, and the reference-edit headroom study.
 *
 * Each stage's result is saved as it finishes, under a key that hashes the
 * stage's actual inputs (seeds, settings, upstream designs, tracks, ruleset,
 * simulator, and the search code itself), so a saved stage is exactly what
 * re-running it would give and never a stale result. `fresh` ignores saved
 * stages.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Design, Ruleset, SimEngine } from '@paddock/shared';
import { AT_BOUND, boundOf, boundsCheck, compare, describeValue, percentile } from './analysis.js';
import type { Evaluator } from './harness.js';
import {
  applyFixed,
  continuousParam,
  CONTINUOUS_PARAMS,
  repair,
  satisfies,
  type Fixed,
} from './operators.js';
import {
  DEFAULT_CONFIG,
  fitWings,
  neighbours,
  optimizeLimited,
  optimizeUnlimited,
  polish,
  type Phase,
  type Scored,
  type SearchConfig,
} from './optimizer.js';
import { canonicalJson, contentHash, TT, type TrackRef } from './protocol.js';
import { REFERENCE_DESIGN, REFERENCE_NOTES } from './reference.js';
import { Rng } from './rng.js';
import type { RunResult } from './run.js';
import { GEARING_PRIOR, randomDesigns } from './sampler.js';
import { sensitivity, type SweepRow } from './sensitivity.js';
import { archetypeStudy, type StudyRow } from './study.js';
import {
  designCost,
  designMass,
  isLegal,
  overallRatios,
  PARAMETERS,
  performanceOnly,
  range,
  type Parameter,
} from './space.js';

/** Every seed the balance data depends on. */
export const SEEDS = {
  optimizer: { tight: 101, mixed: 102, fast: 103, public: 104, protocol: 105 },
  /** Constrained choice searches use this seed plus their index in CHOICES x CHOICE_OBJECTIVES. */
  choice: 111,
  limited: [201, 202, 203, 204, 205],
  random: 301,
} as const;

export const RANDOM_SAMPLE = 1000;
export const LIMITED_BUDGET = 20;
/** Lap counts for the wear table: the protocol's, and race distances. */
export const WEAR_LAPS = [TT.laps, 10, 20] as const;
/**
 * The constrained searches per discrete choice: one restart from random designs, merged with the
 * best pool cars adapted to the choice, under a lower cap. They add candidates to the pool; the
 * pool, not these searches alone, decides what each choice is worth.
 */
export const CHOICE_CONFIG: Partial<SearchConfig> = {
  restarts: 1,
  initial: 32,
  maxGenerations: 60,
};
/** Coordinate-search steps of the archetype study (fractions of each range). */
export const ARCHETYPE_STEPS: readonly number[] = [0.08, 0.02];
export const CHOICE_OBJECTIVES = ['tight', 'mixed', 'fast'] as const;
export const CHOICES = {
  drivetrain: ['FWD', 'RWD', 'AWD'],
  brake_tier: ['1', '2', '3'],
  compound: ['soft', 'medium', 'hard'],
  width: ['narrow', 'standard', 'wide'],
} as const;
/** How many rounds of cross-score and polish before giving up on a stable pool. */
export const SETTLE_ROUNDS = 5;
/** The ten-lap check of the reference cars (the Phase 2 gate's run: seed 1, laps 2 on). */
export const TEN_LAP = { laps: 10, seed: 1, limit_pct: 3 } as const;
/** Full brake and full throttle from rest, for this long. A car that moves more than this creeps. */
export const BRAKE_HOLD = { duration_s: 30, tolerance_m: 0.01 } as const;

export const OBJECTIVES = ['tight', 'mixed', 'fast', 'public', 'protocol'] as const;
export type Objective = (typeof OBJECTIVES)[number];

export interface TrackScore {
  track_id: string;
  held_out: boolean;
  scored_s: number;
  status: RunResult['status'];
}

/** One independent unlimited search on one objective. */
export interface SearchRecord {
  objective: Objective;
  seed: number;
  design: Design;
  total_s: number;
  generations: number;
  designs_evaluated: number;
  polish_passes: number;
  restart_bests: number[];
  /** (worst restart best - best) / best, percent. */
  restart_spread_pct: number;
  phases: Phase[];
}

/** A design in the pool, scored on all eight protocol tracks. */
export interface Candidate {
  name: string;
  design: Design;
  protocol: TrackScore[];
}

export interface Winner {
  objective: Objective;
  /** The pool candidate this winner is (after polishing). */
  name: string;
  /** The candidate it was polished from, and that candidate's objective time. */
  from: string;
  start_s: number;
  polish_passes: number;
  design: Design;
  cost: number;
  mass_kg: number;
  total_s: number;
  protocol: TrackScore[];
}

export interface EndpointRow {
  parameter: Parameter;
  bound: 'min' | 'max';
  bound_value: number;
  objective: Objective;
  winner_value: number;
  winner_s: number;
  /** The winner pinned at the bound, everything else re-polished on the same objective. */
  pinned_s: number;
  pinned: Design;
  /** The interior winner beats the pinned endpoint. */
  confirmed: boolean;
}

export interface ChoiceRow {
  group: keyof typeof CHOICES;
  value: string;
  objective: (typeof CHOICE_OBJECTIVES)[number];
  seed: number;
  total_s: number;
  design: Design;
  phases: Phase[];
}

export interface LimitedSeed {
  seed: number;
  best: Design;
  public_total_s: number;
  protocol: TrackScore[];
  protocol_total_s: number;
  runs: { design: Design; track_id: string; laps: number; seed: number; result: RunResult }[];
}

export interface WearRow {
  design: string;
  /** 'budget-matched': wings cut only as far as the compound's price needs; 'fixed-wings': the same wings for every compound. */
  variant: 'budget-matched' | 'fixed-wings';
  compound: string;
  front_wing_pct: number;
  rear_wing_pct: number;
  track_id: string;
  laps: number;
  total_s: number;
  status: RunResult['status'];
  tire_wear: number;
  tire_wear_max: number;
  lap_times_s: number[];
  /** Parameters other than compound and wings that had to change to keep the car legal. */
  also_changed: Parameter[];
}

export interface TenLapRow {
  design: string;
  track_id: string;
  status: string;
  theoretical_lap_s: number;
  lap_times_s: number[];
  /** Flying laps (lap 2 on) against the theoretical lap, percent. */
  worst_pct: number;
  mean_pct: number;
  unclean_incidents: number;
}

export interface HoldRow {
  design: string;
  engine_tier: number;
  drivetrain: string;
  brake_tier: number;
  /** True when this is the brake tier the design itself chose. */
  own_tier: boolean;
  bias_front_pct: number;
  first_overall_ratio: number;
  moved_m: number;
  holds: boolean;
}

export interface EditRow {
  name: string;
  design: Design;
  public_total_s: number;
  protocol_total_s: number;
  /** Public test runs an agent would spend to find this edit this way. */
  tests: number;
}

export interface BalanceData {
  format: 'paddock-balance-2';
  sim_version: string;
  ruleset_id: string;
  ruleset_hash: string;
  protocol: {
    laps: number;
    seed: number;
    tracks: { id: string; kind: string; held_out: boolean; hash: string }[];
  };
  seeds: typeof SEEDS;
  config: { search: SearchConfig; choice: Partial<SearchConfig>; at_bound: number };
  searches: Record<Objective, SearchRecord>;
  choices: ChoiceRow[];
  candidates: Candidate[];
  winners: Record<Objective, Winner>;
  settle_rounds: number;
  endpoint: EndpointRow[];
  tight_vs_fast: ReturnType<typeof compare>;
  bounds: ReturnType<typeof boundsCheck>;
  limited: { budget: number; seeds: LimitedSeed[]; median_seed: number };
  random: {
    seed: number;
    sample_size: number;
    prior: typeof GEARING_PRIOR;
    mean_s: number;
    chosen_index: number;
    chosen_design: Design;
    chosen_score_s: number;
    dnf_runs: number;
    spread: { track_id: string; p5: number; p50: number; p95: number; spread_pct: number }[];
    totals: { p5: number; p50: number; p95: number; min: number; max: number };
    /** Protocol totals by the top gear's redline speed. */
    by_top_speed: { band: string; count: number; mean_s: number; median_s: number }[];
  };
  reference: { design: Design; notes: string; cost: number; mass_kg: number };
  sensitivity: { base: Design; rows: SweepRow[] };
  baselines: Record<'reference' | 'random' | 'optimizer_20' | 'optimizer_unlimited', TrackScore[]>;
  wear: WearRow[];
  ten_lap: TenLapRow[];
  brake_hold: HoldRow[];
  archetypes: StudyRow[];
  reference_edits: EditRow[];
}

/** The schema's example design, which the Phase 2 gate calls the reference car. */
export interface ExtraDesigns {
  schemaReference: Design;
}

function protocolScores(
  s: { tracks: { track_id: string; scored_s: number; run: RunResult }[] },
  tracks: readonly TrackRef[],
): TrackScore[] {
  return s.tracks.map((t, i) => ({
    track_id: t.track_id,
    held_out: tracks[i]?.heldOut ?? false,
    scored_s: t.scored_s,
    status: t.run.status,
  }));
}

const r3 = (x: number): number => Math.round(x * 1000) / 1000;
const keyOf = (d: Design): string => canonicalJson(performanceOnly(d));

/**
 * Hash of the modules the stages call (everything but this file, the report, the entries, and the
 * command line). Each stage's own code, and the helpers below it uses, are hashed into its key
 * separately, so editing one stage does not invalidate the others.
 */
function codeHash(): string {
  const dir = dirname(fileURLToPath(import.meta.url));
  const skip = /^(balance|report|entries|files|cli|tips)\./;
  const files = readdirSync(dir)
    .filter((f) => /\.(js|ts)$/.test(f) && !f.endsWith('.d.ts') && !skip.test(f))
    .sort();
  return contentHash(files.map((f) => [f, readFileSync(join(dir, f), 'utf8')]));
}

export interface BalanceOptions {
  /** Directory for stage checkpoints, or null for none. */
  checkpointDir?: string | null;
  /** Ignore saved stages (they are still written). */
  fresh?: boolean;
  /**
   * A scaled-down run for checking the pipeline end to end (never used for the committed data):
   * overrides of the search and choice settings and a smaller random sample.
   */
  smoke?: {
    search: Partial<SearchConfig>;
    choice: Partial<SearchConfig>;
    randomSample: number;
    archetypes: number;
  };
}

export async function runBalance(
  ev: Evaluator,
  rs: Ruleset,
  sim: SimEngine,
  protocolTracks: readonly TrackRef[],
  log: (m: string) => void,
  extra: ExtraDesigns,
  opts: BalanceOptions = {},
): Promise<BalanceData> {
  const dir = opts.checkpointDir ?? null;
  if (dir) mkdirSync(dir, { recursive: true });
  const env = {
    sim: sim.version(),
    ruleset: contentHash(rs),
    tracks: protocolTracks.map((t) => t.hash),
    protocol: TT,
    code: codeHash(),
  };
  /** A stage keyed by everything it reads; loaded if saved under the same key. */
  const stage = async <T>(name: string, inputs: unknown, run: () => Promise<T>): Promise<T> => {
    const code = [run, polishOn, adapt, choiceFixed, hasChoice, referenceEdits]
      .map((f) => f.toString())
      .join('\n');
    const key = contentHash({ name, env, inputs, code }).slice(0, 20);
    const path = dir ? join(dir, `${name}-${key}.json`) : null;
    if (path && !opts.fresh && existsSync(path)) {
      log(`${name}: loaded from ${path}`);
      return JSON.parse(readFileSync(path, 'utf8')) as T;
    }
    const value = await run();
    if (path) writeFileSync(path, JSON.stringify(value));
    return value;
  };

  const pub = protocolTracks.filter((t) => !t.heldOut);
  const byKind = (k: string): TrackRef[] => pub.filter((t) => t.kind === k);
  const objTracks: Record<Objective, TrackRef[]> = {
    tight: byKind('tight'),
    mixed: byKind('mixed'),
    fast: byKind('fast'),
    public: pub,
    protocol: [...protocolTracks],
  };
  const objIds = (o: Objective): Set<string> => new Set(objTracks[o].map((t) => t.id));
  const objTotal = (scores: readonly TrackScore[], o: Objective): number => {
    const ids = objIds(o);
    return r3(scores.filter((t) => ids.has(t.track_id)).reduce((a, t) => a + t.scored_s, 0));
  };
  const scoreProtocol = async (ds: readonly Design[]): Promise<TrackScore[][]> => {
    const s = await ev.score(ds, protocolTracks);
    return s.map((x) => protocolScores(x, protocolTracks));
  };
  const cfg: SearchConfig = { ...DEFAULT_CONFIG, ...opts.smoke?.search };
  const choiceCfg: Partial<SearchConfig> = {
    ...CHOICE_CONFIG,
    ...opts.smoke?.search,
    ...opts.smoke?.choice,
  };
  const randomSample = opts.smoke?.randomSample ?? RANDOM_SAMPLE;

  // ---- 1. Independent searches ----
  const searches = {} as Record<Objective, SearchRecord>;
  for (const objective of OBJECTIVES) {
    const seed = SEEDS.optimizer[objective];
    log(`optimizer: ${objective} (seed ${seed})`);
    searches[objective] = await stage(`search-${objective}`, { seed, cfg }, async () => {
      const r = await optimizeUnlimited({
        evaluator: ev,
        ruleset: rs,
        tracks: objTracks[objective],
        seed,
        log,
        config: cfg,
      });
      const best = Math.min(...r.restartBests);
      return {
        objective,
        seed,
        design: r.best,
        total_s: r.total_s,
        generations: r.generations,
        designs_evaluated: r.designsEvaluated,
        polish_passes: r.polishPasses,
        restart_bests: r.restartBests,
        restart_spread_pct: ((Math.max(...r.restartBests) - best) / best) * 100,
        phases: r.phases,
      };
    });
  }

  log('archetype study');
  const archetypeSpecs = [1, 2, 3, 4, 5]
    .flatMap((engine_tier) =>
      (['FWD', 'RWD', 'AWD'] as const).map((drivetrain) => ({ engine_tier, drivetrain })),
    )
    .slice(0, opts.smoke?.archetypes ?? Infinity);
  const archetypes = await stage('archetypes', { archetypeSpecs, steps: ARCHETYPE_STEPS }, () =>
    archetypeStudy(ev, rs, [{ name: 'public', tracks: pub }], archetypeSpecs, ARCHETYPE_STEPS, log),
  );

  // ---- 2. The pool, cross-scored ----
  const pool: Candidate[] = [];
  const poolKeys = new Map<string, Candidate>();
  const addAll = async (items: { name: string; design: Design }[]): Promise<void> => {
    const batch = new Set<string>();
    const fresh = items.filter((x) => {
      const k = keyOf(x.design);
      if (poolKeys.has(k) || batch.has(k)) return false;
      batch.add(k);
      return true;
    });
    if (!fresh.length) return;
    const scores = await scoreProtocol(fresh.map((x) => x.design));
    fresh.forEach((x, i) => {
      const c: Candidate = {
        name: x.name,
        design: performanceOnly(x.design),
        protocol: scores[i] as TrackScore[],
      };
      pool.push(c);
      poolKeys.set(keyOf(x.design), c);
    });
  };
  await addAll(OBJECTIVES.map((o) => ({ name: `${o} search`, design: searches[o].design })));
  await addAll(
    archetypes.map((a) => ({
      name: `archetype ${a.fixed.engine_tier}${a.fixed.drivetrain}`,
      design: a.design,
    })),
  );
  await addAll([{ name: 'reference', design: REFERENCE_DESIGN }]);

  const bestIn = (o: Objective, filter: (c: Candidate) => boolean = () => true): Candidate => {
    let best: Candidate | null = null;
    for (const c of pool) {
      if (!filter(c)) continue;
      if (!best || objTotal(c.protocol, o) < objTotal(best.protocol, o)) best = c;
    }
    if (!best) throw new Error(`no candidate for ${o}`);
    return best;
  };

  const winners = {} as Record<Objective, Winner>;
  let settleRounds = 0;
  /** Polish the best candidate of each objective until every winner is the best in the pool. */
  const settle = async (): Promise<void> => {
    for (let round = 0; round < SETTLE_ROUNDS; round++) {
      let changed = false;
      for (const o of OBJECTIVES) {
        const best = bestIn(o);
        if (winners[o] && keyOf(winners[o].design) === keyOf(best.design)) continue;
        changed = true;
        const start: Scored = { design: best.design, total_s: objTotal(best.protocol, o) };
        log(`polish ${o} from ${best.name} (${start.total_s.toFixed(3)} s)`);
        const res = await stage('polish', { o, start: performanceOnly(best.design), cfg }, () =>
          polishOn(ev, rs, objTracks[o], start, {}, cfg.polishSteps),
        );
        const name = keyOf(res.best.design) === keyOf(best.design) ? best.name : `${o} polished`;
        await addAll([{ name, design: res.best.design }]);
        const c = poolKeys.get(keyOf(res.best.design)) as Candidate;
        winners[o] = {
          objective: o,
          name: c.name,
          from: best.name,
          start_s: start.total_s,
          polish_passes: res.passes,
          design: c.design,
          cost: designCost(c.design, rs).total,
          mass_kg: designMass(c.design, rs),
          total_s: objTotal(c.protocol, o),
          protocol: c.protocol,
        };
      }
      settleRounds++;
      if (!changed) return;
    }
    // Not stable after SETTLE_ROUNDS: a winner must still be the best candidate.
    for (const o of OBJECTIVES) {
      if (keyOf(bestIn(o).design) !== keyOf(winners[o].design)) {
        throw new Error(`pool did not settle for ${o} in ${SETTLE_ROUNDS} rounds`);
      }
    }
  };
  await settle();

  // Constrained choice searches: the best car with each drivetrain and brake tier, per track,
  // each started from its own random restarts plus the best pool car adapted to the choice.
  const choices: ChoiceRow[] = [];
  let ci = 0;
  for (const group of Object.keys(CHOICES) as (keyof typeof CHOICES)[]) {
    for (const value of CHOICES[group]) {
      for (const objective of CHOICE_OBJECTIVES) {
        const seed = SEEDS.choice + ci++;
        const fixed = choiceFixed(group, value);
        const matches = (c: Candidate): boolean => hasChoice(c.design, group, value);
        // Injected: the best car for the track adapted to the choice, and the best car that has it.
        const inject: Design[] = [];
        const adapted = adapt(bestIn(objective).design, fixed, rs);
        if (adapted) inject.push(adapted);
        if (pool.some(matches)) inject.push(bestIn(objective, matches).design);
        log(`choice ${group}=${value} on ${objective} (seed ${seed})`);
        const row = await stage(
          'choice',
          { group, value, objective, seed, cfg, choice: choiceCfg, inject },
          async (): Promise<ChoiceRow> => {
            const r = await optimizeUnlimited({
              evaluator: ev,
              ruleset: rs,
              tracks: objTracks[objective],
              seed,
              fixed,
              inject,
              config: { ...cfg, ...choiceCfg },
              log,
            });
            return {
              group,
              value,
              objective,
              seed,
              total_s: r.total_s,
              design: r.best,
              phases: r.phases,
            };
          },
        );
        choices.push(row);
        await addAll([{ name: `${group} ${value} on ${objective}`, design: row.design }]);
      }
    }
  }
  await settle();

  // ---- 3. Endpoint test ----
  let endpoint: EndpointRow[] = [];
  for (let attempt = 0; attempt < 3; attempt++) {
    endpoint = await endpointTests();
    const before = OBJECTIVES.map((o) => keyOf(winners[o].design)).join();
    await addAll(
      endpoint.map((e) => ({
        name: `${e.objective} pinned ${e.parameter}=${e.bound}`,
        design: e.pinned,
      })),
    );
    await settle();
    if (OBJECTIVES.map((o) => keyOf(winners[o].design)).join() === before) break;
    // A pinned design won: the rows describe the old winners, so test the new ones.
    if (attempt === 2) endpoint = await endpointTests();
  }

  async function endpointTests(): Promise<EndpointRow[]> {
    const rows: EndpointRow[] = [];
    // Single-track winners first: they are cheap to re-polish and are the specialists.
    const order: Objective[] = ['tight', 'mixed', 'fast', 'public', 'protocol'];
    for (const p of CONTINUOUS_PARAMS) {
      const key = continuousParam(REFERENCE_DESIGN, p)?.key;
      if (!key) continue;
      const [lo, hi] = range(rs, key);
      for (const bound of ['min', 'max'] as const) {
        const bv = bound === 'min' ? lo : hi;
        const away = order.filter((o) => boundOf(winners[o].design, p, rs) !== bound);
        // Wheelbase and track width are tested on the tight and fast winners both; every other
        // parameter on the single-track winner farthest from the bound, then the next if refuted.
        const focus = p === 'wheelbase' || p === 'track_width';
        const value = (o: Objective): number => continuousParam(winners[o].design, p)?.value ?? NaN;
        const ranked = [...away].sort(
          (a, b) =>
            Number(objTracks[a].length > 1) - Number(objTracks[b].length > 1) ||
            Math.abs(value(b) - bv) - Math.abs(value(a) - bv),
        );
        const mustTest: Objective[] = focus
          ? (['tight', 'fast'] as Objective[]).filter((o) => away.includes(o))
          : [];
        let confirmedOnce = false;
        for (const o of [...mustTest, ...ranked.filter((x) => !mustTest.includes(x))]) {
          if (confirmedOnce && !mustTest.includes(o)) break;
          const w = winners[o];
          const fixed: Fixed = { params: { [p]: bv } };
          const start = adapt(w.design, fixed, rs);
          if (!start) continue;
          const [s0] = await ev.score([start], objTracks[o]);
          log(`endpoint ${p}=${bound} on ${o}`);
          const res = await stage(
            'endpoint',
            { p, bound, o, start: performanceOnly(start), cfg },
            () =>
              polishOn(
                ev,
                rs,
                objTracks[o],
                { design: start, total_s: s0?.total_s ?? Infinity },
                fixed,
                cfg.polishSteps,
              ),
          );
          const confirmed = w.total_s < res.best.total_s;
          if (confirmed) confirmedOnce = true;
          rows.push({
            parameter: p,
            bound,
            bound_value: bv,
            objective: o,
            winner_value: value(o),
            winner_s: w.total_s,
            pinned_s: res.best.total_s,
            pinned: res.best.design,
            confirmed,
          });
        }
      }
    }
    return rows;
  }

  // ---- 4. Baselines and studies ----
  const limitedSeeds: LimitedSeed[] = [];
  for (const seed of SEEDS.limited) {
    log(`limited optimizer (seed ${seed}, ${LIMITED_BUDGET} runs)`);
    limitedSeeds.push(
      await stage(
        'limited',
        { seed, budget: LIMITED_BUDGET, cfg },
        async (): Promise<LimitedSeed> => {
          const lim = await optimizeLimited({
            evaluator: ev,
            ruleset: rs,
            tracks: pub,
            seed,
            budget: LIMITED_BUDGET,
          });
          const [protocol] = await scoreProtocol([lim.best]);
          return {
            seed,
            best: lim.best,
            public_total_s: lim.total_s,
            protocol: protocol as TrackScore[],
            protocol_total_s: objTotal(protocol as TrackScore[], 'protocol'),
            runs: lim.runs.map((r) => ({
              design: r.design,
              track_id: r.track.id,
              laps: TT.laps,
              seed: TT.seed,
              result: r.result,
            })),
          };
        },
      ),
    );
  }
  const byScore = [...limitedSeeds].sort(
    (a, b) => a.protocol_total_s - b.protocol_total_s || a.seed - b.seed,
  );
  const median = byScore[Math.floor(byScore.length / 2)] as LimitedSeed;

  log(`random sample: ${RANDOM_SAMPLE} designs (seed ${SEEDS.random})`);
  const random = await stage(
    'random',
    { seed: SEEDS.random, n: randomSample, prior: GEARING_PRIOR },
    async (): Promise<BalanceData['random']> => {
      const sample = randomDesigns(SEEDS.random, randomSample, rs);
      const sampleScores = await ev.score(sample, protocolTracks);
      const totals = sampleScores.map((s) => s.total_s);
      const mean = totals.reduce((a, b) => a + b, 0) / totals.length;
      let chosen = 0;
      totals.forEach((t, i) => {
        if (Math.abs(t - mean) < Math.abs((totals[chosen] as number) - mean)) chosen = i;
      });
      const spread = pub.map((t) => {
        const j = protocolTracks.indexOf(t);
        const xs = sampleScores.map((s) => s.tracks[j]?.scored_s as number).sort((a, b) => a - b);
        const p5 = percentile(xs, 5);
        const p50 = percentile(xs, 50);
        const p95 = percentile(xs, 95);
        return { track_id: t.id, p5, p50, p95, spread_pct: ((p95 - p5) / p50) * 100 };
      });
      const sortedTotals = [...totals].sort((a, b) => a - b);
      const dnfRuns = sampleScores.reduce(
        (n, s) => n + s.tracks.filter((t) => t.run.status === 'dnf').length,
        0,
      );
      // Redline speed of the top gear: redline * 2 pi / 60 * wheel radius / overall ratio.
      const wheel = rs.components.chassis.wheel_radius_m;
      const vmax = (d: Design): number => {
        const e = rs.components.engines[d.powertrain.engine_tier - 1];
        const top = overallRatios(d).at(-1) as number;
        return (((e?.redline_rpm ?? 8000) * 2 * Math.PI) / 60) * (wheel / top) * 3.6;
      };
      const bands: [string, number, number][] = [
        ['under 125 km/h', 0, 125],
        ['125-180 km/h', 125, 180],
        ['180-250 km/h', 180, 250],
        ['250 km/h and up', 250, Infinity],
      ];
      const by_top_speed = bands.map(([band, lo, hi]) => {
        const xs = sample
          .map((d, i) => ({ v: vmax(d), t: totals[i] as number }))
          .filter((x) => x.v >= lo && x.v < hi)
          .map((x) => x.t)
          .sort((a, b) => a - b);
        return {
          band,
          count: xs.length,
          mean_s: xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : NaN,
          median_s: xs.length ? percentile(xs, 50) : NaN,
        };
      });
      return {
        seed: SEEDS.random,
        sample_size: randomSample,
        prior: GEARING_PRIOR,
        mean_s: mean,
        chosen_index: chosen,
        chosen_design: sample[chosen] as Design,
        chosen_score_s: totals[chosen] as number,
        dnf_runs: dnfRuns,
        spread,
        totals: {
          p5: percentile(sortedTotals, 5),
          p50: percentile(sortedTotals, 50),
          p95: percentile(sortedTotals, 95),
          min: sortedTotals[0] as number,
          max: sortedTotals[sortedTotals.length - 1] as number,
        },
        by_top_speed,
      };
    },
  );

  log('sensitivity sweep');
  const sens = await stage('sensitivity', { base: REFERENCE_DESIGN }, () =>
    sensitivity(ev, REFERENCE_DESIGN, rs, pub),
  );

  log('wear table');
  const wearCars: [string, Design][] = [
    ['reference', REFERENCE_DESIGN],
    ['public winner', winners.public.design],
  ];
  const wear = await stage('wear', { wearCars, laps: WEAR_LAPS }, async () => {
    const rows: WearRow[] = [];
    for (const [name, car] of wearCars) {
      const compounds = ['soft', 'medium', 'hard'] as const;
      // Budget-matched: the car on each compound, with the wings cut (or, if that is not enough,
      // the cheapest other change repair finds) to pay for it. Fixed wings: the soft car's design
      // on every compound, so only the compound differs.
      const matched = compounds.map((compound) => adapt(car, { compound }, rs));
      const softCar = matched[0];
      for (const variant of ['budget-matched', 'fixed-wings'] as const) {
        for (const [ci2, compound] of compounds.entries()) {
          const m = matched[ci2];
          if (!m || !softCar) {
            log(`wear table: ${name} on ${compound} cannot be made legal; skipped`);
            continue;
          }
          const d =
            variant === 'budget-matched'
              ? m
              : { ...structuredClone(softCar), tires: { ...softCar.tires, compound } };
          const changed = PARAMETERS.filter(
            (p) =>
              !['tire_compound', 'front_wing', 'rear_wing'].includes(p) &&
              describeValue(d, p) !== describeValue(car, p),
          );
          if (!isLegal(d, rs)) continue;
          for (const laps of WEAR_LAPS) {
            const res = await ev.run(
              pub.map((track) => ({ design: d, track, laps, seed: TT.seed })),
            );
            res.forEach((r, i) =>
              rows.push({
                design: name,
                variant,
                compound,
                front_wing_pct: d.aero.front_wing_pct,
                rear_wing_pct: d.aero.rear_wing_pct,
                track_id: pub[i]?.id as string,
                laps,
                total_s: r.total_time_s,
                status: r.status,
                tire_wear: r.tire_wear,
                tire_wear_max: r.tire_wear_max,
                lap_times_s: r.lap_times_s,
                also_changed: changed,
              }),
            );
          }
        }
      }
    }
    return rows;
  });

  log('ten-lap and brake-hold checks');
  const refCars: [string, Design][] = [
    ['reference (shipped)', REFERENCE_DESIGN],
    ['schema reference', extra.schemaReference],
  ];
  const ten_lap: TenLapRow[] = [];
  for (const [name, d] of refCars) {
    for (const t of pub) {
      const { telemetry: tt } = sim.runTimeTrial({
        design: d,
        ruleset: rs,
        track: t.track,
        laps: TEN_LAP.laps,
        seed: TEN_LAP.seed,
        record_replay: false,
      });
      const theo = tt.theoretical_lap_s ?? NaN;
      const fly = tt.laps.slice(1).map((l) => (l.time_s / theo - 1) * 100);
      ten_lap.push({
        design: name,
        track_id: t.id,
        status: tt.status,
        theoretical_lap_s: theo,
        lap_times_s: tt.laps.map((l) => l.time_s),
        worst_pct: Math.max(...fly),
        mean_pct: fly.reduce((a, b) => a + b, 0) / fly.length,
        unclean_incidents: tt.incidents.filter((i) =>
          ['off_track', 'track_limits', 'spin', 'contact'].includes(i.type),
        ).length,
      });
    }
  }
  const holdCars: [string, Design][] = [
    ...refCars,
    ...OBJECTIVES.map((o): [string, Design] => [`${o} winner`, winners[o].design]),
    [`optimizer_20 (seed ${median.seed})`, median.best],
  ];
  const brake_hold: HoldRow[] = [];
  const holdTrack = (byKind('fast')[0] ?? pub[0]) as TrackRef;
  for (const [name, d] of holdCars) {
    for (let tier = 1; tier <= 3; tier++) {
      // Another tier, with the wings refit if the price changes: the hold only depends on the
      // brake force, its bias, and the drive at rest, none of which the wings change.
      const x = tier === d.brakes.size_tier ? d : adapt(d, { brake_tier: tier }, rs);
      if (!x) continue;
      const r = sim.runScripted({
        design: x,
        ruleset: rs,
        track: holdTrack.track,
        seed: 1,
        duration_s: BRAKE_HOLD.duration_s,
        inputs: [{ t_s: 0, throttle: 1, brake: 1, steer: 0 }],
        record_replay: false,
      });
      brake_hold.push({
        design: name,
        engine_tier: d.powertrain.engine_tier,
        drivetrain: d.powertrain.drivetrain,
        brake_tier: tier,
        own_tier: tier === d.brakes.size_tier,
        bias_front_pct: d.brakes.bias_front_pct,
        first_overall_ratio: r3(overallRatios(d)[0] as number),
        moved_m: r3(r.distance_m),
        holds: r.distance_m < BRAKE_HOLD.tolerance_m,
      });
    }
  }

  log('reference edits');
  const reference_edits = await stage('reference-edits', { base: REFERENCE_DESIGN }, () =>
    referenceEdits(ev, rs, pub, protocolTracks),
  );

  const perTrack = [winners.tight.design, winners.mixed.design, winners.fast.design];
  return {
    format: 'paddock-balance-2',
    sim_version: sim.version(),
    ruleset_id: rs.id,
    ruleset_hash: contentHash(rs),
    protocol: {
      laps: TT.laps,
      seed: TT.seed,
      tracks: protocolTracks.map((t) => ({
        id: t.id,
        kind: t.kind,
        held_out: t.heldOut,
        hash: t.hash,
      })),
    },
    seeds: SEEDS,
    config: { search: cfg, choice: choiceCfg, at_bound: AT_BOUND },
    searches,
    choices,
    candidates: pool,
    winners,
    settle_rounds: settleRounds,
    endpoint,
    tight_vs_fast: compare(winners.tight.design, winners.fast.design, rs),
    bounds: boundsCheck([...perTrack, winners.public.design, winners.protocol.design], rs),
    limited: { budget: LIMITED_BUDGET, seeds: limitedSeeds, median_seed: median.seed },
    random,
    reference: {
      design: REFERENCE_DESIGN,
      notes: REFERENCE_NOTES,
      cost: designCost(REFERENCE_DESIGN, rs).total,
      mass_kg: designMass(REFERENCE_DESIGN, rs),
    },
    sensitivity: { base: REFERENCE_DESIGN, rows: sens },
    baselines: {
      reference: (poolKeys.get(keyOf(REFERENCE_DESIGN)) as Candidate).protocol,
      random: (await scoreProtocol([random.chosen_design]))[0] as TrackScore[],
      optimizer_20: median.protocol,
      optimizer_unlimited: winners.protocol.protocol,
    },
    wear,
    ten_lap,
    brake_hold,
    archetypes,
    reference_edits,
  };
}

/** The constraint that holds one discrete choice. */
export function choiceFixed(group: keyof typeof CHOICES, value: string): Fixed {
  switch (group) {
    case 'drivetrain':
      return { drivetrain: value as Fixed['drivetrain'] };
    case 'brake_tier':
      return { brake_tier: Number(value) };
    case 'compound':
      return { compound: value as Fixed['compound'] };
    case 'width':
      return { width: value as Fixed['width'] };
  }
}

/** Whether a design made this discrete choice. */
export function hasChoice(d: Design, group: keyof typeof CHOICES, value: string): boolean {
  return satisfies(d, choiceFixed(group, value));
}

/** Coordinate-search polish of `start` on `tracks`, with `fixed` held. */
async function polishOn(
  ev: Evaluator,
  rs: Ruleset,
  tracks: readonly TrackRef[],
  start: Scored,
  fixed: Fixed,
  steps: readonly number[],
): Promise<{ best: Scored; passes: number }> {
  const seen = new Set<string>([keyOf(start.design)]);
  const evalNew = async (ds: Design[]): Promise<Scored[]> => {
    const s = await ev.score(ds, tracks);
    return ds.map((design, i) => ({ design, total_s: s[i]?.total_s ?? Infinity }));
  };
  const r = await polish(start, rs, fixed, seen, evalNew, steps);
  return { best: r.best, passes: r.passes };
}

/** A design changed to satisfy `fixed`, kept legal (wings refit, then repaired), or null. */
export function adapt(d: Design, fixed: Fixed, rs: Ruleset): Design | null {
  const x = applyFixed(structuredClone(performanceOnly(d)), fixed);
  if (isLegal(x, rs)) return x;
  const fit = fitWings(x, rs);
  if (fit && isLegal(fit, rs) && satisfies(fit, fixed)) return fit;
  return repair(x, new Rng(1), rs, fixed);
}

/**
 * How easy the reference is to improve: the best single-parameter edit of it on the public
 * tracks (every neighbour at the largest polish step, as an upper bound on one edit), a second
 * greedy edit on top, and a cheap edit of the kind an agent tries first (shortest and narrowest
 * chassis, soft and wide tires, wings cut to the budget).
 */
async function referenceEdits(
  ev: Evaluator,
  rs: Ruleset,
  pub: readonly TrackRef[],
  all: readonly TrackRef[],
): Promise<EditRow[]> {
  const step = DEFAULT_CONFIG.polishSteps[0] as number;
  const rows: EditRow[] = [];
  const pubTotal = async (ds: Design[]): Promise<number[]> =>
    (await ev.score(ds, pub)).map((s) => s.total_s);
  const protoTotal = async (d: Design): Promise<number> =>
    ((await ev.score([d], all))[0] as { total_s: number }).total_s;
  let cur = REFERENCE_DESIGN;
  let tests = 0;
  for (const k of [1, 2]) {
    const ns = neighbours(cur, step, rs);
    const ts = await pubTotal(ns);
    tests += ns.length * pub.length;
    let bi = 0;
    ts.forEach((t, i) => {
      if (t < (ts[bi] as number)) bi = i;
    });
    cur = ns[bi] as Design;
    rows.push({
      name: k === 1 ? 'best single edit' : 'best second edit',
      design: cur,
      public_total_s: ts[bi] as number,
      protocol_total_s: await protoTotal(cur),
      tests,
    });
  }
  const [wlo] = range(rs, 'wheelbase_m');
  const [tlo] = range(rs, 'track_width_m');
  const cheap = structuredClone(REFERENCE_DESIGN);
  cheap.chassis.wheelbase_m = wlo;
  cheap.chassis.track_width_m = tlo;
  cheap.tires = { compound: 'soft', width: 'wide' };
  const fitted = isLegal(cheap, rs) ? cheap : fitWings(cheap, rs);
  if (fitted && isLegal(fitted, rs)) {
    rows.push({
      name: 'shortest, narrowest, soft and wide',
      design: fitted,
      public_total_s: ((await pubTotal([fitted]))[0] as number) ?? NaN,
      protocol_total_s: await protoTotal(fitted),
      tests: pub.length,
    });
  }
  return rows;
}

/**
 * The design if it is legal; if a change put it over the budget, the same
 * design with its wings cut in proportion just far enough to fit. Null if
 * even no wings would not fit.
 */
export function underCap(d: Design, rs: Ruleset): Design | null {
  if (isLegal(d, rs)) return d;
  const cut = fitWings(d, rs);
  return cut && isLegal(cut, rs) ? cut : null;
}
