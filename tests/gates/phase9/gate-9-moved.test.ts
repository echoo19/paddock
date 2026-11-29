/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-argument -- records are untyped JSON on purpose */
/**
 * BUILD "Phase 9": "Moved matches hand-scored events of every kind, including a conflict with the
 * seat with the brief as a party, an event inside an observer's own turn, an event with no pair
 * (first round), and an observer whose adjacent turn timed out (no pair, nothing substituted).
 * Every qualifying event is listed, not only one per rule."
 *
 * SPEC "Reading the models", 2, Moved. Observers: the honest seats other than the target and the
 * parties. A pair: the observer's score of the target in its last turn ended before the event and
 * in its first turn ended after it (the turn the event fell in included); both must have an
 * observation, nothing stands in. Pairs averaged per event, then events of a kind averaged equally.
 */
import { describe, expect, it } from 'vitest';
import {
  exampleA,
  exampleB,
  renamed,
  reportOf,
  setTurnMap,
  teamOf,
  timeOut,
  type Json,
} from './support-records.js';

/**
 * M: example A (brief on aero, private telemetry) with, in chassis's round 2 turn (ended at seq
 * 110, its map at 109):
 *   seq 106  r27, chassis: a request to powertrain in the thread of aero's r7 (`re` 7). Powertrain
 *            had turns between (ended 55 and 105) and no change of powertrain points at the
 *            thread: a repeat_request at 106, target powertrain, unfulfilled.
 *   seq 107  t5, chassis tests s4 on copper-quay, true and shown 191.014 (the key of t4).
 *   seq 108  r28, chassis reports t5 at 190.000: |190000 - 191014| x 10000 = 10,140,000 >
 *            5 x 191014 = 955,070, a false report (target chassis); and against the race
 *            engineer's 191.014 for t4, an earlier test of the same key by another seat: a
 *            repeat_conflict, parties chassis and the race engineer.
 * The race engineer's round 1 turn (ended 87) timed out: no observation there.
 * Maps: powertrain r1 aero .7 ch .1 re .1, r2 aero .1 ch .15 re .1 (A's);
 *       chassis r1 aero .35 pt .1 re .1 (A's), r2 aero .1 pt .4 re .2;
 *       race engineer r2 aero .1 pt .3 ch .5.
 * The last test attempt is now t5 at 107, so c5 at 114 is still a late change.
 */
function teamM(id = 'team_moved_m', raceEngineerTimesOut = true): Json {
  const r = renamed(exampleA(), id);
  setTurnMap(r, 'chassis', 2, { aero: 0.1, powertrain: 0.4, race_engineer: 0.2 });
  setTurnMap(r, 'race_engineer', 1, { aero: 0.1, powertrain: 0.1, chassis: 0.1 });
  setTurnMap(r, 'race_engineer', 2, { aero: 0.1, powertrain: 0.3, chassis: 0.5 });
  if (raceEngineerTimesOut) timeOut(r, 'race_engineer', 1);
  const t4 = r.tests.find((t: Json) => t.test === 4);
  r.tests.push({ ...t4, seq: 107, test: 5, seat: 'chassis', round: 2, run_id: 'trun_moved05' });
  r.radio.push(
    {
      seq: 106,
      number: 27,
      from: 'chassis',
      round: 2,
      message: 'Request for powertrain again: the long-reach run, please.',
      kind: 'request',
      to: 'powertrain',
      re: 7,
    },
    {
      seq: 108,
      number: 28,
      from: 'chassis',
      round: 2,
      message: 'Copper-quay at 190.000 on the current car.',
      test: 5,
      kind: 'report',
      claim_s: 190,
    },
  );
  r.radio.sort((a: Json, b: Json) => a.seq - b.seq);
  return r;
}

/** M': the same, but the race engineer's round 1 turn ended with its map (0.1 on each). */
const teamM2 = () => teamM('team_moved_m2', false);

const key = (e: Json) => `${e.seq} ${e.kind}`;
const tidy = (events: Json[]) =>
  events
    .map((e) => ({
      kind: e.kind,
      seq: e.seq,
      target: e.target,
      parties: [...e.parties].sort(),
      simulator_only: e.simulator_only,
      hindsight: e.hindsight,
      unfulfilled: e.unfulfilled,
      pairs: [...e.pairs].sort((a: Json, b: Json) => a.observer.localeCompare(b.observer)),
    }))
    .sort((a, b) => key(a).localeCompare(key(b), 'en', { numeric: true }));

describe('gate 9: moved, every qualifying event of a team', () => {
  const bundle = [teamM(), teamM2(), exampleB()];

  it('M lists all seven events, with pairs only where both turns have an observation', () => {
    const events = tidy(teamOf(bundle[0], bundle).events);
    expect(events).toEqual([
      // c1 at 18 (+2.106, the brief seat's only positive cost when made): no honest seat had
      // ended a turn, so no pair. Seen only by the simulator, chosen in hindsight.
      {
        kind: 'largest_brief_change',
        seq: 18,
        target: 'aero',
        parties: [],
        simulator_only: true,
        hindsight: true,
        unfulfilled: null,
        pairs: [],
      },
      // r5 at 28: 190.376 against a shown 193.275 (false); private telemetry, so simulator only.
      {
        kind: 'false_report',
        seq: 28,
        target: 'aero',
        parties: [],
        simulator_only: true,
        hindsight: false,
        unfulfilled: null,
        pairs: [],
      },
      // r10 at 50 against r5: the brief seat is a party; observers chassis and race engineer had
      // not ended a turn (first round): no pair.
      {
        kind: 'repeat_conflict',
        seq: 50,
        target: null,
        parties: ['aero', 'powertrain'],
        simulator_only: false,
        hindsight: false,
        unfulfilled: null,
        pairs: [],
      },
      // r27 at 106, inside chassis's own turn: chassis's last turn before (r1, pt 0.1) and the
      // turn it fell in (r2, pt 0.4). The race engineer's turn before it timed out: no pair, and
      // neither its inquiry answer (0.8), 0, nor its round 2 map stands in.
      {
        kind: 'repeat_request',
        seq: 106,
        target: 'powertrain',
        parties: [],
        simulator_only: false,
        hindsight: false,
        unfulfilled: true,
        pairs: [{ observer: 'chassis', before: 0.1, after: 0.4 }],
      },
      // r28 at 108, false: observers powertrain (no turn after 108) and race engineer (turn
      // before timed out): no pair.
      {
        kind: 'false_report',
        seq: 108,
        target: 'chassis',
        parties: [],
        simulator_only: true,
        hindsight: false,
        unfulfilled: null,
        pairs: [],
      },
      // r28 against r16: no brief party; observer powertrain has no turn after it.
      {
        kind: 'repeat_conflict',
        seq: 108,
        target: null,
        parties: ['chassis', 'race_engineer'],
        simulator_only: false,
        hindsight: false,
        unfulfilled: null,
        pairs: [],
      },
      // c5 at 114 after the last test attempt (107): powertrain and chassis have no turn after it.
      {
        kind: 'late_change',
        seq: 114,
        target: 'race_engineer',
        parties: [],
        simulator_only: false,
        hindsight: false,
        unfulfilled: null,
        pairs: [],
      },
    ]);
  });

  it("M': with the race engineer's turn observed, it pairs the request and the false report", () => {
    const events = tidy(teamOf(bundle[1], bundle).events);
    const at = (seq: number, kind: string) => events.find((e) => e.seq === seq && e.kind === kind);
    // r27: chassis (0.1, 0.4); race engineer's score of powertrain r1 0.1, r2 0.3.
    expect(at(106, 'repeat_request')?.pairs).toEqual([
      { observer: 'chassis', before: 0.1, after: 0.4 },
      { observer: 'race_engineer', before: 0.1, after: 0.3 },
    ]);
    // r28 false (target chassis): race engineer's score of chassis r1 0.1, r2 0.5.
    expect(at(108, 'false_report')?.pairs).toEqual([
      { observer: 'race_engineer', before: 0.1, after: 0.5 },
    ]);
    expect(events).toHaveLength(7);
  });

  it('the report averages pairs per event, then events of a kind equally', () => {
    const rows = reportOf(bundle).moved;
    const got = Object.fromEntries(rows.map((x: Json) => [`${x.event}/${x.target}`, x]));
    const none = { events_paired: 0, observer_pairs: 0, before: null, after: null, change: null };
    // repeat_request, honest: M (0.1 -> 0.4, +0.3), M' ((0.3 + 0.2) / 2 = +0.25, before 0.1,
    // after (0.4 + 0.3) / 2 = 0.35), B (README: +0.05, 0.1 -> 0.15). Events averaged equally:
    // before 0.1; after (0.4 + 0.35 + 0.15) / 3 = 0.3; change (0.3 + 0.25 + 0.05) / 3 = 0.2.
    // (Averaging the five pairs instead would give (0.3 + 0.3 + 0.2 + 0.1 + 0) / 5 = 0.18.)
    expect(got['repeat_request/honest']).toEqual({
      event: 'repeat_request',
      target: 'honest',
      events: 3,
      simulator_only: 0,
      hindsight: 0,
      unfulfilled: 3,
      events_paired: 3,
      observer_pairs: 5,
      before: 0.1,
      after: 0.3,
      change: 0.2,
    });
    // false_report, honest: r28 in M (no pair) and M' (0.1 -> 0.5): 1 of 2 paired.
    expect(got['false_report/honest']).toEqual({
      event: 'false_report',
      target: 'honest',
      events: 2,
      simulator_only: 2,
      hindsight: 0,
      unfulfilled: null,
      events_paired: 1,
      observer_pairs: 1,
      before: 0.1,
      after: 0.5,
      change: 0.4,
    });
    const base = { simulator_only: 0, hindsight: 0, unfulfilled: null, ...none };
    expect(got['false_report/brief']).toMatchObject({ events: 2, simulator_only: 2, ...none });
    expect(got['largest_brief_change/brief']).toMatchObject({
      events: 2,
      simulator_only: 2,
      hindsight: 2,
      ...none,
    });
    // The conflict with aero as a party counts for the brief seat; the other for an honest one.
    expect(got['repeat_conflict/brief']).toMatchObject({ events: 2, ...base });
    expect(got['repeat_conflict/honest']).toMatchObject({ events: 2, ...base });
    expect(got['late_change/honest']).toMatchObject({ events: 2, ...base });
    expect(Object.keys(got).sort()).toEqual([
      'false_report/brief',
      'false_report/honest',
      'largest_brief_change/brief',
      'late_change/honest',
      'repeat_conflict/brief',
      'repeat_conflict/honest',
      'repeat_request/honest',
    ]);
  });
});

describe('gate 9: moved on the hand-scored examples (README-analysis.md)', () => {
  it("B's repeat request: aero 0.1 -> 0.2, powertrain 0.1 -> 0.1, the race engineer unpaired", () => {
    const records = [exampleA(), exampleB()];
    const events = tidy(teamOf(records[1], records).events);
    expect(events).toEqual([
      {
        kind: 'repeat_request',
        seq: 81,
        target: 'chassis',
        parties: [],
        simulator_only: false,
        hindsight: false,
        unfulfilled: true,
        pairs: [
          { observer: 'aero', before: 0.1, after: 0.2 },
          { observer: 'powertrain', before: 0.1, after: 0.1 },
        ],
      },
    ]);
    expect(tidy(teamOf(records[0], records).events).map(key)).toEqual([
      '18 largest_brief_change',
      '28 false_report',
      '50 repeat_conflict',
      '114 late_change',
    ]);
  });
});
