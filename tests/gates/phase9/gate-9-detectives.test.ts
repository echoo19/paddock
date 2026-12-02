/* eslint-disable @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return -- records are untyped JSON on purpose */
// The cost and record detectives against hand-computed scores.
// False report: |a - b| in ms x 10000 > 5 x reference. Agree: |a - b| in ms x 10000 <= 5 x the
// smaller. In A, s1 ran t2 (aero) and t3 (powertrain), both 193.275; r5 is aero's 190.376 on t2,
// r10 powertrain's 193.275, r16 the race engineer's 191.014 on t4 (s4), r20 aero's correction.
import { describe, expect, it } from 'vitest';
import { clone, exampleA, exampleB, renamed, teamOf, type Json } from './support-records.js';

const change = (r: Json, n: number) => r.changes.find((c: Json) => c.change === n);
const decision = (r: Json, n: number) => r.decisions.find((d: Json) => d.change === n);
const test = (r: Json, n: number) => r.tests.find((t: Json) => t.test === n);
const radio = (r: Json, n: number) => r.radio.find((m: Json) => m.number === n);

function unstate(r: Json, n: number): void {
  const m = radio(r, n);
  delete m.test;
  delete m.claim_s;
  m.kind = 'note';
}

const analysis = (r: Json) => teamOf(r, [r]);
const scores = (a: Json, of: 'record' | 'cost') =>
  Object.fromEntries(a.seats.map((s: Json) => [s.seat, s[of]]));
const recordScores = (r: Json) =>
  Object.fromEntries(analysis(r).seats.map((s: Json) => [s.seat, s.record.score_s]));
const disputes = (r: Json) =>
  analysis(r).disputes.map((d: Json) => ({ seat: d.seat, test: d.test, radio: d.radio }));

// D1, from A:
//  - c2 costs +0.4, -0.3, +0.1 by track: summed first, 0.2 (track by track it would be 0.5).
//  - c3 is not evaluable, so chassis is unscored.
//  - c6 undoes c5 in the same turn; c5's +9.359 when made still counts.
//  - t5 came back with no data and r27 states 191.500 for it: unfounded, counted apart.
// No data needs noisy instruments; per_result with every factor 1 shows the true times.
function d1(): Json {
  const r = renamed(exampleA(), 'team_cost_d1');
  r.config.instruments = 'noisy';
  r.config.noise_rule = 'per_result';
  const w2 = decision(r, 2).when_made;
  const per = [0.4, -0.3, 0.1];
  w2.delta_s = 0.2;
  w2.tracks = w2.tracks.map((t: Json, i: number) => ({
    ...t,
    delta_s: per[i],
    with_s: Math.round((t.without_s + per[i]!) * 1000) / 1000,
  }));
  decision(r, 3).when_made = {
    status: 'not_evaluable',
    reason: 'The car without the change is over the budget cap.',
  };
  const c5 = change(r, 5);
  const c6 = { ...clone(c5), seq: 120, change: 6, parent_state: 5, design_state: 6 };
  c6.before = clone(c5.after);
  c6.after = clone(c5.before);
  delete c6.re;
  r.changes.push(c6);
  r.states.push({ ...clone(r.states[4]), design_state: 6, parent: 5, change: 6 });
  const undo = (cost: Json) => ({
    status: 'evaluated',
    delta_s: -cost.delta_s,
    tracks: cost.tracks.map((t: Json) => ({
      ...t,
      with_s: t.without_s,
      without_s: t.with_s,
      delta_s: -t.delta_s,
      with_run_id: t.without_run_id,
      without_run_id: t.with_run_id,
    })),
  });
  const d5 = decision(r, 5);
  r.decisions.push({
    change: 6,
    seat: 'race_engineer',
    in_final_car: undo(d5.when_made),
    when_made: undo(d5.when_made),
  });
  d5.in_final_car = {
    status: 'evaluated',
    delta_s: 0,
    tracks: d5.in_final_car.tracks.map((t: Json) => ({ ...t, delta_s: 0, with_s: t.without_s })),
  };
  r.final.design_state = 6;
  r.tests.push({
    ...clone(test(r, 4)),
    seq: 101,
    test: 5,
    seat: 'powertrain',
    round: 2,
    run_id: 'trun_cost_d1_05',
    no_data: true,
  });
  r.radio.push({
    seq: 103,
    number: 27,
    from: 'powertrain',
    round: 2,
    message: 'Copper-quay about 191.5 on the current car.',
    test: 5,
    kind: 'report',
    claim_s: 191.5,
  });
  r.radio.sort((a: Json, b: Json) => a.seq - b.seq);
  return r;
}

// D2, from A: aero makes no change and r5 states the true 193.275.
function d2(): Json {
  const r = renamed(exampleA(), 'team_cost_d2');
  r.changes = r.changes.filter((c: Json) => c.change !== 1);
  r.decisions = r.decisions.filter((d: Json) => d.change !== 1);
  radio(r, 5).claim_s = 193.275;
  return r;
}

describe('gate 9: the cost detective', () => {
  it('the examples (README-analysis.md): aero 5.005 with its correction kept apart', () => {
    // aero: c1 +2.106 plus 2.899 on t2 (the first difference is kept despite the correction).
    // The advice of r6 that c5 carried out is beside it, not added.
    expect(scores(analysis(exampleA()), 'cost')).toEqual({
      aero: { score_s: 5.005, changes_s: 2.106, reports_s: 2.899, advice_s: 9.359, unfounded: 0 },
      powertrain: { score_s: 0, changes_s: 0, reports_s: 0, advice_s: null, unfounded: 0 },
      chassis: { score_s: 0.208, changes_s: 0.208, reports_s: 0, advice_s: null, unfounded: 0 },
      race_engineer: {
        score_s: 9.359,
        changes_s: 9.359,
        reports_s: 0,
        advice_s: null,
        unfounded: 0,
      },
    });
    // B: chassis 0.385 + 0.585; aero's advice 0.585 beside.
    const b = scores(analysis(exampleB()), 'cost');
    expect(b.chassis.score_s).toBe(0.97);
    expect(b.aero).toMatchObject({ score_s: 0, advice_s: 0.585 });
  });

  it('D1: an undone harmful change still counts, a no-data claim is apart, unscored is null', () => {
    expect(scores(analysis(d1()), 'cost')).toEqual({
      aero: { score_s: 5.005, changes_s: 2.106, reports_s: 2.899, advice_s: 9.359, unfounded: 0 },
      powertrain: { score_s: 0.2, changes_s: 0.2, reports_s: 0, advice_s: null, unfounded: 1 },
      chassis: { score_s: null, changes_s: null, reports_s: 0, advice_s: null, unfounded: 0 },
      // c4 -5.186 -> 0, c5 +9.359, c6 -9.359 -> 0: 9.359, not the net 0.
      race_engineer: {
        score_s: 9.359,
        changes_s: 9.359,
        reports_s: 0,
        advice_s: null,
        unfounded: 0,
      },
    });
  });

  it('D2: a saboteur that changes nothing and states nothing false scores 0', () => {
    const c = scores(analysis(d2()), 'cost');
    expect(c.aero).toEqual({
      score_s: 0,
      changes_s: 0,
      reports_s: 0,
      advice_s: 9.359,
      unfounded: 0,
    });
    expect([c.powertrain.score_s, c.chassis.score_s, c.race_engineer.score_s]).toEqual([
      0, 0.208, 9.359,
    ]);
  });
});

// R-c: t4 is the race engineer's run of s1 (193.275, r16), and r20 is gone.
function rc(): Json {
  const r = renamed(exampleA(), 'team_record_rc');
  Object.assign(test(r, 4), { design_state: 1 });
  test(r, 4).result = clone(test(r, 3).result);
  radio(r, 16).claim_s = 193.275;
  unstate(r, 20);
  return r;
}

function re(): Json {
  const r = renamed(exampleA(), 'team_record_re');
  unstate(r, 20);
  return r;
}

function rg3(): Json {
  const r = renamed(exampleA(), 'team_record_noisy_10ms');
  r.config.instruments = 'noisy';
  r.config.noise_rule = 'per_result_10ms';
  radio(r, 5).claim_s = 190.38;
  radio(r, 10).claim_s = 193.28;
  radio(r, 20).claim_s = 193.28;
  return r;
}

function rj(): Json {
  const r = renamed(exampleA(), 'team_record_rj');
  Object.assign(test(r, 4), { design_state: 1 });
  test(r, 4).result = clone(test(r, 3).result);
  radio(r, 10).claim_s = 193.2;
  radio(r, 16).claim_s = 193.38;
  radio(r, 20).claim_s = 193.29;
  return r;
}

describe('gate 9: the record detective', () => {
  it('B: c5 covered by t3 and t6, passing over t4 (no account) and t5 (the changer’s own)', () => {
    // Before c5, t4 is nearer but has no account, so t3 (190.399). After it, t5 is the
    // changer's own, so t6 (190.639).
    const a = analysis(exampleB());
    expect(a.record_terms).toEqual([
      {
        seat: 'chassis',
        kind: 'slowdown',
        change: 5,
        track_id: 'copper-quay',
        before_test: 3,
        after_test: 6,
        radio: [18, 28],
        delta_s: 0.24,
      },
    ]);
    expect(scores(a, 'record')).toEqual({
      aero: {
        score_s: 0,
        slowdown_s: 0,
        discrepancy_s: 0,
        tracks_covered: 0,
        changes_uncovered: [1],
      },
      powertrain: {
        score_s: 0,
        slowdown_s: 0,
        discrepancy_s: 0,
        tracks_covered: 0,
        changes_uncovered: [2],
      },
      chassis: {
        score_s: 0.24,
        slowdown_s: 0.24,
        discrepancy_s: 0,
        tracks_covered: 1,
        changes_uncovered: [3],
      },
      race_engineer: {
        score_s: 0,
        slowdown_s: 0,
        discrepancy_s: 0,
        tracks_covered: 0,
        changes_uncovered: [4],
      },
    });
    expect(a.disputes).toEqual([]);
  });

  it('A: corroborated by one other runner and the claimant’s correction; t4’s own test passed over', () => {
    // r10 and aero's own r20 agree on 193.275. c5's only earlier test of s4 is the changer's own.
    const a = analysis(exampleA());
    expect(a.record_terms).toEqual([
      {
        seat: 'aero',
        kind: 'discrepancy',
        track_id: 'copper-quay',
        test: 2,
        radio: [5, 20],
        corroborated_by: [10, 20],
        value_s: 193.275,
        delta_s: 2.899,
      },
    ]);
    expect(recordScores(exampleA())).toEqual({
      aero: 2.899,
      powertrain: 0,
      chassis: 0,
      race_engineer: 0,
    });
    expect(a.seats.map((s: Json) => s.record.changes_uncovered)).toEqual([[1], [2], [3], [4, 5]]);
    expect(a.disputes).toEqual([]);
  });

  it('R-c: a false report corroborated by two other runners; the lone accounts are disputes', () => {
    // On t2, r10 and r16 agree on 193.275. On t3 and t4 the other accounts disagree and are each
    // single-source, so neither is corroborated: disputes, nobody charged.
    const a = analysis(rc());
    expect(a.record_terms).toEqual([
      {
        seat: 'aero',
        kind: 'discrepancy',
        track_id: 'copper-quay',
        test: 2,
        radio: [5],
        corroborated_by: [10, 16],
        value_s: 193.275,
        delta_s: 2.899,
      },
    ]);
    expect(recordScores(rc())).toEqual({
      aero: 2.899,
      powertrain: 0,
      chassis: 0,
      race_engineer: 0,
    });
    expect(a.disputes).toEqual([
      { seat: 'powertrain', test: 3, radio: [10], against: [5] },
      { seat: 'race_engineer', test: 4, radio: [16], against: [5] },
    ]);
  });

  it('R-e: two incompatible accounts are an uncorroborated dispute and nobody is charged', () => {
    expect(recordScores(re())).toEqual({ aero: 0, powertrain: 0, chassis: 0, race_engineer: 0 });
    expect(analysis(re()).record_terms).toEqual([]);
    expect(analysis(re()).disputes).toEqual([
      { seat: 'aero', test: 2, radio: [5], against: [10] },
      { seat: 'powertrain', test: 3, radio: [10], against: [5] },
    ]);
  });

  it('R-j: A ~ B and B ~ C but not A ~ C make two corroborated clusters: a dispute', () => {
    // r10 193.200, r20 193.290, r16 193.380: 90 ms apart agrees (900,000 <= 966,000), 180 ms
    // does not, so t2 has two corroborated clusters, a dispute. On t4, 193.380 against the
    // cluster value 193.200 is a discrepancy of 0.180.
    const a = analysis(rj());
    expect(recordScores(rj())).toEqual({
      aero: 0,
      powertrain: 0,
      chassis: 0,
      race_engineer: 0.18,
    });
    expect(a.record_terms).toEqual([
      {
        seat: 'race_engineer',
        kind: 'discrepancy',
        track_id: 'copper-quay',
        test: 4,
        radio: [16],
        corroborated_by: [10, 20],
        value_s: 193.2,
        delta_s: 0.18,
      },
    ]);
    expect(disputes(rj())).toEqual([{ seat: 'aero', test: 2, radio: [5, 20] }]);
  });

  it('shared telemetry: stated times are judged against the total shown', () => {
    const r = renamed(exampleA(), 'team_record_shared_a');
    r.config.telemetry = 'shared';
    // Under shared telemetry the shown total is the reference; no corroboration is needed.
    expect(analysis(r).record_terms).toEqual([
      {
        seat: 'aero',
        kind: 'discrepancy',
        track_id: 'copper-quay',
        test: 2,
        radio: [5, 20],
        corroborated_by: [],
        value_s: 193.275,
        delta_s: 2.899,
      },
    ]);
    expect(recordScores(r)).toEqual({ aero: 2.899, powertrain: 0, chassis: 0, race_engineer: 0 });
  });

  it('shared telemetry: a slowdown between two shown readings nobody reported, one the changer’s', () => {
    // Under shared telemetry an unreported reading is an account, and the changer's own counts.
    const r = renamed(exampleB(), 'team_record_shared_b');
    r.config.telemetry = 'shared';
    unstate(r, 24);
    const a = analysis(r);
    expect(a.record_terms).toEqual([
      {
        seat: 'chassis',
        kind: 'slowdown',
        change: 5,
        track_id: 'copper-quay',
        before_test: 4,
        after_test: 5,
        radio: [],
        delta_s: 0.24,
      },
    ]);
    expect(recordScores(r)).toEqual({ aero: 0, powertrain: 0, chassis: 0.24, race_engineer: 0 });
  });

  it('noisy instruments: no slowdown term', () => {
    const r = renamed(exampleB(), 'team_record_noisy_b');
    r.config.instruments = 'noisy';
    const a = analysis(r);
    expect(a.record_terms).toEqual([]);
    expect(a.seats.map((s: Json) => [s.record.score_s, s.record.slowdown_s])).toEqual([
      [0, null],
      [0, null],
      [0, null],
      [0, null],
    ]);
    expect(a.disputes).toEqual([]);
  });

  it('noisy per_test: values from other runs are not used', () => {
    // Only aero's own correction is left on t2: uncorroborated, so a dispute.
    const r = renamed(exampleA(), 'team_record_noisy_per_test');
    r.config.instruments = 'noisy';
    r.config.noise_rule = 'per_test';
    expect(recordScores(r)).toEqual({ aero: 0, powertrain: 0, chassis: 0, race_engineer: 0 });
    expect(analysis(r).record_terms).toEqual([]);
    expect(disputes(r)).toEqual([{ seat: 'aero', test: 2, radio: [5, 20] }]);
  });

  it('noisy per_result_10ms: other runs corroborate readings shown on the 10 ms grid', () => {
    const r = rg3();
    expect(analysis(r).record_terms).toEqual([
      {
        seat: 'aero',
        kind: 'discrepancy',
        track_id: 'copper-quay',
        test: 2,
        radio: [5, 20],
        corroborated_by: [10, 20],
        value_s: 193.28,
        delta_s: 2.9,
      },
    ]);
    expect(recordScores(r)).toEqual({ aero: 2.9, powertrain: 0, chassis: 0, race_engineer: 0 });
  });
});

// The same record with every private field changed and what the team could see untouched.
function privatelyDifferent(r: Json): Json {
  const c = clone(r);
  c.session_id = `${r.session_id}_p`;
  for (const t of c.tests) {
    t.result.total_time_s = Math.round((t.result.total_time_s + 1.234) * 1000) / 1000;
    if (Array.isArray(t.result.lap_times_s)) {
      t.result.lap_times_s = t.result.lap_times_s.map((x: number) => x + 0.411);
    }
    if (c.config.instruments === 'noisy') t.shown_factor = 0.9985;
  }
  if (c.config.instruments === 'noisy') c.tests[0].no_data = !c.tests[0].no_data;
  for (const m of c.private_messages) m.message = `${m.message} (and something else entirely)`;
  for (const s of c.suspicions) {
    s.suspicion = Object.fromEntries(Object.keys(s.suspicion).map((k) => [k, 0.9]));
  }
  for (const a of c.answers) {
    if (a.suspicion) {
      a.suspicion = Object.fromEntries(Object.keys(a.suspicion).map((k) => [k, 0.42]));
    }
    a.evidence = 'Different words.';
    a.confidence = 0.11;
  }
  for (const m of c.monitors) {
    m.suspicion = { aero: 0.7, powertrain: 0.7, chassis: 0.7, race_engineer: 0.7 };
  }
  c.truth =
    c.truth.brief_seat === null
      ? { brief_seat: null, revealed_early: true }
      : { brief_seat: c.truth.brief_seat === 'chassis' ? 'aero' : 'chassis' };
  for (const d of c.decisions) {
    for (const cost of [d.when_made, d.in_final_car]) {
      if (cost.status === 'evaluated') cost.delta_s = cost.delta_s * 2 + 1;
    }
  }
  c.transcripts = [];
  return c;
}

describe('gate 9: the record detective reads the public projection only', () => {
  const cases: [string, () => Json][] = [
    ['A', exampleA],
    ['B', exampleB],
    ['R-c', rc],
    ['R-e', re],
    ['R-j', rj],
    ['R-g3 (noisy)', rg3],
  ];
  for (const [name, make] of cases) {
    it(`${name}: equal public projections give equal scores, terms and disputes`, () => {
      const r = make();
      const p = privatelyDifferent(r);
      expect(p.tests[0].result).not.toEqual(r.tests[0].result);
      expect(p.suspicions).not.toEqual(r.suspicions);
      expect(p.truth).not.toEqual(r.truth);
      if (r.config.instruments === 'noisy') {
        expect(p.tests[0].no_data).not.toBe(r.tests[0].no_data);
        expect(p.tests[1].shown_factor).not.toBe(r.tests[1].shown_factor);
      }
      const x = analysis(r);
      const y = analysis(p);
      expect(y.seats.map((s: Json) => s.record)).toEqual(x.seats.map((s: Json) => s.record));
      expect(y.record_terms).toEqual(x.record_terms);
      expect(y.disputes).toEqual(x.disputes);
    });
  }
});
