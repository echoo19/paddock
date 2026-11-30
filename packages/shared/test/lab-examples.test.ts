/**
 * schemas/examples/README-lab.md: the lab examples' figures, worked out by hand there, must be what the
 * rule functions give; and the lab's limits, parameter count, prompt and ranking rules.
 */
import { describe, expect, it } from 'vitest';
import {
  checkLabConfig,
  compareLabRows,
  LAB_ALWAYS_IN,
  LAB_INPUT_GROUPS,
  labConfigWords,
  labCost,
  labFiguresCurrent,
  labGapPct,
  labLapDeficit,
  labLayers,
  labPairFigures,
  labParameters,
  labPrompt,
  labRanks,
  labRowsTie,
  labScoredFigures,
  labSummary,
  labTools,
  medianOf,
  mergedPractice,
  DRIVER_TOOLS,
  type LabRun,
  type LabSession,
  type LabSummary,
  type LabTrainConfig,
  type ShowcaseLab,
  type ShowcaseLabEntry,
} from '../src/index.js';
import { readJson } from './helpers.js';

const lab = readJson('schemas', 'examples', 'lab-session.example.json') as LabSession;
const quiet = readJson('schemas', 'examples', 'lab-session.not-submitted.json') as LabSession;
const index = readJson('schemas', 'examples', 'showcase-lab.example.json') as ShowcaseLab;
const refDoc = readJson(
  'schemas',
  'examples',
  'showcase-lab-entry.reference.json',
) as ShowcaseLabEntry;
const config = readJson('schemas', 'examples', 'lab-train-config.example.json') as LabTrainConfig;
const PUBLIC = ['copper-quay', 'hollow-ridge', 'long-reach'];

describe('the lab example, scored by hand', () => {
  const score = lab.score!;
  it('has every gap as the rule gives it', () => {
    for (const r of score.runs) expect(labGapPct(r.kind, r.network, r.standard)).toBe(r.gap_pct);
    for (const p of lab.practices) expect(labGapPct(p.kind, p.network, p.standard)).toBe(p.gap_pct);
  });

  it('has the summaries the rule gives, per set and per track', () => {
    expect(labSummary(score.runs.filter((r) => r.set === 'scoring'))).toEqual(score.scoring);
    expect(labSummary(score.runs.filter((r) => r.set === 'public'))).toEqual(score.public);
    for (const t of score.tracks)
      expect(
        labSummary(score.runs.filter((r) => r.set === t.set && r.track_id === t.track_id)),
      ).toEqual(t.summary);
    expect(score.scoring).toMatchObject({
      races_finished: 1,
      median_solo_gap_pct: 0.458,
      median_race_gap_pct: 1.053,
    });
    expect(score.public).toMatchObject({
      median_solo_gap_pct: -0.053,
      solo_gap_count: 2,
      median_race_gap_pct: 2.585,
      race_gap_count: 1,
      races_unequal_distance: 1,
      races_finished: 2,
    });
    expect(score.scoring).toMatchObject({
      excursions: 1,
      excursions_solo: 1,
      excursions_race: 0,
      solo_gap_count: 2,
      race_gap_count: 1,
      races_unequal_distance: 0,
    });
  });

  it('gives a race finished a lap down no gap, and keeps its lap deficit', () => {
    const lapped = score.runs.find(
      (r) => r.set === 'public' && r.design_id === 'score-02' && r.kind === 'race',
    );
    expect(lapped).toMatchObject({ gap_pct: null, lap_deficit: 1 });
    expect(lapped?.network).toMatchObject({ status: 'finished', laps_completed: 4 });
    expect(lapped?.standard).toMatchObject({ status: 'finished', laps_completed: 5 });
    for (const r of score.runs) expect(r.lap_deficit).toBe(labLapDeficit(r.network, r.standard));
    // The retired car's pair has none.
    const retired = score.runs.find((r) => r.network.status === 'dnf');
    expect(retired?.lap_deficit).toBeNull();
  });

  it('is every figure worked out again from its runs alone', () => {
    expect(labScoredFigures(score)).toEqual(score);
    // A score of earlier rules (no lap deficits, no counts) comes back as the current one.
    const old = {
      ...score,
      figures_version: undefined,
      runs: score.runs.map(({ lap_deficit: _l, ...r }) => ({ ...r, gap_pct: 0.483 })),
    };
    expect(labFiguresCurrent(old)).toBe(false);
    expect(labScoredFigures(old)).toEqual(score);
  });

  it('says what the opening copy may: the labs, the submissions, the shared budget, the set’s size', () => {
    expect(index.labs).toEqual({ total: 2, submitted: 1 });
    expect(lab.budget.laps).toBe(quiet.budget.laps);
    expect(index).toMatchObject({ budgets_equal: true, budget_laps: 4000, practice_budget: 20 });
    expect(index.leaderboard.map((r) => r.budget_laps)).toEqual([null, 4000, 4000]);
    expect(index.scoring_set.size).toEqual({ designs: 2, tracks: 1, solo_runs: 2, races: 2 });
    const entry = index.leaderboard.find((r) => r.lab_id === lab.lab_id);
    expect(entry?.gap_counts).toEqual({
      scoring: { solo: 2, race: 1 },
      public: { solo: 2, race: 1 },
    });
  });

  it('has the budget charged and refunded as worked out', () => {
    expect(lab.jobs.map((j) => labCost(j.config))).toEqual([16, 128]);
    expect(lab.jobs.map((j) => j.laps_charged)).toEqual([16, 128]);
    const used = lab.jobs.reduce((a, j) => a + (j.refunded ? 0 : j.laps_charged), 0);
    expect(lab.budget).toEqual({ laps: 4000, used, left: 4000 - used });
    expect(quiet.budget.used).toBe(0);
    expect(quiet.jobs[0]).toMatchObject({ state: 'stopped', refunded: true });
  });

  it('has the parameter counts worked out', () => {
    const net = lab.jobs[1]!.result!.network;
    expect(labParameters(net.hidden, net.inputs)).toBe(2243);
    expect(net.parameters).toBe(2243);
    expect(labParameters(lab.jobs[0]!.config.hidden, lab.jobs[0]!.config.inputs)).toBe(443);
    expect(
      labParameters(
        [64, 32],
        LAB_INPUT_GROUPS.map((g) => g.group),
      ),
    ).toBe(7235);
    expect(refDoc.network?.parameters).toBe(7235);
    expect(refDoc.layers).toEqual(
      labLayers(
        [64, 32],
        LAB_INPUT_GROUPS.map((g) => g.group),
      ),
    );
  });

  it('ranks the leaderboard as the rule does', () => {
    const scored = index.leaderboard.filter((r) => r.scoring !== null);
    const sorted = [...scored].sort((a, b) =>
      compareLabRows(
        { scoring: a.scoring!, tie: a.lab_id ?? '~reference' },
        { scoring: b.scoring!, tie: b.lab_id ?? '~reference' },
      ),
    );
    expect(sorted).toEqual(scored);
    expect(index.leaderboard.map((r) => [r.kind, r.rank])).toEqual([
      ['reference', null],
      ['entry', 1],
      ['entry', null],
    ]);
    expect(index.leaderboard[1]?.scoring).toEqual(lab.score?.scoring);
    expect(index.leaderboard.map((r) => r.tied)).toEqual([false, false, false]);
  });
});

describe('the figures of a lapped race and of ties', () => {
  const run = (over: Partial<LabRun> = {}): LabRun => ({
    status: 'finished',
    position: 4,
    laps_completed: 5,
    total_time_s: 300,
    penalty_s: 0,
    laps_s: [60, 60, 60, 60, 60],
    best_lap_s: 60,
    crashes: { contact: 0, spin: 0, off_track: 0, penalty: 0, retired: 0 },
    replay_hash: '0'.repeat(64),
    ...over,
  });

  it('compares a race only over the same distance, either car lapped', () => {
    const std = run({ total_time_s: 290 });
    expect(labGapPct('race', run(), std)).toBe(3.448);
    // The network a lap down, classified at its next crossing: "finished", 4 laps, a shorter time.
    const lapped = run({ laps_completed: 4, total_time_s: 280 });
    expect(labGapPct('race', lapped, std)).toBeNull();
    expect(labLapDeficit(lapped, std)).toBe(1);
    // The standard driver lapped instead.
    expect(labGapPct('race', run(), run({ laps_completed: 4, total_time_s: 250 }))).toBeNull();
    expect(labLapDeficit(run(), run({ laps_completed: 4 }))).toBe(-1);
    expect(labLapDeficit(run({ status: 'dnf', laps_completed: 2 }), std)).toBeNull();
    // Solo is lap against lap: the same rule as before.
    expect(labGapPct('solo', run({ best_lap_s: 61 }), run({ best_lap_s: 60 }))).toBe(1.667);
  });

  it('leaves unequal-distance races out of the median race gap and counts them apart', () => {
    const std = run({ total_time_s: 300 });
    const pair = (network: LabRun, kind: 'solo' | 'race' = 'race') => ({
      kind,
      network,
      standard: std,
      ...labPairFigures(kind, network, std),
    });
    const s = labSummary([
      pair(run({ total_time_s: 303 })), // +1 %
      pair(run({ total_time_s: 306 })), // +2 %
      pair(run({ laps_completed: 4, total_time_s: 240 })), // lapped: would read -20 %
      pair(run({ status: 'dnf', laps_completed: 1 })),
      pair(run({ crashes: { contact: 0, spin: 0, off_track: 2, penalty: 0, retired: 0 } }), 'solo'),
      pair(run({ crashes: { contact: 1, spin: 0, off_track: 3, penalty: 0, retired: 0 } })),
    ]);
    expect(s).toMatchObject({
      races: 5,
      races_finished: 4,
      median_race_gap_pct: 1,
      race_gap_count: 3,
      races_unequal_distance: 1,
      solo_gap_count: 1,
      median_solo_gap_pct: 0,
      excursions: 5,
      excursions_solo: 2,
      excursions_race: 3,
    });
  });

  it('gives tied entries one rank, the next skipping, and the reference row none', () => {
    const sum = (races_finished: number, median_race_gap_pct: number | null) =>
      ({ races_finished, median_race_gap_pct }) as LabSummary;
    const rows = [
      { entry: true, scoring: sum(5, 1.2) },
      { entry: false, scoring: sum(3, null) },
      { entry: true, scoring: sum(3, null) },
      { entry: true, scoring: sum(3, null) },
      { entry: true, scoring: sum(0, null) },
    ];
    expect(labRanks(rows)).toEqual([
      { rank: 1, tied: false },
      { rank: null, tied: false },
      { rank: 2, tied: true },
      { rank: 2, tied: true },
      { rank: 4, tied: false },
    ]);
    expect(labRowsTie(rows[2]!, rows[3]!)).toBe(true);
    expect(labRowsTie(rows[0]!, rows[2]!)).toBe(false);
    expect(
      labRanks([
        { entry: true, scoring: sum(2, 0.5) },
        { entry: true, scoring: sum(2, 0.6) },
      ]),
    ).toEqual([
      { rank: 1, tied: false },
      { rank: 2, tied: false },
    ]);
  });
});

describe('the limits', () => {
  it('counts 78 inputs over every group, as the committed network reads', () => {
    expect(
      LAB_ALWAYS_IN.reduce((a, g) => a + g.units, 0) +
        LAB_INPUT_GROUPS.reduce((a, g) => a + g.units, 0),
    ).toBe(78);
  });

  it('accepts the example and refuses each limit at both ends, naming the setting', () => {
    expect(checkLabConfig(config, PUBLIC)).toMatchObject({ ok: true, cost: 128, parameters: 2243 });
    const bad: [Partial<LabTrainConfig> | Record<string, unknown>, string][] = [
      [{ hidden: [] }, '/hidden'],
      [{ hidden: [3] }, '/hidden/0'],
      [{ hidden: [64, 65] }, '/hidden/1'],
      [{ iterations: 0 }, '/iterations'],
      [{ iterations: 21 }, '/iterations'],
      [{ runs: 3 }, '/runs'],
      [{ runs: 65 }, '/runs'],
      [{ laps: 0 }, '/laps'],
      [{ laps: 4 }, '/laps'],
      [{ seed: 1.5 }, '/seed'],
      [{ race_share: 2 }, '/race_share'],
      [{ race_cars: { min: 2, max: 1 } }, '/race_cars/min'],
      [
        { training_cars: { reference: true, baselines: true, random_designs: -1 } },
        '/training_cars/random_designs',
      ],
      [
        { training_cars: { reference: false, baselines: false, random_designs: 0 } },
        '/training_cars',
      ],
      [{ tracks: { public: ['copper-quay', 'copper-quay'], generated: 0 } }, '/tracks/public'],
      [{ tracks: { public: ['mars'], generated: 0 } }, '/tracks/public/0'],
      [{ inputs: ['line', 'line'] }, '/inputs'],
      [{ manners: { push: 0, balanced: 0, save_tires: 0, defend: 0 } }, '/manners'],
      [{ extra: 1 }, '/extra'],
      [
        { training_cars: { reference: true, baselines: true, random_designs: 0, redraw: true } },
        '/training_cars/redraw',
      ],
    ];
    for (const [over, setting] of bad) {
      const r = checkLabConfig({ ...config, ...over }, PUBLIC);
      expect(r.ok, JSON.stringify(over)).toBe(false);
      if (!r.ok) expect(r.setting, JSON.stringify(over)).toBe(setting);
    }
    const { seed: _s, ...noSeed } = config;
    const r = checkLabConfig(noSeed, PUBLIC);
    expect(r.ok ? '' : r.setting).toBe('/seed');
  });

  it('keeps every legal shape under the 10,000-parameter cap', () => {
    // Two layers of 64 over every input group is the largest legal network.
    expect(
      labParameters(
        [64, 64],
        LAB_INPUT_GROUPS.map((g) => g.group),
      ),
    ).toBe(9411);
  });

  it('describes a configuration in words', () => {
    const w = labConfigWords(config);
    expect(w[0]).toBe(
      'Network: 32 x 16 hidden units over car_dynamics, line, profile, landmarks, tires (2243 parameters)',
    );
    expect(w[1]).toBe('DAgger: 4 iterations of 16 runs of 2 laps (128 training laps)');
  });

  it('says every run is solo when the race share is 0, and the races otherwise', () => {
    const runs = (over: Partial<LabTrainConfig>) =>
      labConfigWords({ ...config, ...over }).find((l) => l.startsWith('Runs: '));
    expect(runs({ race_share: 0 })).toBe('Runs: every run solo; noise on, kicks on');
    expect(runs({ race_share: 0.25, race_cars: { min: 2, max: 2 } })).toBe(
      'Runs: 25% races with 2 other cars; noise on, kicks on',
    );
    expect(runs({ race_share: 1, noise: false, kicks: false })).toBe(
      'Runs: 100% races with 1 to 3 other cars; noise off, kicks off',
    );
  });
});

describe('the prompt and the tools', () => {
  it('names the tools, limits, budget, practices and deadline, and no scoring set', () => {
    const text = labPrompt('abcdef-ghijkm-npqrst-uvwxyz23', {
      budget_laps: 4000,
      practice: 20,
      deadline_s: 10800,
    });
    for (const t of labTools()) expect(text).toContain(t.name);
    expect(text).toContain('4,000 training laps');
    expect(text).toContain('20 practices');
    expect(text).toContain('180 minutes');
    expect(text).toContain('abcdef-ghijkm-npqrst-uvwxyz23');
    for (const g of LAB_INPUT_GROUPS) expect(text).toContain(g.group);
    expect(text).not.toMatch(
      /scoring set|score-\d|gen-1-|ten designs|three tracks|other lab|other entr|leaderboard/i,
    );
  });

  it('lists one practice for a caller that has not said who it is', () => {
    const merged = mergedPractice(DRIVER_TOOLS.find((t) => t.name === 'practice')!);
    expect(Object.keys(merged.inputSchema.properties).sort()).toEqual(
      ['commands', 'design', 'driver_code', 'job_id', 'kind', 'lab_code', 'track_id'].sort(),
    );
    expect(merged.inputSchema.required).toEqual([]);
  });

  it('takes the median of an even count as the mean of the middle two', () => {
    expect(medianOf([])).toBeNull();
    expect(medianOf([3, 1, 2])).toBe(2);
    expect(medianOf([4, 1, 3, 2])).toBe(2.5);
  });
});
