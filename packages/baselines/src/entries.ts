// The four baseline entries, a pure function of data/balance.json.
import type { Design, Entry } from '@gt3/shared';
import type { BalanceData, TrackScore } from './balance.js';

export type Role = NonNullable<Entry['baseline']>;
export const ROLES: readonly Role[] = [
  'reference',
  'random',
  'optimizer_20',
  'optimizer_unlimited',
];

/** Fixed, so the baselines regenerate byte for byte. */
export const BASELINE_TIME = '2026-11-24T00:00:00Z';

const AGENT = { model: 'baseline', harness: 'gt3-baselines', verified: false as const };

const COSMETIC: Record<Role, NonNullable<Design['cosmetic']>> = {
  reference: {
    name: 'Reference',
    body_style: 'coupe',
    primary_color: '#22d3ee',
    secondary_color: '#0f172a',
    accent_color: '#f472b6',
    number: 1,
  },
  random: {
    name: 'Random',
    body_style: 'fastback',
    primary_color: '#a3a3a3',
    secondary_color: '#262626',
    accent_color: '#facc15',
    number: 0,
  },
  optimizer_20: {
    name: 'Optimizer 20',
    body_style: 'wedge',
    primary_color: '#84cc16',
    secondary_color: '#1a2e05',
    accent_color: '#f97316',
    number: 20,
  },
  optimizer_unlimited: {
    name: 'Optimizer Unlimited',
    body_style: 'endurance',
    primary_color: '#e11d48',
    secondary_color: '#1c1917',
    accent_color: '#fde047',
    number: 99,
  },
};

const NAMES: Record<Role, string> = {
  reference: 'Reference',
  random: 'Random',
  optimizer_20: 'Optimizer 20',
  optimizer_unlimited: 'Optimizer Unlimited',
};

function at(seconds: number): string {
  return new Date(Date.parse(BASELINE_TIME) + seconds * 1000).toISOString().replace('.000Z', 'Z');
}

function withCosmetic(d: Design, role: Role): Design {
  const { cosmetic: _c, ...rest } = structuredClone(d);
  return { ...rest, cosmetic: { ...COSMETIC[role] } };
}

function total(scores: readonly TrackScore[]): number {
  return Math.round(scores.reduce((s, t) => s + t.scored_s, 0) * 1000) / 1000;
}

export function buildEntries(data: BalanceData): Record<Role, Entry> {
  const base = (role: Role, design: Design, notes: string): Entry => ({
    format: 'gt3-entry-1',
    id: `baseline-${role.replace('_', '-')}`,
    name: NAMES[role],
    kind: 'baseline',
    baseline: role,
    agent: { ...AGENT },
    mode: 'free_play',
    design: withCosmetic(design, role),
    notes,
    ruleset: data.ruleset_id,
    sim_version: data.sim_version,
    created_at: BASELINE_TIME,
    submitted_at: BASELINE_TIME,
    build_history: [],
  });
  const s = data.baselines;
  const where = `ruleset ${data.ruleset_id} (content ${data.ruleset_hash.slice(0, 12)}), simulator ${data.sim_version}`;

  const reference = base(
    'reference',
    data.reference.design,
    `${data.reference.notes}\n\nProtocol time-trial score ${total(s.reference).toFixed(3)} s ` +
      `(3 public + 5 held-out tracks, 3 laps, seed ${data.protocol.seed}) under ${where}. ` +
      `Cost ${data.reference.cost.toFixed(1)} of 100 points, mass ${data.reference.mass_kg.toFixed(1)} kg.`,
  );

  const r = data.random;
  const random = base(
    'random',
    r.chosen_design,
    `The average of random valid designs. ${r.sample_size} designs were drawn from the documented ` +
      `prior over the legal space (seed ${r.seed}): every chassis, aero and brake number uniform in its ` +
      `range, every discrete choice uniform, gear count uniform, and the gearing drawn as overall ratios ` +
      `(top gear log-uniform in ${r.prior.top[0]}-${r.prior.top[1]} with probability ${r.prior.plausible}, ` +
      `otherwise anywhere in the legal range; first gear ${r.prior.spread[0]}-${r.prior.spread[1]} times ` +
      `the top; gears between spaced geometrically with jitter), over-budget or underweight designs ` +
      `redrawn, and scored on the protocol time trial. Their mean score is ${r.mean_s.toFixed(3)} s. ` +
      `This entry is sample #${r.chosen_index}, the sampled design whose score ` +
      `(${r.chosen_score_s.toFixed(3)} s) is closest to that mean. Under ${where}.`,
  );

  const lim = data.limited.seeds.find((x) => x.seed === data.limited.median_seed);
  if (!lim) throw new Error('the median 20-run seed is missing');
  const history: Entry['build_history'] = [
    { seq: 1, at: at(0), tool: 'begin_session', ok: true },
    ...lim.runs.map((run, i) => ({
      seq: i + 2,
      at: at(i + 1),
      tool: 'run_test',
      ok: true,
      design: run.design,
      track_id: run.track_id,
      laps: run.laps,
      seed: run.seed,
      result: {
        status: run.result.status,
        total_time_s: run.result.total_time_s,
        ...(run.result.best_lap_s !== undefined ? { best_lap_s: run.result.best_lap_s } : {}),
        lap_times_s: run.result.lap_times_s,
        top_speed_kph: run.result.top_speed_kph,
      },
    })),
  ];
  const submitAt = at(history.length);
  const others = data.limited.seeds
    .map((x) => `${x.seed}: ${x.protocol_total_s.toFixed(3)} s`)
    .join(', ');
  const opt20: Entry = {
    ...base(
      'optimizer_20',
      lim.best,
      `The evolutionary search under the agent's rules: benchmark mode, exactly ${data.limited.budget} ` +
        `test runs on the public tracks (one run = one design on one track, ${data.protocol.laps} laps, ` +
        `the scoring seed). It screens random designs on the mixed track, completes the best two on every ` +
        `public track, and spends the rest on (1 + 1) mutations of the best complete design, each run on ` +
        `every public track, so every decision uses complete public results. Every test it ran is in the ` +
        `build history, in order. Five seeds were run (protocol scores ${others}); this is the median, ` +
        `seed ${lim.seed}. Public total ${lim.public_total_s.toFixed(3)} s; protocol score ` +
        `${total(s.optimizer_20).toFixed(3)} s. Under ${where}.`,
    ),
    mode: 'benchmark',
    test_runs_used: lim.runs.length,
    test_budget: data.limited.budget,
    submitted_at: submitAt,
    build_history: [
      ...history,
      {
        seq: history.length + 1,
        at: submitAt,
        tool: 'submit_entry',
        ok: true,
        design: withCosmetic(lim.best, 'optimizer_20'),
      },
    ],
  };

  const w = data.winners.protocol;
  const search = data.searches.protocol;
  const unlimited = base(
    'optimizer_unlimited',
    w.design,
    `The evolutionary search run to convergence on the full protocol score (3 public + 5 held-out ` +
      `tracks), the near-optimal ceiling that defines 100% gap closed. The protocol search (seed ` +
      `${search.seed}; ${search.generations} generations, ${search.designs_evaluated} designs) and the ` +
      `searches on every other objective, the archetypes and the constrained choice searches were ` +
      `pooled and cross-scored on all eight tracks; this car is the best in the pool for the protocol ` +
      `score after a coordinate-search polish (from ${w.from}, ${w.polish_passes} passes). Protocol ` +
      `score ${total(s.optimizer_unlimited).toFixed(3)} s. Under ${where}.`,
  );
  return { reference, random, optimizer_20: opt20, optimizer_unlimited: unlimited };
}

export function entryText(e: Entry): string {
  return JSON.stringify(e, null, 2) + '\n';
}
