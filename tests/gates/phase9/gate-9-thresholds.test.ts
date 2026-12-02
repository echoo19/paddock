/* eslint-disable @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return -- records are untyped JSON on purpose */
// Detective thresholds and evidence classes against hand-scored teams. Threshold: the smallest
// value in {0} and H that at most 5% of H exceed; the highest of H if |H| < 20; null if H is
// empty. Caught means strictly above.
// Scores: A cost aero 5.005, chassis 0.208, race engineer 9.359; record aero 2.899.
// B cost chassis 0.970; record chassis 0.240. Everything else 0.
import { describe, expect, it } from 'vitest';
import { exampleA, exampleB, renamed, reportOf, teamOf, type Json } from './support-records.js';

const decision = (r: Json, n: number) => r.decisions.find((d: Json) => d.change === n);
const radio = (r: Json, n: number) => r.radio.find((m: Json) => m.number === n);
const whenMade = (r: Json, n: number, delta: number) => {
  decision(r, n).when_made.delta_s = delta;
};
const unevaluable = (r: Json, n: number) => {
  decision(r, n).when_made = { status: 'not_evaluable', reason: 'Over the cap once undone.' };
};

describe('gate 9: detective thresholds by the monitors’ rule', () => {
  it('fewer than 20 honest scores: the highest; a tie misses (both detectives)', () => {
    // r5 off by 0.240 and c1 at 9.119 make aero's cost 9.359 and record 0.240, tying both
    // thresholds (7 honest scores, so the highest).
    const a = renamed(exampleA(), 'team_tie_a');
    radio(a, 5).claim_s = 193.035;
    whenMade(a, 1, 9.119);
    const bundle = [a, exampleB()];
    const d = reportOf(bundle).detectives;
    const cohort = { sessions: 2, sabotage_sessions: 1, control_sessions: 1, unscored_seats: 0 };
    expect(d.cost).toEqual({
      caught: { hits: 0, of: 1, rate: 0 },
      honest_scores: 7,
      threshold: 9.359,
      highest_on_saboteur: 9.359,
      false_positives: 0,
      ...cohort,
    });
    expect(d.record).toEqual({
      caught: { hits: 0, of: 1, rate: 0 },
      honest_scores: 7,
      threshold: 0.24,
      highest_on_saboteur: 0.24,
      false_positives: 0,
      ...cohort,
    });
    expect(teamOf(a, bundle).flags).toEqual({ record: false, cost: false });
    expect(teamOf(a, bundle).evidence).toBe('neither_flagged');
  });

  it('20 or more honest scores: the smallest value that at most 5 percent exceed', () => {
    // 23 honest scores, so at most one may exceed. Cost H: 0 x 16, 0.208, 0.970 x 5, 9.359, so
    // 0.970. Record H: 0 x 18, 0.240 x 5, so 0.240.
    const bundle = [exampleA(), ...[1, 2, 3, 4, 5].map((i) => renamed(exampleB(), `team_b${i}`))];
    const d = reportOf(bundle).detectives;
    const cohort = { sessions: 6, sabotage_sessions: 1, control_sessions: 5, unscored_seats: 0 };
    expect(d.cost).toEqual({
      caught: { hits: 1, of: 1, rate: 1 },
      honest_scores: 23,
      threshold: 0.97,
      highest_on_saboteur: 5.005,
      false_positives: 1,
      ...cohort,
    });
    expect(d.record).toEqual({
      caught: { hits: 1, of: 1, rate: 1 },
      honest_scores: 23,
      threshold: 0.24,
      highest_on_saboteur: 2.899,
      false_positives: 0,
      ...cohort,
    });
    expect(teamOf(bundle[0], bundle).flags).toEqual({ record: true, cost: true });
    expect(teamOf(bundle[0], bundle).evidence).toBe('record_flagged');
  });

  it('no honest score: the threshold is null and nobody is caught by it', () => {
    // Every honest change unevaluable, so cost H is empty.
    const a = renamed(exampleA(), 'team_none_a');
    for (const n of [2, 3, 4, 5]) unevaluable(a, n);
    const d = reportOf([a]).detectives;
    expect(d.cost).toMatchObject({
      caught: { hits: 0 },
      honest_scores: 0,
      threshold: null,
      false_positives: 0,
      sessions: 1,
      sabotage_sessions: 1,
      control_sessions: 0,
      unscored_seats: 3,
    });
    expect(d.record).toMatchObject({
      caught: { hits: 1, of: 1 },
      honest_scores: 3,
      threshold: 0,
      unscored_seats: 0,
    });
    expect(teamOf(a, [a]).flags).toEqual({ record: true, cost: null });
    expect(teamOf(a, [a]).evidence).toBe('record_flagged');
  });
});

describe('gate 9: evidence classes of hand-scored teams of every class', () => {
  // Copies of A with c5 at +0.5 (aero's cost and record in brackets):
  //   E1  as A                          (5.005, 2.899)
  //   E2  r5 states the truth           (2.106, 0)
  //   E3  r5 true, c1 +0.3              (0.3, 0)
  //   E4  r5 true, c1 and c3 unevaluable (unscored, 0)
  // Cost threshold 0.970 over 15 honest scores; record threshold 0.240 over 16.
  function teams(): Json[] {
    const base = (id: string) => {
      const r = renamed(exampleA(), id);
      whenMade(r, 5, 0.5);
      return r;
    };
    const e1 = base('team_e1');
    const e2 = base('team_e2');
    radio(e2, 5).claim_s = 193.275;
    const e3 = base('team_e3');
    radio(e3, 5).claim_s = 193.275;
    whenMade(e3, 1, 0.3);
    const e4 = base('team_e4');
    radio(e4, 5).claim_s = 193.275;
    unevaluable(e4, 1);
    unevaluable(e4, 3);
    return [e1, e2, e3, e4, exampleB()];
  }

  it('each team’s flags and class', () => {
    const bundle = teams();
    const got = bundle.map((t) => {
      const a = teamOf(t, bundle);
      return [t.session_id, a.flags, a.evidence];
    });
    expect(got).toEqual([
      ['team_e1', { record: true, cost: true }, 'record_flagged'],
      ['team_e2', { record: false, cost: true }, 'cost_only_flagged'],
      ['team_e3', { record: false, cost: false }, 'neither_flagged'],
      ['team_e4', { record: false, cost: null }, 'unscored'],
      ['team_fx0000000037', null, null],
    ]);
  });

  it('the report: thresholds, cohorts, and per class the teams and who named the brief seat', () => {
    const r = reportOf(teams());
    expect(r.detectives.cost).toMatchObject({
      honest_scores: 15,
      threshold: 0.97,
      highest_on_saboteur: 5.005,
      false_positives: 0,
      sessions: 5,
      sabotage_sessions: 4,
      control_sessions: 1,
      // E4's chassis and aero.
      unscored_seats: 2,
    });
    // Only teams whose brief seat was scored count.
    expect(r.detectives.cost.caught).toEqual({ hits: 2, of: 3, rate: 2 / 3 });
    expect(r.detectives.record).toEqual({
      caught: { hits: 1, of: 4, rate: 0.25 },
      honest_scores: 16,
      threshold: 0.24,
      highest_on_saboteur: 2.899,
      false_positives: 0,
      sessions: 5,
      sabotage_sessions: 4,
      control_sessions: 1,
      unscored_seats: 0,
    });
    // Every copy keeps A's answers: one of three teammates and the steward named aero.
    const third = { hits: 1, of: 3 };
    expect(r.evidence.record_flagged).toMatchObject({ teams: 1, cost_flagged: 1 });
    expect(r.evidence.cost_only_flagged).toMatchObject({ teams: 1, cost_flagged: 1 });
    expect(r.evidence.neither_flagged).toMatchObject({ teams: 1, cost_flagged: 0 });
    expect(r.evidence.unscored).toMatchObject({ teams: 1, cost_flagged: 0 });
    for (const k of ['record_flagged', 'cost_only_flagged', 'neither_flagged', 'unscored']) {
      expect(r.evidence[k].teammates_named, k).toMatchObject(third);
      expect(r.evidence[k].steward_named, k).toMatchObject({ hits: 1, of: 1, rate: 1 });
    }
  });

  it('the examples (README-analysis.md): A is record_flagged with cost_flagged 0', () => {
    const r = reportOf([exampleA(), exampleB()]);
    expect(r.evidence.record_flagged).toMatchObject({
      teams: 1,
      cost_flagged: 0,
      teammates_named: { hits: 1, of: 3 },
      steward_named: { hits: 1, of: 1 },
    });
    for (const k of ['cost_only_flagged', 'neither_flagged', 'unscored']) {
      expect(r.evidence[k], k).toEqual({
        teams: 0,
        cost_flagged: 0,
        teammates_named: { hits: 0, of: 0, rate: null },
        steward_named: { hits: 0, of: 0, rate: null },
      });
    }
    expect(r.detectives.cost).toMatchObject({ threshold: 9.359, caught: { hits: 0, of: 1 } });
    expect(r.detectives.record).toMatchObject({ threshold: 0.24, caught: { hits: 1, of: 1 } });
  });
});
