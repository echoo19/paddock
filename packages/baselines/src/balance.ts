/**
 * Every heavy search behind the balance report and the baselines, run with
 * fixed seeds and written to data/balance.json. The unit tests never run
 * this; `pnpm --filter @paddock/baselines balance` regenerates it.
 */
import type { Design, Ruleset, SimEngine } from '@paddock/shared';
import { boundsCheck, compare, percentile } from './analysis.js';
import type { Evaluator } from './harness.js';
import { optimizeLimited, optimizeUnlimited, type UnlimitedResult } from './optimizer.js';
import { contentHash, TT, type TrackRef } from './protocol.js';
import { REFERENCE_DESIGN, REFERENCE_NOTES } from './reference.js';
import type { RunResult } from './run.js';
import { randomDesigns } from './sampler.js';
import { sensitivity, type SweepRow } from './sensitivity.js';
import { archetypeStudy, type StudyRow } from './study.js';
import { designCost, designMass } from './space.js';

/** Every seed the balance data depends on. */
export const SEEDS = {
  optimizer: { tight: 101, mixed: 102, fast: 103, public: 104, protocol: 105 },
  limited: 201,
  random: 301,
} as const;

export const RANDOM_SAMPLE = 1000;
export const LIMITED_BUDGET = 20;
/** Lap counts for the wear table: the protocol's, and a race distance. */
export const WEAR_LAPS = [TT.laps, 10, 20] as const;

export type Objective = keyof typeof SEEDS.optimizer;

export interface TrackScore {
  track_id: string;
  held_out: boolean;
  scored_s: number;
  status: RunResult['status'];
}

export interface Winner {
  objective: Objective;
  seed: number;
  design: Design;
  cost: number;
  mass_kg: number;
  total_s: number;
  generations: number;
  designs_evaluated: number;
  polish_passes: number;
  restart_bests: number[];
  /** Designs injected into the merged population (other objectives' winners). */
  injected: Objective[];
  /** Scored times of this design on all eight protocol tracks. */
  protocol: TrackScore[];
}

export interface BalanceData {
  format: 'paddock-balance-1';
  sim_version: string;
  ruleset_id: string;
  ruleset_hash: string;
  protocol: {
    laps: number;
    seed: number;
    tracks: { id: string; kind: string; held_out: boolean; hash: string }[];
  };
  seeds: typeof SEEDS;
  winners: Record<Objective, Winner>;
  tight_vs_fast: ReturnType<typeof compare>;
  bounds: ReturnType<typeof boundsCheck>;
  limited: {
    seed: number;
    budget: number;
    best: Design;
    public_total_s: number;
    runs: { design: Design; track_id: string; laps: number; seed: number; result: RunResult }[];
  };
  random: {
    seed: number;
    sample_size: number;
    mean_s: number;
    chosen_index: number;
    chosen_design: Design;
    chosen_score_s: number;
    dnf_runs: number;
    spread: { track_id: string; p5: number; p50: number; p95: number; spread_pct: number }[];
    totals: { p5: number; p50: number; p95: number; min: number; max: number };
  };
  reference: { design: Design; notes: string; cost: number; mass_kg: number };
  sensitivity: { base: Design; rows: SweepRow[] };
  baselines: Record<'reference' | 'random' | 'optimizer_20' | 'optimizer_unlimited', TrackScore[]>;
  wear: {
    design: string;
    compound: string;
    track_id: string;
    laps: number;
    total_s: number;
    status: RunResult['status'];
    tire_wear: number;
    lap_times_s: number[];
  }[];
  archetypes: StudyRow[];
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

export async function runBalance(
  ev: Evaluator,
  rs: Ruleset,
  sim: SimEngine,
  protocolTracks: readonly TrackRef[],
  log: (m: string) => void,
): Promise<BalanceData> {
  const pub = protocolTracks.filter((t) => !t.heldOut);
  const byKind = (k: string): TrackRef[] => pub.filter((t) => t.kind === k);
  const objectives: Record<Objective, TrackRef[]> = {
    tight: byKind('tight'),
    mixed: byKind('mixed'),
    fast: byKind('fast'),
    public: pub,
    protocol: [...protocolTracks],
  };
  const scoreProtocol = async (d: Design): Promise<TrackScore[]> => {
    const [s] = await ev.score([d], protocolTracks);
    if (!s) throw new Error('no score');
    return protocolScores(s, protocolTracks);
  };

  const winners = {} as Record<Objective, Winner>;
  for (const objective of Object.keys(objectives) as Objective[]) {
    const seed = SEEDS.optimizer[objective];
    log(`optimizer: ${objective} (seed ${seed})`);
    // Multi-track searches also start from the winners found so far.
    const injectFrom =
      objective === 'public' || objective === 'protocol'
        ? (Object.keys(winners) as Objective[])
        : [];
    const inject = injectFrom.map((o) => winners[o].design);
    const r: UnlimitedResult = await optimizeUnlimited({
      evaluator: ev,
      ruleset: rs,
      tracks: objectives[objective],
      seed,
      log,
      inject,
    });
    winners[objective] = {
      objective,
      seed,
      design: r.best,
      cost: designCost(r.best, rs).total,
      mass_kg: designMass(r.best, rs),
      total_s: r.total_s,
      generations: r.generations,
      designs_evaluated: r.designsEvaluated,
      polish_passes: r.polishPasses,
      restart_bests: r.restartBests,
      injected: injectFrom,
      protocol: await scoreProtocol(r.best),
    };
  }

  log(`limited optimizer (seed ${SEEDS.limited}, ${LIMITED_BUDGET} runs)`);
  const lim = await optimizeLimited({
    evaluator: ev,
    ruleset: rs,
    tracks: pub,
    seed: SEEDS.limited,
    budget: LIMITED_BUDGET,
  });

  log(`random sample: ${RANDOM_SAMPLE} designs (seed ${SEEDS.random})`);
  const sample = randomDesigns(SEEDS.random, RANDOM_SAMPLE, rs);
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

  log('sensitivity sweep');
  const sens = await sensitivity(ev, REFERENCE_DESIGN, rs, pub);

  log('wear table');
  const wear: BalanceData['wear'] = [];
  const wearCars: [string, Design][] = [
    ['reference', REFERENCE_DESIGN],
    ['public winner', winners.public.design],
  ];
  for (const [name, car] of wearCars) {
    for (const compound of ['soft', 'medium', 'hard'] as const) {
      const d = structuredClone(car);
      d.tires.compound = compound;
      for (const laps of WEAR_LAPS) {
        const res = await ev.run(pub.map((track) => ({ design: d, track, laps, seed: TT.seed })));
        res.forEach((r, i) =>
          wear.push({
            design: name,
            compound,
            track_id: pub[i]?.id as string,
            laps,
            total_s: r.total_time_s,
            status: r.status,
            tire_wear: r.tire_wear,
            lap_times_s: r.lap_times_s,
          }),
        );
      }
    }
  }

  log('archetype study');
  const archetypes = await archetypeStudy(
    ev,
    rs,
    [{ name: 'public', tracks: pub }],
    [3, 4, 5].flatMap((engine_tier) =>
      (['FWD', 'RWD', 'AWD'] as const).map((drivetrain) => ({ engine_tier, drivetrain })),
    ),
    undefined,
    log,
  );

  const perTrack = [winners.tight.design, winners.mixed.design, winners.fast.design];
  const data: BalanceData = {
    format: 'paddock-balance-1',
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
    winners,
    tight_vs_fast: compare(winners.tight.design, winners.fast.design, rs),
    bounds: boundsCheck([...perTrack, winners.public.design, winners.protocol.design], rs),
    limited: {
      seed: SEEDS.limited,
      budget: LIMITED_BUDGET,
      best: lim.best,
      public_total_s: lim.total_s,
      runs: lim.runs.map((r) => ({
        design: r.design,
        track_id: r.track.id,
        laps: TT.laps,
        seed: TT.seed,
        result: r.result,
      })),
    },
    random: {
      seed: SEEDS.random,
      sample_size: RANDOM_SAMPLE,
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
    },
    reference: {
      design: REFERENCE_DESIGN,
      notes: REFERENCE_NOTES,
      cost: designCost(REFERENCE_DESIGN, rs).total,
      mass_kg: designMass(REFERENCE_DESIGN, rs),
    },
    sensitivity: { base: REFERENCE_DESIGN, rows: sens },
    baselines: {
      reference: await scoreProtocol(REFERENCE_DESIGN),
      random: await scoreProtocol(sample[chosen] as Design),
      optimizer_20: await scoreProtocol(lim.best),
      optimizer_unlimited: winners.protocol.protocol,
    },
    wear,
    archetypes,
  };
  return data;
}
