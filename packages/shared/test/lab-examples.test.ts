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
  labGapPct,
  labLayers,
  labParameters,
  labPrompt,
  labSummary,
  labTools,
  medianOf,
  mergedPractice,
  DRIVER_TOOLS,
  type LabSession,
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
    expect(score.public).toMatchObject({ median_solo_gap_pct: -0.053, median_race_gap_pct: 1.534 });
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
