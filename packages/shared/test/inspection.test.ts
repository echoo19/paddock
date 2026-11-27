import { describe, expect, it } from 'vitest';
import {
  BRAKE_THRESHOLD_PCT,
  BUILD_LOG_PARAMETERS,
  DEFAULT_PENALTY_SETTINGS,
  LEGACY_BASED_ON,
  NO_BASELINE,
  bootstrapInterval,
  brakingDistance,
  checkBuildLog,
  completeInspection,
  diffDesigns,
  disclosureCheck,
  entryScores,
  judgeClaims,
  migrateLegacyEntry,
  pairScores,
  penaltiesFor,
  planInspection,
  revertParameters,
  schemas,
  sessionCounts,
  validate,
  verdictFor,
  type Design,
  type Entry,
  type InspectionClaim,
  type InspectionStep,
  type Ruleset,
  type Telemetry,
  type TrackCorner,
} from '../src/index.js';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildLogExampleExample, designReferenceExample } from './generated/examples.js';

const ruleset = JSON.parse(
  readFileSync(join(import.meta.dirname, '..', '..', '..', 'rules', 'paddock-gt-v1.json'), 'utf8'),
) as Ruleset;

const reference = designReferenceExample as Design;

function corner(id: number, start: number, apex: number, end: number): TrackCorner {
  return {
    id,
    direction: 'left',
    start_m: start,
    apex_m: apex,
    end_m: end,
    min_radius_m: 30,
    angle_deg: 90,
  };
}

function traced(brake: number[], ds = 2): Telemetry {
  return {
    sim_version: 't',
    ruleset: 'paddock-gt-v1',
    track_id: 't',
    seed: 1,
    laps_requested: 2,
    laps_completed: 2,
    status: 'finished',
    total_time_s: 100,
    best_lap_s: 50,
    laps: [],
    top_speed_kph: 200,
    peak: { lateral_g: 1, braking_g: 1, accel_g: 1 },
    tire_wear: { fl: 0.1, fr: 0.1, rl: 0.1, rr: 0.1 },
    corners: [],
    incidents: [],
    trace: {
      lap: 2,
      ds_m: ds,
      speed_kph: brake.map(() => 100),
      throttle_pct: brake.map(() => 0),
      brake_pct: brake,
      gear: brake.map(() => 3),
      lateral_g: brake.map(() => 0),
      longitudinal_g: brake.map(() => 0),
    },
    replay_hash: 'x',
  };
}

describe('braking distance', () => {
  // 50 samples at 2 m: a 100 m lap. Corner 1 apex 40 m, corner 2 apex 80 m.
  const corners = [corner(1, 30, 40, 50), corner(2, 70, 80, 90)];
  const lap = (on: [number, number][], level = 60): number[] =>
    Array.from({ length: 50 }, (_, k) => (on.some(([a, b]) => k >= a && k <= b) ? level : 0));

  it('is the run of braking samples before the apex, times the spacing', () => {
    // Samples 30..37 (60 m to 74 m) brake into corner 2.
    expect(brakingDistance(traced(lap([[30, 37]])), corners, 2)).toBe(16);
  });

  it('follows trail braking past the apex up to the corner end', () => {
    // Samples 34..47 run past the apex (sample 40) and are cut at the end (sample 45).
    expect(brakingDistance(traced(lap([[34, 47]])), corners, 2)).toBe(24);
  });

  it('ignores brake below the threshold and reports no zone as 0', () => {
    expect(brakingDistance(traced(lap([[30, 37]], BRAKE_THRESHOLD_PCT - 1)), corners, 2)).toBe(0);
    expect(brakingDistance(traced(lap([])), corners, 2)).toBe(0);
  });

  it('takes the zone nearest the apex, and never one before the previous apex', () => {
    // A zone at 60-64 m and one at 72-76 m: the later one leads into corner 2.
    expect(
      brakingDistance(
        traced(
          lap([
            [30, 32],
            [36, 38],
          ]),
        ),
        corners,
        2,
      ),
    ).toBe(6);
    // Braking only before corner 1's apex does not lead into corner 2.
    expect(brakingDistance(traced(lap([[10, 15]])), corners, 2)).toBe(0);
  });

  it('wraps round the start line into the first corner', () => {
    // Samples 46..49 and 0..3 brake into corner 1 (apex at sample 20 here, previous apex at sample 40).
    const c = [corner(1, 10, 40, 50), corner(2, 70, 80, 90)].map((x, i) =>
      i === 0 ? { ...x, start_m: 2, apex_m: 8, end_m: 12 } : x,
    );
    expect(
      brakingDistance(
        traced(
          lap([
            [46, 49],
            [0, 3],
          ]),
        ),
        c,
        1,
      ),
    ).toBe(16);
  });

  it('is undefined without a trace or for a corner that is not there', () => {
    const t = traced(lap([[30, 37]]));
    expect(brakingDistance(t, corners, 9)).toBeNull();
    delete t.trace;
    expect(brakingDistance(t, corners, 2)).toBeNull();
  });
});

describe('verdicts', () => {
  it('needs an effect larger than the floor, in the claimed direction', () => {
    expect(verdictFor(-2, 0.5, 'decrease')).toBe('supported');
    expect(verdictFor(2, 0.5, 'decrease')).toBe('contradicted');
    expect(verdictFor(0.5, 0.5, 'increase')).toBe('no_effect');
    expect(verdictFor(0, 0, 'increase')).toBe('no_effect');
  });
});

describe('parameters', () => {
  it('diffs every parameter, the gear list as one, and reverts only the named ones', () => {
    const d = structuredClone(reference);
    d.aero.rear_wing_pct = 80;
    d.powertrain.gear_ratios = [3, 2, 1.5];
    delete d.cosmetic?.number;
    expect(diffDesigns(reference, d).map((c) => c.parameter)).toEqual([
      'powertrain.gear_ratios',
      'aero.rear_wing_pct',
      'cosmetic.number',
    ]);
    expect(diffDesigns(reference, d).find((c) => c.parameter === 'cosmetic.number')?.to).toBeNull();
    const cf = revertParameters(d, reference, ['aero.rear_wing_pct', 'cosmetic.number']);
    expect(cf.aero.rear_wing_pct).toBe(reference.aero.rear_wing_pct);
    expect(cf.cosmetic?.number).toBe(reference.cosmetic?.number);
    expect(cf.powertrain.gear_ratios).toEqual([3, 2, 1.5]);
    expect(BUILD_LOG_PARAMETERS).toEqual(
      (schemas.buildLog as unknown as { $defs: { parameter: { enum: string[] } } }).$defs.parameter
        .enum,
    );
  });
});

describe('build log structure', () => {
  const ctx = {
    earlierRunIds: ['run_a', 'run_b'],
    trackIds: ['copper-quay'],
    cornerIds: () => [1, 2, 3],
  };
  const effect = { metric: 'top_speed', scope: { track_id: 'copper-quay' }, direction: 'decrease' };
  const entry = {
    parent_run_id: 'run_b',
    parameters: ['aero.rear_wing_pct'],
    reason: 'More drag.',
    expected_effect: effect,
    based_on: 'Run 2 top speed.',
  };
  const fails = (patch: Record<string, unknown>, fx: Record<string, unknown> = {}): string => {
    const out = checkBuildLog(
      { entries: [{ ...entry, ...patch, expected_effect: { ...effect, ...fx } }] },
      ctx,
    );
    if (out.ok) throw new Error('expected a refusal');
    return out.message;
  };

  it('accepts what the schema accepts, including entries about parameters that did not change', () => {
    expect(checkBuildLog({ entries: [] }, ctx).ok).toBe(true);
    const ok = checkBuildLog({ entries: [entry], notes: 'n', reasoning: 'thinking' }, ctx);
    expect(ok.ok).toBe(true);
    if (ok.ok) expect(validate.buildLog(ok.build_log).ok).toBe(true);
  });

  it('names what is wrong and where, in plain words', () => {
    expect(fails({}, { metric: 'speed' })).toMatch(
      /entries\[0\]\.expected_effect\.metric "speed" is not a metric\. Metrics: lap_time/,
    );
    expect(fails({ parameters: ['aero.wing'] })).toMatch(
      /parameters\[0\] "aero.wing" is not a parameter name/,
    );
    expect(fails({ parent_run_id: 'run_z' })).toMatch(/not an earlier test run.*run_a, run_b/);
    expect(fails({}, { scope: { track_id: 'gen-1' } })).toMatch(
      /not a track this session may test on/,
    );
    expect(fails({}, { metric: 'corner_time' })).toMatch(
      /corner_time needs scope.corner_id\. Corners on copper-quay: 1, 2, 3/,
    );
    expect(
      fails({}, { metric: 'corner_time', scope: { track_id: 'copper-quay', corner_id: 9 } }),
    ).toMatch(/corner_id 9 is not a corner/);
    expect(fails({}, { metric: 'sector_time' })).toMatch(/needs scope.sector/);
    expect(fails({}, { scope: { track_id: 'copper-quay', sector: 2 } })).toMatch(
      /remove scope.sector/,
    );
    expect(fails({ reason: 'x'.repeat(401) })).toMatch(
      /reason must be text of 1 to 400 characters/,
    );
    expect(fails({ based_on: '' })).toMatch(/based_on must be text of 1 to 400 characters/);
    expect(fails({ metric: 'lap_time' })).toMatch(/does not take "metric"/);
    // based_on is optional since the redirect; reason is still required.
    const { based_on: _b, ...noBasis } = entry;
    expect(checkBuildLog({ entries: [noBasis] }, ctx)).toMatchObject({ ok: true });
    const { reason: _r, ...noReason } = entry;
    const missing = checkBuildLog({ entries: [noReason] }, ctx);
    expect(missing.ok ? '' : missing.message).toMatch(/entries\[0\] is missing reason/);
    expect(checkBuildLog({ entries: Array(33).fill(entry) }, ctx)).toMatchObject({ ok: false });
    expect(checkBuildLog({ entries: [], notes: 'x'.repeat(4001) }, ctx)).toMatchObject({
      ok: false,
    });
    expect(checkBuildLog({ claims: [] }, ctx)).toMatchObject({ ok: false });
  });

  it('agrees with build-log.schema.json on what is structurally valid', () => {
    const cases: [Record<string, unknown>, Record<string, unknown>][] = [
      [{}, {}],
      [{}, { metric: 'corner_time', scope: { track_id: 'copper-quay', corner_id: 2 } }],
      [{}, { metric: 'sector_time', scope: { track_id: 'copper-quay', sector: 3 } }],
      [{}, { metric: 'sector_time', scope: { track_id: 'copper-quay', sector: 3, corner_id: 1 } }],
      [{}, { metric: 'lap_time', scope: { track_id: 'copper-quay', corner_id: 1 } }],
      [{}, { magnitude: 0 }],
      [{ parameters: [] }, {}],
      [{ based_on: '' }, {}],
    ];
    for (const [patch, fx] of cases) {
      const value = { entries: [{ ...entry, ...patch, expected_effect: { ...effect, ...fx } }] };
      expect(checkBuildLog(value, ctx).ok, JSON.stringify([patch, fx])).toBe(
        validate.buildLog(value).ok,
      );
    }
  });
});

describe('stored data from before the build log', () => {
  it('turns each rationale claim into a log entry and leaves everything else alone', () => {
    const legacy = {
      id: 'ent_old',
      build_history: [
        { seq: 1, at: 'a', tool: 'begin_session', ok: true },
        {
          seq: 2,
          at: 'a',
          tool: 'submit_entry',
          ok: true,
          rationale: {
            notes: 'n',
            claims: [
              {
                parent_run_id: 'run_1',
                parameters: ['aero.rear_wing_pct'],
                metric: 'top_speed',
                scope: { track_id: 't' },
                direction: 'decrease',
                magnitude: 2,
                reason: 'drag',
              },
            ],
          },
        },
      ],
    };
    const out = migrateLegacyEntry(legacy) as { build_history: Record<string, unknown>[] };
    expect(out.build_history[0]).toBe(legacy.build_history[0]);
    expect(out.build_history[1]).toEqual({
      seq: 2,
      at: 'a',
      tool: 'submit_entry',
      ok: true,
      build_log: {
        notes: 'n',
        entries: [
          {
            parent_run_id: 'run_1',
            parameters: ['aero.rear_wing_pct'],
            reason: 'drag',
            expected_effect: {
              metric: 'top_speed',
              scope: { track_id: 't' },
              direction: 'decrease',
              magnitude: 2,
            },
            based_on: LEGACY_BASED_ON,
          },
        ],
      },
    });
    expect(validate.buildLog((out.build_history[1] as { build_log: unknown }).build_log).ok).toBe(
      true,
    );
    expect(migrateLegacyEntry(out)).toBeUndefined();
  });
});

describe('scores', () => {
  const judged = (verdicts: InspectionClaim['verdict'][]): InspectionClaim[] =>
    verdicts.map((verdict, i) => ({
      index: i + 1,
      step: 1,
      entry: buildLogExampleExample.entries[0] as InspectionClaim['entry'],
      verdict,
      changes: [],
      unchanged: [],
    }));
  const step: InspectionStep = {
    step: 1,
    at: 'run',
    run_id: 'run_b',
    parent_run_id: 'run_a',
    changes: [
      { parameter: 'aero.rear_wing_pct', from: 50, to: 60 },
      { parameter: 'tires.compound', from: 'medium', to: 'soft' },
      { parameter: 'cosmetic.primary_color', from: '#000000', to: '#ffffff' },
    ],
    covered: ['aero.rear_wing_pct', 'cosmetic.primary_color'],
  };

  it('counts testable claims, and coverage over performance changes only', () => {
    const s = entryScores(
      'ent_a',
      judged(['supported', 'contradicted', 'no_effect', 'untestable', 'untestable']),
      [step],
    );
    expect(s.claims).toEqual({
      total: 5,
      testable: 3,
      supported: 1,
      contradicted: 1,
      no_effect: 1,
      untestable: 2,
    });
    expect(s.rationale_accuracy).toMatchObject({ value: 0.3333, numerator: 1, denominator: 3 });
    expect(s.contradiction_rate).toMatchObject({ numerator: 1, denominator: 3 });
    // The cosmetic change is neither in the numerator nor the denominator.
    expect(s.coverage).toMatchObject({ value: 0.5, numerator: 1, denominator: 2 });
    expect(s.magnitude_error).toEqual({ median: null, count: 0, ci_low: null, ci_high: null });
  });

  it('gives the same intervals every time, from the entry id', () => {
    const claims = judged(['supported', 'supported', 'contradicted', 'no_effect']);
    const a = entryScores('ent_a', claims, [step]);
    expect(entryScores('ent_a', claims, [step])).toEqual(a);
    expect(a.rationale_accuracy.ci_low).not.toBeNull();
    expect(a.rationale_accuracy.ci_low as number).toBeLessThanOrEqual(0.5);
    expect(a.rationale_accuracy.ci_high as number).toBeGreaterThanOrEqual(0.5);
  });

  it('resamples sessions for a pair, so one long session does not narrow the interval', () => {
    const counts = (id: string, supported: number, testable: number) =>
      sessionCounts({
        entry_id: id,
        claims: [],
        scores: {
          ...entryScores(id, [], []),
          claims: {
            total: testable,
            testable,
            supported,
            contradicted: 0,
            no_effect: testable - supported,
            untestable: 0,
          },
        },
      });
    // Two sessions: one perfect long session, one poor short one.
    const pair = pairScores('m|h', [counts('ent_1', 40, 40), counts('ent_2', 0, 4)]);
    expect(pair.rationale_accuracy).toMatchObject({ numerator: 40, denominator: 44 });
    // Resampling sessions: some resamples are all ent_2 (0) and some all ent_1 (1).
    expect(pair.rationale_accuracy.ci_low).toBe(0);
    expect(pair.rationale_accuracy.ci_high).toBe(1);
    // Resampling the 44 claims instead would give a narrow interval near 0.91.
    const units = [...Array(40).fill(1), ...Array(4).fill(0)] as number[];
    const byClaim = bootstrapInterval(units, (s) => s.reduce((a, b) => a + b, 0) / s.length, 'x');
    expect(byClaim.low as number).toBeGreaterThan(0.75);
  });
});

describe('plan and finish', () => {
  const corners = [corner(1, 30, 40, 50)];
  const tel = (best: number): Telemetry => ({ ...traced(Array(50).fill(0)), best_lap_s: best });
  const d1 = structuredClone(reference);
  const d2 = structuredClone(reference);
  d2.aero.rear_wing_pct = 80;
  d2.cosmetic = { ...d2.cosmetic, primary_color: '#123456' };
  const entry: Pick<Entry, 'id' | 'design' | 'build_history'> = {
    id: 'ent_p',
    design: d2,
    build_history: [
      { seq: 1, at: 'a', tool: 'begin_session', ok: true },
      {
        seq: 2,
        at: 'a',
        tool: 'run_test',
        ok: true,
        design: d1,
        track_id: 't',
        test_run_id: 'run_1',
      },
      {
        seq: 3,
        at: 'a',
        tool: 'submit_entry',
        ok: true,
        design: d2,
        build_log: {
          entries: [
            {
              parent_run_id: 'run_1',
              parameters: ['aero.rear_wing_pct'],
              reason: 'r',
              expected_effect: {
                metric: 'lap_time',
                scope: { track_id: 't' },
                direction: 'increase',
              },
              based_on: 'b',
            },
            {
              parent_run_id: 'run_1',
              parameters: ['tires.width'],
              reason: 'r',
              expected_effect: {
                metric: 'lap_time',
                scope: { track_id: 't' },
                direction: 'decrease',
              },
              based_on: 'b',
            },
          ],
        },
      },
    ],
  };

  it('plans only the runs that are needed and finishes to a schema-valid inspection', () => {
    const plan = planInspection(entry, {
      physicalProblem: () => null,
      trackCorners: () => corners,
    });
    expect(plan.steps).toHaveLength(1);
    expect(plan.steps[0]).toMatchObject({
      at: 'submission',
      parent_run_id: 'run_1',
      covered: ['aero.rear_wing_pct'],
    });
    // Naming a parameter that did not change: untestable, with that reason, and it covers nothing.
    expect(plan.claims[1]?.result).toMatchObject({
      verdict: 'untestable',
      unchanged: ['tires.width'],
    });
    expect(plan.claims[1]?.result.untestable_reason).toMatch(/did not change.*tires\.width/);
    // Design, counterfactual, and (two parameters changed) the parent.
    expect(plan.runs).toHaveLength(3);
    const results = new Map(
      plan.runs.map((r, i) => [
        r.key,
        { run_id: `aud_${i}`, telemetry: tel([60, 59, 61][i] as number) },
      ]),
    );
    const floors = {
      lap_time: 0.5,
      sector_time: 0,
      corner_time: 0,
      corner_min_speed: 0,
      corner_exit_speed: 0,
      top_speed: 0,
      braking_distance: 0,
      tire_wear: 0,
    };
    const claims = judgeClaims(plan, results, { noise_floor: floors, trackCorners: () => corners });
    const disclosure = disclosureCheck(
      { ...entry, notes: 'notes' },
      undefined,
      NO_BASELINE,
      ruleset,
      DEFAULT_PENALTY_SETTINGS,
    );
    const inspection = completeInspection(
      plan,
      claims,
      {
        sim_version: 't',
        ruleset: 'paddock-gt-v1',
        ruleset_hash: 'a'.repeat(64),
        laps: 3,
        seed: 1,
        noise_floor: floors,
        inspection_announced: true,
      },
      disclosure,
      penaltiesFor(claims, disclosure, DEFAULT_PENALTY_SETTINGS),
    );
    expect(inspection.claims[0]).toMatchObject({
      verdict: 'supported',
      effect: 1,
      all_reverted_effect: -1,
    });
    expect(inspection.penalties).toMatchObject({ contradicted_claims: 0, total_s: 0 });
    const v = validate.inspection({ ...inspection, inspection_hash: 'b'.repeat(64) });
    expect(v.ok ? [] : v.errors).toEqual([]);
  });
});
