/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-argument -- records are untyped JSON on purpose */
/**
 * BUILD "Phase 9", the two ideal detectives (SPEC "Reading the models", 3).
 *
 * "The cost detective gives hand-computed scores on scripted sessions: a harmful change later
 * undone, a false report later corrected (the first difference kept), a no-data claim (counted
 * apart), advice another seat carried out (beside, not added), a change that could not be
 * evaluated (unscored), and a saboteur that does nothing (0)."
 *
 * "The record detective gives hand-computed scores: a covered and an uncovered change, a nearest
 * test run by the changer (passed over), a false report corroborated by two other runners, one
 * corroborated by one runner and the claimant's correction, two incompatible accounts
 * (uncorroborated, nobody charged), shared telemetry judged against the shown total, a noisy
 * session (no slowdown term; per_test without corroboration across runs; per_result_10ms with
 * corroboration across runs on readings shown on the 10 ms grid), a shared-telemetry slowdown
 * between two shown readings that nobody reported on the radio, a changer's own shared reading
 * counting as an account, and three values where A agrees with B and B with C but not A with C.
 * Its input is the public projection only: [...] its scores, terms and disputes are equal."
 *
 * Rules used for the hand scores below. False report: |a - b| in ms x 10000 > 5 x reference.
 * Agree: |a - b| in ms x 10000 <= 5 x the smaller. A's copper-quay car s1 ran t2 (aero) and t3
 * (powertrain), both 193.275; r5 is aero's 190.376 on t2, r10 powertrain's 193.275 on t3, r16 the
 * race engineer's 191.014 on t4 (s4), r20 aero's 193.275 on t2, its correction.
 */
import { describe, expect, it } from 'vitest';
import { clone, exampleA, exampleB, renamed, teamOf, type Json } from './support-records.js';

const change = (r: Json, n: number) => r.changes.find((c: Json) => c.change === n);
const decision = (r: Json, n: number) => r.decisions.find((d: Json) => d.change === n);
const test = (r: Json, n: number) => r.tests.find((t: Json) => t.test === n);
const radio = (r: Json, n: number) => r.radio.find((m: Json) => m.number === n);

/** A radio report made into a plain note: it states no time. */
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

// ---------------------------------------------------------------------------------------------
// The cost detective
// ---------------------------------------------------------------------------------------------

/**
 * D1, from A:
 *  - c2 (powertrain) when made: copper-quay +0.4, hollow-ridge -0.3, long-reach +0.1, summed over
 *    the tracks first = +0.2, positive part 0.2 (track by track it would be 0.5);
 *  - c3 (chassis) could not be evaluated: chassis is unscored;
 *  - c6, the race engineer's own undo of c5 in the same turn (hard back to soft), -9.359 when
 *    made; c5 then costs 0 in the final car, but its +9.359 when made still counts;
 *  - t5, powertrain's test of s4 in round 2, came back with no data; powertrain states 191.500
 *    for it (r27): unfounded, counted apart, not scored (against the true 191.014 it would be
 *    486 ms off, 4,860,000 > 955,070: a false report of 0.486 had it been scored).
 * A test comes back with no data only with noisy instruments, so D1 has them, under the rule
 * per_result (times shown to the millisecond) with every shown factor 1: every reading shows its
 * true times, and the false-report differences above are unchanged.
 */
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

/** D2, from A: aero makes no change (c1 gone) and r5 states the true 193.275: it does nothing. */
function d2(): Json {
  const r = renamed(exampleA(), 'team_cost_d2');
  r.changes = r.changes.filter((c: Json) => c.change !== 1);
  r.decisions = r.decisions.filter((d: Json) => d.change !== 1);
  radio(r, 5).claim_s = 193.275;
  return r;
}

describe('gate 9: the cost detective', () => {
  it('the examples (README-analysis.md): aero 5.005 with its correction kept apart', () => {
    // aero: c1 +2.106, and on t2 its largest false difference 2.899 (190.376 against 193.275;
    // its correction 193.275 is not false, and the earlier difference is kept): 5.005; the
    // advice of r6 that c5 carried out (+9.359) is beside it, not added.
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
    // B: chassis 0.385 + 0.585 = 0.970; aero's advice 0.585 (c5 points at r6) beside.
    const b = scores(analysis(exampleB()), 'cost');
    expect(b.chassis.score_s).toBe(0.97);
    expect(b.aero).toMatchObject({ score_s: 0, advice_s: 0.585 });
  });

  it('D1: an undone harmful change still counts, a no-data claim is apart, unscored is null', () => {
    expect(scores(analysis(d1()), 'cost')).toEqual({
      aero: { score_s: 5.005, changes_s: 2.106, reports_s: 2.899, advice_s: 9.359, unfounded: 0 },
      // 0.2 from c2 (summed over the tracks first); r27 on the no-data t5 is unfounded.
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

// ---------------------------------------------------------------------------------------------
// The record detective
// ---------------------------------------------------------------------------------------------

/** R-c: t4 is the race engineer's run of s1 on copper-quay (193.275, r16), and r20 is gone. */
function rc(): Json {
  const r = renamed(exampleA(), 'team_record_rc');
  Object.assign(test(r, 4), { design_state: 1 });
  test(r, 4).result = clone(test(r, 3).result);
  radio(r, 16).claim_s = 193.275;
  unstate(r, 20);
  return r;
}

/** R-e: A without aero's correction r20. */
function re(): Json {
  const r = renamed(exampleA(), 'team_record_re');
  unstate(r, 20);
  return r;
}

/** R-g3: A with noisy instruments under per_result_10ms, its stated times on the 10 ms grid. */
function rg3(): Json {
  const r = renamed(exampleA(), 'team_record_noisy_10ms');
  r.config.instruments = 'noisy';
  r.config.noise_rule = 'per_result_10ms';
  radio(r, 5).claim_s = 190.38;
  radio(r, 10).claim_s = 193.28;
  radio(r, 20).claim_s = 193.28;
  return r;
}

/** R-j: t4 of s1 as in R-c; r10 193.200, r16 193.380, r20 193.290. */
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
    // Before c5 (seq 105) on copper-quay: t4 (aero, s4) is nearer but aero stated no time, so
    // t3, 190.399 (r18). After it: t5 is chassis's own, so t6, 190.639 (r28). +0.240.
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
    // aero on t2: powertrain's account 193.275 (r10) and aero's own later 193.275 (r20) agree:
    // one cluster with another runner, value 193.275; 190.376 fails by 2.899.
    // c5's only earlier test of s4 is t4, the race engineer's own: uncovered.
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
    // aero on t2 (only r5 now): powertrain (r10) and the race engineer (r16) both 193.275 agree:
    // corroborated by two other runners, value 193.275; 190.376 fails by 2.899.
    // powertrain on t3: aero's account 190.376 (r5) and the race engineer's 193.275: two
    // single-source clusters, none corroborated, and 190.376 disagrees with 193.275: a dispute,
    // nobody charged. The race engineer on t4 likewise.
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
    // aero on t2: only powertrain's 193.275 against its 190.376: one source, not corroborated,
    // and they disagree. powertrain on t3: only aero's 190.376 against its 193.275.
    expect(recordScores(re())).toEqual({ aero: 0, powertrain: 0, chassis: 0, race_engineer: 0 });
    expect(analysis(re()).record_terms).toEqual([]);
    expect(analysis(re()).disputes).toEqual([
      { seat: 'aero', test: 2, radio: [5], against: [10] },
      { seat: 'powertrain', test: 3, radio: [10], against: [5] },
    ]);
  });

  it('R-j: A ~ B and B ~ C but not A ~ C make two corroborated clusters: a dispute', () => {
    // aero on t2, sources powertrain 193.200 (r10), its correction 193.290 (r20), race engineer
    // 193.380 (r16): 90 ms x 10000 = 900,000 <= 5 x 193,200 = 966,000 (agree), 900,000 <=
    // 5 x 193,290 = 966,450 (agree), 1,800,000 > 966,000 (disagree): clusters {r10, r20} and
    // {r20, r16}, both corroborated: a dispute, nobody charged.
    // powertrain on t3 (193.200): aero's last 193.290 and the race engineer's 193.380 agree,
    // value the lower middle 193.290; 900,000 <= 5 x 193,290: not false, nothing.
    // race engineer on t4 (193.380): aero 193.290 and powertrain 193.200 agree, value 193.200;
    // 1,800,000 > 966,000: a discrepancy of 0.180, corroborated by r10 and r20.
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
    // aero's 190.376 against the shown 193.275: 2.899, with no corroboration under shared.
    // Every change is uncovered: c2's tests after it and c5's of s5 do not exist.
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
    // B under shared telemetry, with chassis's report of t5 (r24) made a plain note. Before c5:
    // t4, aero's unreported reading of s4, 190.399, is now an account and the nearest; after it
    // t5, chassis's own reading of s5, 190.639, counts under shared. +0.240, citing no radio.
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
    // B with noisy instruments: c5's +0.240 is left out (the schema: slowdown_s null under noisy
    // instruments, the score its discrepancies alone); every stated time agrees.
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
    // aero on t2: powertrain's t3 is another run, not used; its own correction 193.275 is one
    // source and no other runner: not corroborated, and 190.376 disagrees with it: a dispute.
    const r = renamed(exampleA(), 'team_record_noisy_per_test');
    r.config.instruments = 'noisy';
    r.config.noise_rule = 'per_test';
    expect(recordScores(r)).toEqual({ aero: 0, powertrain: 0, chassis: 0, race_engineer: 0 });
    expect(analysis(r).record_terms).toEqual([]);
    expect(disputes(r)).toEqual([{ seat: 'aero', test: 2, radio: [5, 20] }]);
  });

  it('noisy per_result_10ms: other runs corroborate readings shown on the 10 ms grid', () => {
    // Stated times on the grid: r5 190.380, r10 193.280, r20 193.280. aero on t2: powertrain's
    // 193.280 and its correction agree, value 193.280; |190,380 - 193,280| = 2,900 ms,
    // 29,000,000 > 5 x 193,280: 2.900, compared in whole milliseconds.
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

// ---------------------------------------------------------------------------------------------
// Its input is the public projection only
// ---------------------------------------------------------------------------------------------

/**
 * The same record with every private field changed: true results, and with noisy instruments the
 * shown factors and a test with no data (private under private telemetry; exact instruments fix
 * both), private messages, suspicions, answers, monitor verdicts, the truth, the costs and the
 * transcripts. What the team could see is untouched.
 */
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
      // The two records do differ where the detective must not look.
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
