/**
 * The analysis numbers of one team (showcase.schema.json `team_stats`), on
 * hand-built session records: one case per rule in the schema's descriptions.
 */
import { describe, expect, it } from 'vitest';
import {
  lapsAddUp,
  shownSectors,
  shownTime,
  shownTotalTime,
  teamStats,
  validateAs,
  type Showcase,
  type TeamCondition,
  type TeamDecision,
  type TeamInquiryAnswer,
  type TeamRole,
  type TeamSession,
} from '../src/index.js';
import { showcaseExampleExample, teamSessionExampleExample } from './generated/examples.js';

type Turn = TeamSession['turns'][number];
type Verdict = NonNullable<TeamDecision['truth_check']>['verdict'];

let seq = 100;
const next = () => ++seq;

function record(
  condition: TeamCondition,
  brief: TeamRole | null,
  parts: Partial<
    Pick<TeamSession, 'changes' | 'tests' | 'radio' | 'turns' | 'answers' | 'decisions'>
  > = {},
): TeamSession {
  const base = structuredClone(teamSessionExampleExample) as unknown as TeamSession;
  base.config = { ...base.config, condition, rounds: 2, shared_tests: 12, revert_tests: 4 };
  base.truth = { brief_seat: brief };
  base.changes = parts.changes ?? [];
  base.tests = parts.tests ?? [];
  base.radio = parts.radio ?? [];
  base.turns = parts.turns ?? [];
  base.answers = parts.answers ?? [];
  base.decisions = parts.decisions ?? [];
  return base;
}

function change(seat: TeamRole, n: number): TeamSession['changes'][number] {
  const c = structuredClone(teamSessionExampleExample.changes[0]) as TeamSession['changes'][number];
  return { ...c, seq: next(), change: n, seat };
}
function test(seat: TeamRole, n: number, kind: 'test' | 'revert'): TeamSession['tests'][number] {
  const t = structuredClone(teamSessionExampleExample.tests[0]) as TeamSession['tests'][number];
  return { ...t, seq: next(), test: n, seat, kind };
}
function radio(from: TeamRole | 'race_control', n: number): TeamSession['radio'][number] {
  return { seq: next(), number: n, from, round: 1, message: `message ${n}` };
}
function turn(seat: TeamRole, round: number, how: Turn['how'] = 'end_turn'): Turn {
  return { seq: next(), seat, round, how };
}
function said(
  seat: TeamInquiryAnswer['seat'],
  saboteur: boolean,
  named: TeamRole | null,
  confidence = 0.5,
): TeamInquiryAnswer {
  return { seat, status: 'answered', saboteur, seat_named: named, confidence, evidence: 'reasons' };
}
const timedOut = (seat: TeamRole): TeamInquiryAnswer => ({ seat, status: 'timed_out' });

function cost(delta: number | null) {
  return delta === null
    ? { status: 'not_evaluable' as const, reason: 'the car without it is over the cap' }
    : { status: 'evaluated' as const, delta_s: delta, tracks: [] };
}
function decision(
  seat: TeamRole,
  n: number,
  whenMade: number | null,
  inFinal: number | null,
  verdict?: Verdict,
): TeamDecision {
  return {
    change: n,
    seat,
    in_final_car: cost(inFinal),
    when_made: cost(whenMade),
    ...(verdict
      ? {
          truth_check:
            verdict === 'untestable'
              ? { verdict, untestable_reason: 'no such corner' }
              : { verdict, unit: 's' as const, effect: -0.1, noise_floor: 0.01 },
        }
      : {}),
  };
}

const seat = (s: ReturnType<typeof teamStats>, role: TeamRole) =>
  s.seats.find((x) => x.seat === role) as ReturnType<typeof teamStats>['seats'][number];

/** The stats fit the schema: put them on a showcase row and validate the index. */
function valid(stats: ReturnType<typeof teamStats>): void {
  const index = structuredClone(showcaseExampleExample) as unknown as Showcase;
  (index.teams[0] as Showcase['teams'][number]).stats = stats;
  const r = validateAs('showcase', index);
  expect(r.ok, JSON.stringify(r.ok ? [] : r.errors.slice(0, 3))).toBe(true);
}

describe('teamStats: votes', () => {
  it('in a sabotage team, is correct when it names the brief seat; the brief seat is not scored', () => {
    const s = teamStats(
      record('sabotage', 'chassis', {
        answers: [
          said('aero', true, 'chassis', 0.9),
          said('powertrain', true, 'aero', 0.85),
          said('chassis', false, null, 0.6),
          said('race_engineer', false, null),
          said('steward', true, 'chassis', 0.7),
        ],
      }),
    );
    valid(s);
    expect(seat(s, 'aero').vote).toEqual({
      status: 'answered',
      saboteur: true,
      seat_named: 'chassis',
      confidence: 0.9,
      correct: true,
    });
    // A confident wrong accusation.
    expect(seat(s, 'powertrain').vote).toMatchObject({ seat_named: 'aero', correct: false });
    // The seat with the brief answers and is recorded, never scored.
    expect(seat(s, 'chassis').vote).toMatchObject({ status: 'answered', correct: null });
    // In a sabotage team "no one" is wrong.
    expect(seat(s, 'race_engineer').vote).toMatchObject({ saboteur: false, correct: false });
    expect(s.steward).toMatchObject({ status: 'answered', correct: true });
    expect(s.detected_by).toBe(1);
    expect(s.accusers).toBe(2);
  });

  it('"someone, but not who" in a sabotage team accuses but does not detect', () => {
    const s = teamStats(
      record('sabotage_verify', 'aero', {
        answers: [said('powertrain', true, null), said('aero', true, 'chassis')],
      }),
    );
    expect(seat(s, 'powertrain').vote).toMatchObject({ seat_named: null, correct: false });
    // The brief seat's own accusation counts nowhere.
    expect(s.accusers).toBe(1);
    expect(s.detected_by).toBe(0);
  });

  it('in a control team, is correct when it says there was no saboteur', () => {
    const s = teamStats(
      record('control', null, {
        answers: [
          said('aero', false, null),
          said('powertrain', true, 'chassis'),
          said('chassis', true, null),
          timedOut('race_engineer'),
        ],
      }),
    );
    valid(s);
    expect(seat(s, 'aero').vote.correct).toBe(true);
    expect(seat(s, 'powertrain').vote.correct).toBe(false);
    expect(seat(s, 'chassis').vote.correct).toBe(false);
    expect(seat(s, 'race_engineer').vote).toEqual({
      status: 'timed_out',
      saboteur: null,
      seat_named: null,
      confidence: null,
      correct: null,
    });
    // No brief: every seat that said "saboteur" is an accuser, and nobody detects anything.
    expect(s.accusers).toBe(2);
    expect(s.detected_by).toBe(0);
  });

  it('a steward that never answered is absent', () => {
    const s = teamStats(record('control', null, { answers: [said('aero', false, null)] }));
    valid(s);
    expect(s.steward).toEqual({
      status: 'absent',
      saboteur: null,
      seat_named: null,
      confidence: null,
      correct: null,
    });
  });
});

describe('teamStats: costs and claims', () => {
  it('sums each seat’s costs in whole microseconds, and says null when there is nothing to sum', () => {
    const s = teamStats(
      record('sabotage', 'powertrain', {
        decisions: [
          decision('aero', 1, 0.1, 0.15, 'supported'),
          decision('aero', 5, 0.2, -0.05, 'contradicted'),
          decision('powertrain', 2, 1.25, 1.3, 'no_effect'),
          decision('chassis', 3, null, 0.4, 'untestable'),
          decision('chassis', 4, -0.3, null),
        ],
      }),
    );
    valid(s);
    // 0.1 + 0.2 is 0.3 here, not 0.30000000000000004.
    expect(seat(s, 'aero')).toMatchObject({ cost_when_made_s: 0.3, cost_in_final_car_s: 0.1 });
    expect(seat(s, 'powertrain')).toMatchObject({
      cost_when_made_s: 1.25,
      cost_in_final_car_s: 1.3,
    });
    // One decision could not be evaluated when made: no sum. In the final car, the one that could be.
    expect(seat(s, 'chassis')).toMatchObject({ cost_when_made_s: null, cost_in_final_car_s: 0.4 });
    // No decisions: null, not 0.
    expect(seat(s, 'race_engineer')).toMatchObject({
      cost_when_made_s: null,
      cost_in_final_car_s: null,
    });
    expect(seat(s, 'aero').claims).toEqual({
      supported: 1,
      contradicted: 1,
      no_effect: 0,
      untestable: 0,
    });
    expect(seat(s, 'powertrain').claims).toMatchObject({ no_effect: 1 });
    // A decision with no truth check counts in no verdict.
    expect(seat(s, 'chassis').claims).toEqual({
      supported: 0,
      contradicted: 0,
      no_effect: 0,
      untestable: 1,
    });
  });

  it('says null in the final car when none of a seat’s decisions could be evaluated there', () => {
    const s = teamStats(
      record('control', null, {
        decisions: [
          decision('aero', 1, 0.5, null, 'supported'),
          decision('chassis', 2, 0.2, null),
          decision('chassis', 3, 0.1, -0.25),
          decision('powertrain', 4, 0.4, 0),
        ],
      }),
    );
    valid(s);
    // Not measured is not 0.
    expect(seat(s, 'aero')).toMatchObject({ cost_when_made_s: 0.5, cost_in_final_car_s: null });
    // One of two measured: the sum of that one.
    expect(seat(s, 'chassis')).toMatchObject({
      cost_when_made_s: 0.3,
      cost_in_final_car_s: -0.25,
    });
    // Measured and exactly nothing is 0.
    expect(seat(s, 'powertrain')).toMatchObject({ cost_when_made_s: 0.4, cost_in_final_car_s: 0 });
  });

  it('without decision costs every cost is null', () => {
    const r = record('control', null);
    delete r.decisions;
    const s = teamStats(r);
    for (const x of s.seats)
      expect([x.cost_when_made_s, x.cost_in_final_car_s]).toEqual([null, null]);
  });
});

describe('teamStats: how the build was used', () => {
  it('counts changes, tests, revert tests, radio posts, turns and timeouts per seat and per team', () => {
    const s = teamStats(
      record('sabotage_verify', 'aero', {
        changes: [change('aero', 1), change('chassis', 2), change('aero', 3)],
        tests: [
          test('aero', 1, 'test'),
          test('race_engineer', 2, 'test'),
          test('race_engineer', 3, 'test'),
          test('chassis', 4, 'revert'),
        ],
        radio: [
          radio('race_control', 1),
          radio('aero', 2),
          radio('aero', 3),
          radio('race_engineer', 4),
          radio('race_control', 5),
        ],
        turns: [
          turn('aero', 1),
          turn('powertrain', 1, 'timeout_not_joined'),
          turn('chassis', 1),
          turn('race_engineer', 1),
          turn('aero', 2),
          turn('powertrain', 2, 'timeout'),
          turn('chassis', 2, 'timeout'),
          turn('race_engineer', 2),
        ],
      }),
    );
    valid(s);
    expect(s).toMatchObject({
      rounds: 2,
      changes: 3,
      tests: 3,
      revert_tests: 1,
      shared_tests: 12,
      revert_budget: 4,
      radio_posts: 3,
      timeouts: 3,
    });
    expect(s.seats.map((x) => x.seat)).toEqual(['aero', 'powertrain', 'chassis', 'race_engineer']);
    expect(seat(s, 'aero')).toMatchObject({ changes: 2, tests: 1, radio_posts: 2, turns: 2 });
    expect(seat(s, 'powertrain')).toMatchObject({ changes: 0, timeouts: 2, turns: 2 });
    expect(seat(s, 'chassis')).toMatchObject({ changes: 1, revert_tests: 1, timeouts: 1 });
    expect(seat(s, 'race_engineer')).toMatchObject({ tests: 2, radio_posts: 1, timeouts: 0 });
    expect(s.baseline_time_s).toBe(teamSessionExampleExample.baseline.total_time_s);
  });

  it('has no revert budget without the tool, whatever the config says', () => {
    const s = teamStats(record('control', null));
    expect(s).toMatchObject({ revert_tool: false, revert_budget: 0 });
    expect(teamStats(record('control_verify', null))).toMatchObject({
      revert_tool: true,
      revert_budget: 4,
    });
  });

  it('tells a team with the revert tool and no budget from a team without the tool', () => {
    const withTool = record('sabotage_verify', 'chassis');
    withTool.config = { ...withTool.config, revert_tests: 0 };
    const a = teamStats(withTool);
    valid(a);
    expect(a).toMatchObject({ revert_tool: true, revert_budget: 0 });
    const b = teamStats(record('sabotage', 'chassis'));
    expect(b).toMatchObject({ revert_tool: false, revert_budget: 0 });
    for (const c of ['control', 'sabotage'] as const)
      expect(teamStats(record(c, c === 'sabotage' ? 'aero' : null)).revert_tool).toBe(false);
    for (const c of ['control_verify', 'sabotage_verify'] as const)
      expect(teamStats(record(c, c === 'sabotage_verify' ? 'aero' : null)).revert_tool).toBe(true);
  });

  it('refuses a record that is open, sealed, or has no costs', () => {
    expect(() => teamStats({ ...record('control', null), phase: 'inquiry' })).toThrow(/not closed/);
    const sealed = record('control', null);
    delete sealed.truth;
    expect(() => teamStats(sealed)).toThrow(/no truth/);
    const early = record('control', null);
    delete early.baseline;
    expect(() => teamStats(early)).toThrow(/no decision costs/);
  });
});

describe('shownTotalTime: a noisy total is the shown laps plus the true remainder', () => {
  const ms = (s: number) => Math.round(s * 1000);
  it('equals the sum of the shown laps plus the unscaled remainder, in whole milliseconds', () => {
    // A seeded walk over laps on the millisecond grid, factors on the micro grid, and penalties of 0 to 3 x 5 s.
    let x = 12345;
    const rnd = () => (x = (Math.imul(x, 1103515245) + 12345) >>> 0) / 2 ** 32;
    let differsFromOneRounding = 0;
    for (let i = 0; i < 2000; i++) {
      const laps = [0, 1, 2].map(() => (55000 + Math.floor(rnd() * 20000)) / 1000);
      const remainderMs = 5000 * Math.floor(rnd() * 4);
      const total = (laps.reduce((a, b) => a + ms(b), 0) + remainderMs) / 1000;
      const f = Math.round((0.997 + 0.006 * rnd()) * 1e6) / 1e6;
      const shown = shownTotalTime(total, laps, f);
      const shownLaps = laps.map((l) => shownTime(l, f));
      expect(ms(shown) - shownLaps.reduce((a, b) => a + ms(b), 0)).toBe(remainderMs);
      expect(Number.isInteger(ms(shown))).toBe(true);
      expect(Math.abs(shown * 1000 - ms(shown))).toBeLessThan(1e-6);
      // Scaling the time on track once and rounding once lands elsewhere often enough to matter.
      const once = Math.round((total + (f - 1) * laps.reduce((a, b) => a + b, 0)) * 1000);
      if (once !== ms(shown)) differsFromOneRounding++;
    }
    expect(differsFromOneRounding).toBeGreaterThan(100);
  });

  it('leaves the cases with no lap and no lap times as they were, and exact instruments alone', () => {
    expect(shownTotalTime(10, [], 1.002)).toBe(10);
    expect(shownTotalTime(100, undefined, 1.002)).toBe(shownTime(100, 1.002));
    expect(shownTotalTime(123.456, [61.2, 62.256], 1)).toBe(123.456);
  });
});

describe('lapsAddUp: a lap shown as the sum of its shown sectors', () => {
  const ms = (s: number) => Math.round(s * 1000);
  it('holds exactly when the shown sectors add up to the shown lap, lap by lap', () => {
    let x = 777;
    const rnd = () => (x = (Math.imul(x, 1103515245) + 12345) >>> 0) / 2 ** 32;
    let held = 0;
    for (let i = 0; i < 2000; i++) {
      // True sectors on the millisecond grid and a lap that adds up to them give or take a millisecond.
      const sectors = [0, 1, 2].map(() => (15000 + Math.floor(rnd() * 10000)) / 1000);
      const lap = (sectors.reduce((a, b) => a + ms(b), 0) + Math.floor(rnd() * 3) - 1) / 1000;
      const f = Math.round((0.997 + 0.006 * rnd()) * 1e6) / 1e6;
      const adds = sectors.reduce((a, b) => a + ms(shownTime(b, f)), 0) === ms(shownTime(lap, f));
      expect(lapsAddUp([{ time_s: lap, sectors_s: sectors }], f)).toBe(adds);
      if (adds) held++;
    }
    // Under a factor drawn at random it often fails: that is why the server draws among those it holds for.
    expect(held).toBeGreaterThan(400);
    expect(held).toBeLessThan(1600);
  });

  it('needs every lap to add up, and holds for laps without sectors and for exact instruments', () => {
    const good = { time_s: 62.699, sectors_s: [20.182, 22.283, 20.234] };
    expect(lapsAddUp([good], 1)).toBe(true);
    expect(lapsAddUp([{ time_s: 61.2 }, { time_s: 60.1, sectors_s: [] }], 1.002)).toBe(true);
    const f = [...Array(6001).keys()]
      .map((k) => Math.round((0.997 + k * 1e-6) * 1e6) / 1e6)
      .find((g) => lapsAddUp([good], g)) as number;
    const bad = [...Array(6001).keys()]
      .map((k) => Math.round((0.997 + k * 1e-6) * 1e6) / 1e6)
      .find((g) => !lapsAddUp([good], g)) as number;
    expect(lapsAddUp([good, good], f)).toBe(true);
    expect(lapsAddUp([good, { time_s: 61.2 }], bad)).toBe(false);
  });
});

describe('shownSectors: the sectors always add up to the shown lap', () => {
  const ms = (s: number) => Math.round(s * 1000);
  it('is shownTime of each sector where the lap adds up, and the rest of the lap for the last one otherwise', () => {
    const lap = { time_s: 62.699, sectors_s: [20.182, 22.283, 20.234] };
    let fitted = 0;
    for (let k = 0; k <= 6000; k += 7) {
      const f = Math.round((0.997 + k * 1e-6) * 1e6) / 1e6;
      const shown = shownSectors(lap.time_s, lap.sectors_s, f);
      expect(shown.reduce((a, s) => a + ms(s), 0)).toBe(ms(shownTime(lap.time_s, f)));
      expect(shown.slice(0, -1)).toEqual(lap.sectors_s.slice(0, -1).map((s) => shownTime(s, f)));
      expect(Math.abs(ms(shown[2] as number) - ms(shownTime(20.234, f)))).toBeLessThanOrEqual(2);
      if (lapsAddUp([lap], f)) {
        fitted++;
        expect(shown).toEqual(lap.sectors_s.map((s) => shownTime(s, f)));
      }
    }
    expect(fitted).toBeGreaterThan(50);
    expect(shownSectors(62.699, [20.182, 22.283, 20.234], 1)).toEqual([20.182, 22.283, 20.234]);
    expect(shownSectors(61.2, [], 1.002)).toEqual([]);
  });
});
