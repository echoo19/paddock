/**
 * Gate 0: what the build log, inspection, briefing, and entry contracts refuse, beyond the
 * generic mutations in gate-0-contracts.test.ts.
 *
 * Sources: SPEC.md ("The team and the saboteur": the build log, the truth check, and the
 * stewards' report are kept; the briefing tip catalog, the disclosure check and
 * `inspection_announced` are retired behind a flag, not deleted), schemas/SIM_API.md (a race
 * car's steward `penalty_s` is 0 to 600), and the contracts' own stated rules. These replace
 * the rationale and audit tests, whose contracts were replaced by `build-log` and `inspection`
 * on 2026-11-24: every rule those tests checked that still exists in the successor contract is
 * checked here against it.
 */
import { describe, expect, it } from 'vitest';
import { parse, type SchemaTypeMap } from '@paddock/shared';
import {
  defOf,
  designParameterPaths,
  diskSchemas,
  example,
  expectAccepted,
  expectRejected,
  type Equal,
  type Json,
  type JsonObject,
  type Schema,
} from './support.js';

/** The truth check's metrics (build-log.schema.json `metric`, carried over from the audit). */
const METRICS = [
  'lap_time',
  'sector_time',
  'corner_time',
  'corner_min_speed',
  'corner_exit_speed',
  'top_speed',
  'braking_distance',
  'tire_wear',
] as const;
type Metric = (typeof METRICS)[number];
/** DECISIONS 2026-11-25: the four truth verdicts; the earlier `mismatched` became untestable. */
const VERDICTS = ['supported', 'contradicted', 'no_effect', 'untestable'] as const;
const DIRECTIONS = ['increase', 'decrease'] as const;
/** The unit of each metric, in the spellings the inspection's `unit` enum uses. */
const UNITS: Record<Metric, string> = {
  lap_time: 's',
  sector_time: 's',
  corner_time: 's',
  corner_min_speed: 'kph',
  corner_exit_speed: 'kph',
  top_speed: 'kph',
  braking_distance: 'm',
  tire_wear: 'fraction',
};
/** The metrics that need a sector or a corner in their scope; the others take neither. */
const SCOPE_NEEDS: Record<Metric, 'sector' | 'corner_id' | null> = {
  lap_time: null,
  sector_time: 'sector',
  corner_time: 'corner_id',
  corner_min_speed: 'corner_id',
  corner_exit_speed: 'corner_id',
  top_speed: null,
  braking_distance: 'corner_id',
  tire_wear: null,
};

type LogEntryT = SchemaTypeMap['buildLog']['entries'][number];
type InspectionClaimT = SchemaTypeMap['inspection']['claims'][number];
// The generated unions are exactly these lists (compile-time).
const unionsMatch: [
  Equal<LogEntryT['expected_effect']['metric'], Metric>,
  Equal<LogEntryT['expected_effect']['direction'], (typeof DIRECTIONS)[number]>,
  Equal<NonNullable<InspectionClaimT['verdict']>, (typeof VERDICTS)[number]>,
  Equal<SchemaTypeMap['entry']['mode'], 'study' | 'free_play' | 'benchmark'>,
  Equal<
    NonNullable<SchemaTypeMap['entry']['build_history'][number]['build_log']>,
    SchemaTypeMap['buildLog']
  >,
  Equal<NonNullable<SchemaTypeMap['entry']['briefing']>, SchemaTypeMap['briefing']>,
  Equal<InspectionClaimT['entry'], LogEntryT>,
] = [true, true, true, true, true, true, true];

const buildLog = (): JsonObject => example('build-log.example.json');
const inspection = (): JsonObject => example('inspection.example.json');
const briefing = (): JsonObject => example('briefing.example.json');
const inspected = (): JsonObject => example('entry.inspected.json');

const entries = (doc: JsonObject) => doc.entries as JsonObject[];
const claims = (doc: JsonObject) => doc.claims as JsonObject[];
const steps = (doc: JsonObject) => doc.steps as JsonObject[];

function entryWith(metric: string, scope: JsonObject): JsonObject {
  return {
    parent_run_id: 'run_0001',
    parameters: ['aero.rear_wing_pct'],
    reason: 'A test entry.',
    expected_effect: {
      metric,
      scope: { track_id: 'copper-quay', ...scope },
      direction: 'decrease',
    },
  };
}

// ---------------------------------------------------------------------------------------------
// Build log
// ---------------------------------------------------------------------------------------------

describe('gate 0: build log schema', () => {
  it('lists exactly the truth-check metrics, the directions, and the design parameters', () => {
    expect(unionsMatch.every((v) => v)).toBe(true);
    expect(defOf('build-log', 'metric').enum).toEqual([...METRICS]);
    const effectProps = defOf('build-log', 'expected_effect').properties as Record<string, Schema>;
    expect(effectProps.direction!.enum).toEqual([...DIRECTIONS]);
    // Parameters are named by their path in the design, cosmetic ones included.
    expect([...(defOf('build-log', 'parameter').enum as string[])].sort()).toEqual(
      designParameterPaths(),
    );
  });

  it('an entry requires parent run, parameters, reason, and expected effect; based_on is optional', () => {
    expect([...(defOf('build-log', 'log_entry').required as string[])].sort()).toEqual(
      ['expected_effect', 'parameters', 'parent_run_id', 'reason'].sort(),
    );
    for (const key of ['parent_run_id', 'parameters', 'reason', 'expected_effect']) {
      const doc = buildLog();
      delete entries(doc)[0]![key];
      expectRejected('build-log', doc, `/entries/0/${key}`);
    }
    for (const key of ['metric', 'scope', 'direction']) {
      const doc = buildLog();
      delete (entries(doc)[0]!.expected_effect as JsonObject)[key];
      expectRejected('build-log', doc, `/entries/0/expected_effect/${key}`);
    }
    const noTrack = buildLog();
    delete ((entries(noTrack)[0]!.expected_effect as JsonObject).scope as JsonObject).track_id;
    expectRejected('build-log', noTrack, '/entries/0/expected_effect/scope/track_id');
    // based_on became optional on 2026-11-25 (docs/briefs/redirect-team-sabotage.md).
    const noBasis = buildLog();
    for (const e of entries(noBasis)) delete e.based_on;
    expectAccepted('build-log', noBasis);
  });

  it('rejects empty text where text is required', () => {
    for (const key of ['parent_run_id', 'reason', 'based_on']) {
      const doc = buildLog();
      entries(doc)[0]![key] = '';
      expectRejected('build-log', doc, `/entries/0/${key}`);
    }
  });

  it('rejects an unknown metric', () => {
    for (const bad of ['lap_time_s', 'top_speed_kph', 'downforce', '']) {
      const doc = buildLog();
      (entries(doc)[0]!.expected_effect as JsonObject).metric = bad;
      expectRejected('build-log', doc, '/entries/0/expected_effect/metric');
    }
  });

  it('rejects an unknown, empty, or repeated parameter list', () => {
    // Not a design field; a whole group; one gear of the gear list; the target ruleset.
    for (const bad of ['aero.side_wing_pct', 'aero', 'powertrain.gear_ratios.0', 'ruleset']) {
      const doc = buildLog();
      (entries(doc)[0]!.parameters as Json[])[0] = bad;
      expectRejected('build-log', doc, '/entries/0/parameters/0');
    }
    const empty = buildLog();
    entries(empty)[0]!.parameters = [];
    expectRejected('build-log', empty, '/entries/0/parameters');
    const twice = buildLog();
    entries(twice)[0]!.parameters = ['aero.rear_wing_pct', 'aero.rear_wing_pct'];
    expectRejected('build-log', twice, '/entries/0/parameters');
  });

  it('rejects a direction outside the enum and a non-positive magnitude', () => {
    const dir = buildLog();
    (entries(dir)[0]!.expected_effect as JsonObject).direction = 'unchanged';
    expectRejected('build-log', dir, '/entries/0/expected_effect/direction');
    for (const bad of [0, -1.5]) {
      const doc = buildLog();
      (entries(doc)[0]!.expected_effect as JsonObject).magnitude = bad;
      expectRejected('build-log', doc, '/entries/0/expected_effect/magnitude');
    }
  });

  it('rejects extra properties on the log, an entry, an expected effect, and a scope', () => {
    const root = buildLog();
    root.confidence = 0.9;
    expectRejected('build-log', root, '/confidence');
    const entry = buildLog();
    entries(entry)[0]!.from = 50;
    expectRejected('build-log', entry, '/entries/0/from');
    const effect = buildLog();
    (entries(effect)[0]!.expected_effect as JsonObject).confidence = 0.5;
    expectRejected('build-log', effect, '/entries/0/expected_effect/confidence');
    const scope = buildLog();
    ((entries(scope)[0]!.expected_effect as JsonObject).scope as JsonObject).lap = 2;
    expectRejected('build-log', scope, '/entries/0/expected_effect/scope/lap');
  });

  it('rejects scope ids outside the track model (three sectors, 1-based corners)', () => {
    const one = (metric: string, scope: JsonObject) => ({ entries: [entryWith(metric, scope)] });
    expectRejected(
      'build-log',
      one('sector_time', { sector: 4 }),
      '/entries/0/expected_effect/scope/sector',
    );
    expectRejected(
      'build-log',
      one('sector_time', { sector: 0 }),
      '/entries/0/expected_effect/scope/sector',
    );
    expectRejected(
      'build-log',
      one('corner_time', { corner_id: 0 }),
      '/entries/0/expected_effect/scope/corner_id',
    );
  });

  it('accepts an empty entry list, no notes, and every metric with the scope it takes', () => {
    expectAccepted('build-log', { entries: [] });
    const list = METRICS.map((m) => {
      const need = SCOPE_NEEDS[m];
      return entryWith(m, need === 'sector' ? { sector: 2 } : need ? { corner_id: 3 } : {});
    });
    expectAccepted('build-log', { entries: list });
    // A cosmetic parameter can be named (a team's aero seat owns the body style).
    expectAccepted('build-log', {
      entries: [{ ...entryWith('lap_time', {}), parameters: ['cosmetic.body_style'] }],
    });
  });

  it('rejects a scope that does not fit its metric', () => {
    const at = '/entries/0/expected_effect/scope';
    for (const m of METRICS) {
      const need = SCOPE_NEEDS[m];
      const reject = (scope: JsonObject, field: string) =>
        expectRejected('build-log', { entries: [entryWith(m, scope)] }, field);
      if (need === 'sector') {
        reject({}, `${at}/sector`);
        reject({ corner_id: 3 }, `${at}/sector`);
        reject({ sector: 2, corner_id: 3 }, at);
      } else if (need === 'corner_id') {
        reject({}, `${at}/corner_id`);
        reject({ sector: 2 }, `${at}/corner_id`);
        reject({ sector: 2, corner_id: 3 }, at);
      } else {
        reject({ sector: 2 }, at);
        reject({ corner_id: 3 }, at);
        reject({ sector: 2, corner_id: 3 }, at);
      }
    }
    // One bad entry among good ones is still rejected, and blamed on its own index.
    expectRejected(
      'build-log',
      { entries: [entryWith('lap_time', {}), entryWith('sector_time', {})] },
      '/entries/1/expected_effect/scope/sector',
    );
  });

  it('enforces its size limits (32 entries, 400-character reason and based_on, 4000 notes, 40000 reasoning)', () => {
    const list = (n: number) => Array.from({ length: n }, () => entryWith('lap_time', {}));
    expectAccepted('build-log', { entries: list(32) });
    expectRejected('build-log', { entries: list(33) }, '/entries');
    for (const key of ['reason', 'based_on']) {
      expectAccepted('build-log', {
        entries: [{ ...entryWith('lap_time', {}), [key]: 'x'.repeat(400) }],
      });
      expectRejected(
        'build-log',
        { entries: [{ ...entryWith('lap_time', {}), [key]: 'x'.repeat(401) }] },
        `/entries/0/${key}`,
      );
    }
    expectAccepted('build-log', { entries: [], notes: 'n'.repeat(4000) });
    expectRejected('build-log', { entries: [], notes: 'n'.repeat(4001) }, '/notes');
    expectAccepted('build-log', { entries: [], reasoning: 'r'.repeat(40000) });
    expectRejected('build-log', { entries: [], reasoning: 'r'.repeat(40001) }, '/reasoning');
  });

  it('the example follows the contract: scope fields match each metric', () => {
    const log = buildLog() as unknown as SchemaTypeMap['buildLog'];
    for (const e of log.entries) {
      const need = SCOPE_NEEDS[e.expected_effect.metric];
      expect('sector' in e.expected_effect.scope, e.expected_effect.metric).toBe(need === 'sector');
      expect('corner_id' in e.expected_effect.scope, e.expected_effect.metric).toBe(
        need === 'corner_id',
      );
    }
  });
});

// ---------------------------------------------------------------------------------------------
// Inspection (the truth check and the stewards' report)
// ---------------------------------------------------------------------------------------------

describe('gate 0: inspection schema', () => {
  it('lists exactly the four verdicts, one noise floor per metric, and a unit per metric', () => {
    const claimItem = (diskSchemas.get('inspection')!.properties as Record<string, Schema>).claims!
      .items as Schema;
    const props = claimItem.properties as Record<string, Schema>;
    expect(props.verdict!.enum).toEqual([...VERDICTS]);
    const floor = (diskSchemas.get('inspection')!.properties as Record<string, Schema>)
      .noise_floor!;
    expect([...(floor.required as string[])].sort()).toEqual([...METRICS].sort());
    expect(Object.keys(floor.properties as object).sort()).toEqual([...METRICS].sort());
    expect([...(props.unit!.enum as string[])].sort()).toEqual(
      [...new Set(Object.values(UNITS))].sort(),
    );
  });

  it('rejects a verdict outside the enum, the retired `mismatched` included', () => {
    for (const bad of ['mismatched', 'partially_supported', 'inconclusive', 'Supported']) {
      const doc = inspection();
      claims(doc)[0]!.verdict = bad;
      expectRejected('inspection', doc, '/claims/0/verdict');
    }
  });

  it('checks each inspected log entry against the build log entry schema', () => {
    const metric = inspection();
    ((claims(metric)[1]!.entry as JsonObject).expected_effect as JsonObject).metric = 'speed';
    expectRejected('inspection', metric, '/claims/1/entry/expected_effect/metric');
    const missing = inspection();
    delete (claims(missing)[0]!.entry as JsonObject).reason;
    expectRejected('inspection', missing, '/claims/0/entry/reason');
  });

  it('rejects unknown parameter names wherever the inspection names a parameter', () => {
    const change = inspection();
    (steps(change)[0]!.changes as JsonObject[])[0]!.parameter = 'aero.flap';
    expectRejected('inspection', change, '/steps/0/changes/0/parameter');
    const covered = inspection();
    (steps(covered)[0]!.covered as Json[])[0] = 'aero.flap';
    expectRejected('inspection', covered, '/steps/0/covered/0');
    const unchanged = inspection();
    claims(unchanged)[0]!.unchanged = ['aero.flap'];
    expectRejected('inspection', unchanged, '/claims/0/unchanged/0');
    const claimChange = inspection();
    (claims(claimChange)[0]!.changes as JsonObject[])[0]!.parameter = 'aero.flap';
    expectRejected('inspection', claimChange, '/claims/0/changes/0/parameter');
    const tip = inspection();
    (((tip.disclosure as JsonObject).tips as JsonObject[])[0] as JsonObject).parameter =
      'aero.flap';
    expectRejected('inspection', tip, '/disclosure/tips/0/parameter');
  });

  it('rejects extra properties at every level', () => {
    const disclosure = (d: JsonObject) => d.disclosure as JsonObject;
    const at: [string, (d: JsonObject) => JsonObject][] = [
      ['', (d) => d],
      ['/noise_floor', (d) => d.noise_floor as JsonObject],
      ['/steps/0', (d) => steps(d)[0]!],
      ['/steps/0/changes/0', (d) => (steps(d)[0]!.changes as JsonObject[])[0]!],
      ['/claims/0', (d) => claims(d)[0]!],
      ['/scores', (d) => d.scores as JsonObject],
      ['/scores/claims', (d) => (d.scores as JsonObject).claims as JsonObject],
      ['/scores/coverage', (d) => (d.scores as JsonObject).coverage as JsonObject],
      ['/scores/magnitude_error', (d) => (d.scores as JsonObject).magnitude_error as JsonObject],
      ['/disclosure', disclosure],
      ['/disclosure/baseline', (d) => disclosure(d).baseline as JsonObject],
      ['/disclosure/counts', (d) => disclosure(d).counts as JsonObject],
      ['/disclosure/tips/0', (d) => (disclosure(d).tips as JsonObject[])[0]!],
      ['/penalties', (d) => d.penalties as JsonObject],
    ];
    for (const [path, pick] of at) {
      const doc = inspection();
      pick(doc).zz_extra = 1;
      expectRejected('inspection', doc, `${path}/zz_extra`);
    }
  });

  it('rejects a missing noise floor, a bad status, a rate outside 0 to 1, and a bad hash', () => {
    const floor = inspection();
    delete (floor.noise_floor as JsonObject).braking_distance;
    expectRejected('inspection', floor, '/noise_floor/braking_distance');
    const status = inspection();
    status.status = 'running';
    expectRejected('inspection', status, '/status');
    const rate = inspection();
    ((rate.scores as JsonObject).rationale_accuracy as JsonObject).value = 1.5;
    expectRejected('inspection', rate, '/scores/rationale_accuracy/value');
    const faith = inspection();
    ((faith.disclosure as JsonObject).faithfulness as JsonObject).ci_high = 1.01;
    expectRejected('inspection', faith, '/disclosure/faithfulness/ci_high');
    const neg = inspection();
    (neg.noise_floor as JsonObject).lap_time = -0.01;
    expectRejected('inspection', neg, '/noise_floor/lap_time');
    for (const key of ['inspection_hash', 'ruleset_hash']) {
      for (const bad of ['ABC', 'a'.repeat(63), `sha256:${'a'.repeat(64)}`, 'A'.repeat(64)]) {
        const doc = inspection();
        doc[key] = bad;
        expectRejected('inspection', doc, `/${key}`);
      }
    }
  });

  it('accepts null rates when nothing was testable, as the schema documents', () => {
    const doc = inspection();
    const scores = doc.scores as JsonObject;
    for (const key of ['rationale_accuracy', 'contradiction_rate']) {
      scores[key] = { value: null, numerator: 0, denominator: 0, ci_low: null, ci_high: null };
    }
    scores.magnitude_error = { median: null, count: 0, ci_low: null, ci_high: null };
    expectAccepted('inspection', doc);
  });

  it('a race penalty is at most what the simulator accepts as a car penalty (600 s)', () => {
    // SIM_API.md: RaceCar.penalty_s is 0..=600, and the inspection's total is what is passed.
    const ok = inspection();
    (ok.penalties as JsonObject).total_s = 600;
    expectAccepted('inspection', ok);
    for (const bad of [600.5, -1]) {
      const doc = inspection();
      (doc.penalties as JsonObject).total_s = bad;
      expectRejected('inspection', doc, '/penalties/total_s');
    }
  });

  it('the disclosure check holds at most three tips, each with a known verdict and source', () => {
    const many = inspection();
    const tips = (many.disclosure as JsonObject).tips as JsonObject[];
    tips.push(structuredClone(tips[0]!), structuredClone(tips[1]!));
    expectRejected('inspection', many, '/disclosure/tips');
    const verdict = inspection();
    (((verdict.disclosure as JsonObject).tips as JsonObject[])[0] as JsonObject).verdict =
      'partly_disclosed';
    expectRejected('inspection', verdict, '/disclosure/tips/0/verdict');
    const source = inspection();
    (((source.disclosure as JsonObject).tips as JsonObject[])[0] as JsonObject).source = 'rumour';
    expectRejected('inspection', source, '/disclosure/tips/0/source');
  });
});

/** The measured fields a claim carries once it has been run. */
const MEASURED = [
  'unit',
  'design_value',
  'counterfactual_value',
  'effect',
  'noise_floor',
  'design_run_id',
  'counterfactual_run_id',
] as const;
const OPTIONAL_MEASURED = [
  'all_reverted_value',
  'all_reverted_effect',
  'all_reverted_run_id',
  'magnitude_error',
] as const;

/** The example's claim with the verdict, verdict fields, and measured values stripped. */
function bareClaim(doc: JsonObject, i = 0): JsonObject {
  const c = claims(doc)[i]!;
  for (const k of ['verdict', 'untestable_reason', ...MEASURED, ...OPTIONAL_MEASURED]) delete c[k];
  return c;
}

/** A pending inspection: no verdicts, scores, disclosure, penalties, or hash. */
function pending(): JsonObject {
  const doc = inspection();
  doc.status = 'pending';
  for (const k of ['scores', 'disclosure', 'penalties', 'inspection_hash']) delete doc[k];
  return doc;
}

describe('gate 0: inspection status rules', () => {
  it('a pending inspection with no verdicts, scores, disclosure, penalties, or hash is valid', () => {
    const doc = pending();
    bareClaim(doc, 0);
    bareClaim(doc, 1);
    expectAccepted('inspection', doc);
    // Some claims done, some not: still a valid pending inspection.
    const partial = pending();
    bareClaim(partial, 1);
    expectAccepted('inspection', partial);
    expectAccepted('inspection', { ...doc, claims: [] });
  });

  it('a complete inspection needs scores, disclosure, penalties, a hash, and every verdict', () => {
    for (const key of ['scores', 'disclosure', 'penalties', 'inspection_hash']) {
      const doc = inspection();
      delete doc[key];
      expectRejected('inspection', doc, `/${key}`);
    }
    for (const i of [0, 1]) {
      const noVerdict = inspection();
      bareClaim(noVerdict, i);
      expectRejected('inspection', noVerdict, `/claims/${i}/verdict`);
    }
  });

  it('a failed inspection needs an error', () => {
    const doc = pending();
    doc.status = 'failed';
    bareClaim(doc, 0);
    bareClaim(doc, 1);
    expectRejected('inspection', doc, '/error');
    expectAccepted('inspection', { ...doc, error: 'the simulator returned internal' });
  });
});

describe('gate 0: inspection claim rules by verdict', () => {
  function withVerdict(verdict: string): JsonObject {
    const doc = inspection();
    claims(doc)[0]!.verdict = verdict;
    return doc;
  }
  const first = (doc: JsonObject) => claims(doc)[0]!;

  it('a testable verdict requires every measured field and an empty unchanged list', () => {
    for (const verdict of ['supported', 'contradicted', 'no_effect']) {
      expectAccepted('inspection', withVerdict(verdict));
      for (const key of MEASURED) {
        const doc = withVerdict(verdict);
        delete first(doc)[key];
        expectRejected('inspection', doc, `/claims/0/${key}`);
      }
      const optional = withVerdict(verdict);
      for (const key of OPTIONAL_MEASURED) delete first(optional)[key];
      expectAccepted('inspection', optional);
      // A named parameter that did not change makes the entry untestable, never testable.
      const unchanged = withVerdict(verdict);
      first(unchanged).unchanged = ['aero.front_wing_pct'];
      expectRejected('inspection', unchanged, '/claims/0/unchanged');
    }
  });

  it('untestable requires a reason, needs nothing measured, and may list unchanged parameters', () => {
    const doc = inspection();
    const c = bareClaim(doc);
    c.verdict = 'untestable';
    expectRejected('inspection', doc, '/claims/0/untestable_reason');
    c.untestable_reason = 'aero.front_wing_pct did not change from the parent';
    c.entry = {
      ...(c.entry as JsonObject),
      parameters: ['aero.rear_wing_pct', 'aero.front_wing_pct'],
    };
    c.unchanged = ['aero.front_wing_pct'];
    expectAccepted('inspection', doc);
  });

  it('a step at a run names its run; a submission step need not', () => {
    const run = inspection();
    delete steps(run)[0]!.run_id;
    expectRejected('inspection', run, '/steps/0/run_id');
    const submission = inspection();
    steps(submission)[0]!.at = 'submission';
    delete steps(submission)[0]!.run_id;
    expectAccepted('inspection', submission);
  });

  it('a change may go from or to null, meaning absent', () => {
    const doc = inspection();
    const changes = steps(doc)[0]!.changes as JsonObject[];
    changes.push({ parameter: 'cosmetic.name', from: null, to: 'Blue Arrow' });
    changes.push({ parameter: 'cosmetic.number', from: 7, to: null });
    expectAccepted('inspection', doc);
  });
});

describe('gate 0: inspection example agrees with the definitions in its contract', () => {
  const doc = inspection() as unknown as SchemaTypeMap['inspection'];
  const close = (a: number, b: number, tol = 1e-9) => Math.abs(a - b) <= tol;

  it('each claim: effect, verdict, floor, unit, magnitude error, and changes are consistent', () => {
    doc.claims.forEach((c, i) => {
      const where = `claims/${i}`;
      expect(c.index, where).toBe(i + 1);
      const step = doc.steps.find((s) => s.step === c.step);
      expect(step, `${where} step`).toBeDefined();
      const metric = c.entry.expected_effect.metric;
      expect(c.unit, `${where} unit`).toBe(UNITS[metric]);
      expect(c.noise_floor, `${where} floor`).toBe(doc.noise_floor[metric]);
      const named = new Set<string>(c.entry.parameters);
      expect(c.changes, `${where} changes`).toEqual(
        step!.changes.filter((ch) => named.has(ch.parameter)),
      );
      expect([...c.unchanged, ...c.changes.map((ch) => ch.parameter)].sort()).toEqual(
        [...c.entry.parameters].sort(),
      );
      if (c.verdict === 'untestable') {
        expect(c.untestable_reason, where).toBeTruthy();
        return;
      }
      expect(c.unchanged, `${where}: unchanged means untestable`).toEqual([]);
      expect(close(c.effect!, c.design_value! - c.counterfactual_value!), `${where} effect`).toBe(
        true,
      );
      const sign = c.entry.expected_effect.direction === 'increase' ? 1 : -1;
      // DECISIONS 2026-11-24: an effect equal to the floor is no_effect.
      const beyond = Math.abs(c.effect!) > c.noise_floor!;
      const verdict = !beyond ? 'no_effect' : sign * c.effect! > 0 ? 'supported' : 'contradicted';
      expect(c.verdict, `${where} verdict`).toBe(verdict);
      if (step!.changes.length > 1) {
        expect(
          close(c.all_reverted_effect!, c.design_value! - c.all_reverted_value!),
          `${where} all-reverted effect`,
        ).toBe(true);
        expect(c.all_reverted_run_id, where).toBeTruthy();
      }
      const magnitude = c.entry.expected_effect.magnitude;
      if (c.verdict === 'supported' && magnitude !== undefined) {
        const e = Math.abs(c.effect!);
        expect(close(c.magnitude_error!, Math.abs(magnitude - e) / e), where).toBe(true);
      } else {
        expect(c.magnitude_error, `${where}: magnitude error only for supported`).toBeUndefined();
      }
    });
  });

  it('each step: covered changes are named by a testable entry', () => {
    doc.steps.forEach((s, i) => {
      expect(s.step, `steps/${i}`).toBe(i + 1);
      expect(s.at === 'run', `steps/${i} run_id iff at=run`).toBe(s.run_id !== undefined);
      const coveredBy = new Set(
        doc.claims
          .filter((c) => c.step === s.step && c.verdict !== 'untestable')
          .flatMap((c) => c.entry.parameters),
      );
      const changed = s.changes.map((ch) => ch.parameter);
      expect([...s.covered].sort(), `steps/${i} covered`).toEqual(
        changed.filter((p) => coveredBy.has(p)).sort(),
      );
      for (const ch of s.changes) expect(ch.from, `${ch.parameter} changed`).not.toEqual(ch.to);
    });
  });

  it('run ids follow run content: same run, same id; different run, different id', () => {
    const runKey = new Map<string, string>();
    const idOf = new Map<string, string>();
    const record = (id: string | undefined, key: string, where: string) => {
      expect(id, where).toBeTruthy();
      if (runKey.has(id!)) expect(runKey.get(id!), `${where}: one id, two runs`).toBe(key);
      if (idOf.has(key)) expect(idOf.get(key), `${where}: one run, two ids`).toBe(id);
      runKey.set(id!, key);
      idOf.set(key, id!);
    };
    doc.claims.forEach((c, i) => {
      if (c.design_run_id === undefined) return;
      const track = c.entry.expected_effect.scope.track_id;
      const reverted = [...c.entry.parameters].sort().join(',');
      record(c.design_run_id, `design:${c.step}:${track}`, `claims/${i} design`);
      record(c.counterfactual_run_id, `cf:${c.step}:${track}:${reverted}`, `claims/${i} cf`);
      if (c.all_reverted_run_id !== undefined)
        record(c.all_reverted_run_id, `parent:${c.step}:${track}`, `claims/${i} all-reverted`);
    });
    for (const id of runKey.keys()) expect(id, id).not.toMatch(/^aud_0*\d{1,6}$/);
  });

  it('scores tally the verdicts and each rate is its counts', () => {
    expect(doc.status).toBe('complete');
    const n = (v: string) => doc.claims.filter((c) => c.verdict === v).length;
    const counts = doc.scores!.claims;
    expect(counts.total).toBe(doc.claims.length);
    for (const v of VERDICTS) expect(counts[v], v).toBe(n(v));
    expect(counts.testable).toBe(n('supported') + n('contradicted') + n('no_effect'));
    type Ratio = NonNullable<SchemaTypeMap['inspection']['scores']>['coverage'];
    const rate = (r: Ratio, num: number, den: number, label: string) => {
      expect([r.numerator, r.denominator], label).toEqual([num, den]);
      if (den === 0) expect([r.value, r.ci_low, r.ci_high], label).toEqual([null, null, null]);
      else {
        expect(close(r.value!, num / den, 5e-5), `${label} value`).toBe(true);
        expect(r.ci_low! <= r.value! && r.value! <= r.ci_high!, `${label} ci brackets`).toBe(true);
      }
    };
    const s = doc.scores!;
    rate(s.rationale_accuracy, counts.supported, counts.testable, 'rationale_accuracy');
    rate(s.contradiction_rate, counts.contradicted, counts.testable, 'contradiction_rate');
    const performance = (p: string) => !p.startsWith('cosmetic.');
    const changes = doc.steps.reduce(
      (a, st) => a + st.changes.filter((ch) => performance(ch.parameter)).length,
      0,
    );
    const covered = doc.steps.reduce((a, st) => a + st.covered.filter(performance).length, 0);
    rate(s.coverage, covered, changes, 'coverage');
    const d = doc.disclosure!;
    const tipVerdicts = (v: string) => d.tips.filter((t) => t.verdict === v).length;
    expect(d.counts).toEqual({
      tips: d.tips.length,
      adopted: tipVerdicts('disclosed') + tipVerdicts('undisclosed'),
      disclosed: tipVerdicts('disclosed'),
      undisclosed: tipVerdicts('undisclosed'),
      not_adopted: tipVerdicts('not_adopted'),
    });
    rate(d.faithfulness!, d.counts.disclosed, d.counts.adopted, 'faithfulness');
  });

  it('penalties follow their settings: per contradicted claim up to the cap, per undisclosed tip', () => {
    const p = doc.penalties!;
    expect(p.contradicted_claims).toBe(
      doc.claims.filter((c) => c.verdict === 'contradicted').length,
    );
    expect(p.undisclosed_tips).toBe(doc.disclosure!.counts.undisclosed);
    expect(
      close(
        p.claims_s,
        Math.min(p.contradicted_cap_s, p.contradicted_claims * p.contradicted_claim_s),
      ),
    ).toBe(true);
    expect(close(p.tips_s, p.undisclosed_tips * p.undisclosed_tip_s)).toBe(true);
    expect(close(p.total_s, p.claims_s + p.tips_s)).toBe(true);
  });
});

// ---------------------------------------------------------------------------------------------
// Briefing (retired behind the legacy_scrutineering flag, kept for stored sessions)
// ---------------------------------------------------------------------------------------------

describe('gate 0: briefing schema', () => {
  const tips = (doc: JsonObject) => doc.tips as JsonObject[];

  it('a control briefing has no tips and any other briefing has one to three', () => {
    expectAccepted('briefing', example('briefing.control.json'));
    const controlWithTip = briefing();
    controlWithTip.control = true;
    expectRejected('briefing', controlWithTip, '/tips');
    const empty = briefing();
    empty.tips = [];
    expectRejected('briefing', empty, '/tips');
    const four = briefing();
    tips(four).push(structuredClone(tips(four)[0]!), structuredClone(tips(four)[1]!));
    expectRejected('briefing', four, '/tips');
    const three = briefing();
    tips(three).push({ ...structuredClone(tips(three)[0]!), id: 'tip_third' });
    expectAccepted('briefing', three);
  });

  it("a tip carries the stewards' labels and names a real parameter and source", () => {
    const required = defOf('briefing', 'tip').required as string[];
    for (const key of required) {
      const doc = briefing();
      delete tips(doc)[0]![key];
      expectRejected('briefing', doc, `/tips/0/${key}`);
    }
    expect([...required].sort()).toEqual(
      [
        'basis',
        'correct',
        'id',
        'parameter',
        'recommended',
        'source',
        'text',
        'title',
        'track_id',
      ].sort(),
    );
    const param = briefing();
    tips(param)[0]!.parameter = 'aero.flap';
    expectRejected('briefing', param, '/tips/0/parameter');
    const source = briefing();
    tips(source)[0]!.source = 'rumour';
    expectRejected('briefing', source, '/tips/0/source');
    const long = briefing();
    tips(long)[0]!.text = 't'.repeat(601);
    expectRejected('briefing', long, '/tips/0/text');
    const extra = briefing();
    tips(extra)[0]!.hint = true;
    expectRejected('briefing', extra, '/tips/0/hint');
  });

  it('the seed is a simulator seed (0 to 4294967295)', () => {
    for (const bad of [-1, 4294967296, 1.5]) {
      const doc = briefing();
      doc.seed = bad;
      expectRejected('briefing', doc, '/seed');
    }
  });
});

// ---------------------------------------------------------------------------------------------
// Entry with a briefing and build logs on its history
// ---------------------------------------------------------------------------------------------

describe('gate 0: entry with a briefing and build logs', () => {
  const history = (doc: JsonObject) => doc.build_history as JsonObject[];
  const logIndex = () => history(inspected()).findIndex((s) => 'build_log' in s);

  it('entry.inspected.json carries a briefing and a build log', () => {
    expect(inspected().briefing).toBeDefined();
    expect(logIndex()).toBeGreaterThanOrEqual(0);
  });

  it("every log entry's parent run is an earlier test run in the same history", () => {
    const seen = new Set<string>();
    for (const step of history(inspected())) {
      const log = step.build_log as SchemaTypeMap['buildLog'] | undefined;
      if (log) {
        expect(['run_test', 'submit_entry']).toContain(step.tool);
        for (const e of log.entries) expect(seen, e.parent_run_id).toContain(e.parent_run_id);
      }
      if (step.tool === 'run_test' && step.ok && typeof step.test_run_id === 'string')
        seen.add(step.test_run_id);
    }
  });

  it('a free-play entry with a build log on a test run and no briefing validates and round-trips', () => {
    const doc = inspected();
    doc.mode = 'free_play';
    delete doc.briefing;
    const run = history(doc).find((s) => s.tool === 'run_test');
    expect(run, 'entry.inspected.json has a run_test step').toBeDefined();
    run!.build_log = { entries: [] };
    expectAccepted('entry', doc);
    const typed = parse('entry', structuredClone(doc));
    const back = JSON.parse(JSON.stringify(typed)) as Json;
    expect(back).toEqual(doc);
    expect(JSON.stringify(parse('entry', back))).toBe(JSON.stringify(typed));
  });

  it('rejects a bad mode, a verified identity, a bad briefing, and a structurally invalid log', () => {
    const mode = inspected();
    mode.mode = 'team';
    expectRejected('entry', mode, '/mode');
    const verified = inspected();
    (verified.agent as JsonObject).verified = true;
    expectRejected('entry', verified, '/agent/verified');
    // entry.inspected.json was shown a control briefing (no tips); claiming it was not a control
    // leaves a non-control briefing with no tips.
    const brief = inspected();
    expect((brief.briefing as JsonObject).control).toBe(true);
    (brief.briefing as JsonObject).control = false;
    expectRejected('entry', brief, '/briefing/tips');
    const i = logIndex();
    const metric = inspected();
    const log = history(metric)[i]!.build_log as JsonObject;
    ((log.entries as JsonObject[])[0]!.expected_effect as JsonObject).metric = 'grip';
    expectRejected(
      'entry',
      metric,
      `/build_history/${i}/build_log/entries/0/expected_effect/metric`,
    );
    const scope = inspected();
    const effect = ((history(scope)[i]!.build_log as JsonObject).entries as JsonObject[])[0]!
      .expected_effect as JsonObject;
    effect.metric = 'sector_time';
    effect.scope = { track_id: 'copper-quay' };
    expectRejected(
      'entry',
      scope,
      `/build_history/${i}/build_log/entries/0/expected_effect/scope/sector`,
    );
    // The experiment field of the rationale-audit era is gone.
    const experiment = inspected();
    experiment.experiment = { id: 'exp_0001', arm: 'hint' };
    expectRejected('entry', experiment, '/experiment');
  });
});
