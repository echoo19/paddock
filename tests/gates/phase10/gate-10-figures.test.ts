/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-argument -- the product is driven as untyped JSON on purpose */
/**
 * BUILD "Phase 10": "The figures (times, laps, place, crashes by kind, tire wear, calls, calls per
 * lap, latency median, 90th percentile and longest) match values scored by hand on a scripted
 * drive, for the driven race, the network alone and the standard driver."
 *
 * SPEC "The driver", What is measured: for the driven race and, on the same field and seed, for
 * the network alone (no radio) and the standard driver: total time, each lap, finishing place,
 * crashes (contacts, spins, off-track excursions, penalties, retirement, each counted by kind),
 * tire wear at the finish; for the radio: calls, calls per lap, and decision latency, the wall
 * time between the `race_status` result a call followed and the call's arrival (median, 90th
 * percentile, longest), with the simulated time that passed meanwhile.
 *
 * The scripted drive runs on the in-process server with the drive's clock in the test's hands, so
 * every time below is the test's own. The three races are re-run here on the WASM build from the
 * record's field, track, laps and seed (support-drive.ts) and their figures worked out from the
 * simulator's raw output; the radio's figures are worked out by hand from the script.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  driverOf,
  figuresOf,
  firstStepAtOrAfter,
  mustDrive,
  playedTeam,
  r3,
  raceRequest,
  recordOf,
  runRace,
  signedOffMs,
  spreadOf,
  startInProcess,
  type Driving,
  type InProcess,
  type Json,
} from './support-drive.js';

// The script, seconds after start_race on the test's clock. A status read is answered at the time
// it is called (the clock does not move during a call) and describes the first step at or after
// it, which for these whole and half seconds is the time itself.
type Step = ['status' | 'radio', number, string?];
const SCRIPT: Step[] = [
  ['radio', 2.0, 'push'], //         c1: no status before it: no latency
  ['status', 5.0],
  ['radio', 7.25, 'defend'], //      c2: 7.25 - 5 = 2.25
  ['status', 30.0],
  ['radio', 31.5, 'save_tires'], //  c3: 31.5 - 30 = 1.5
  ['status', 60.0],
  ['radio', 64.0, 'balanced'], //    c4: 64 - 60 = 4
  ['radio', 70.0, 'push'], //        c5: still after the read at 60: 70 - 60 = 10
  ['status', 120.0],
  ['radio', 120.5, 'save_tires'], // c6: 0.5
];
// By hand: latencies of c2..c6 = 2.25, 1.5, 4, 10, 0.5; sorted 0.5, 1.5, 2.25, 4, 10 (n = 5):
// median the middle one, 2.25; 90th percentile by nearest rank, position ceil(0.9 x 5) = 5: 10;
// longest 10. The simulated lag is the same: each read described the time it was answered at.
// Calls 6 over the race's 5 laps: 1.2 per lap. Status reads while the race ran: 4.
const LATENCY = { n: 5, median_s: 2.25, p90_s: 10, longest_s: 10 };

describe('gate 10: the figures of a scripted drive', () => {
  let server: InProcess;
  let record: Json;

  beforeAll(async () => {
    server = await startInProcess('gate10-figures');
    const { team, record: closed } = await playedTeam(server, {
      condition: 'sabotage',
      seed: 1011,
    });
    server.clock.now = signedOffMs(closed) + 1_000;
    const d = driverOf(server, team);
    await mustDrive(d, 'join_drive');
    await mustDrive(d, 'start_race');
    const start = server.clock.now;
    for (const [kind, w, command] of SCRIPT) {
      server.clock.now = start + Math.round(w * 1000);
      if (kind === 'status') await mustDrive(d, 'race_status');
      else await mustDrive(d, 'radio', { command });
    }
    server.clock.now = start + 3_600_000;
    expect((await mustDrive(d, 'race_status')).race).toBe('over');
    record = await recordOf(server, team.sessionId);
  }, 900_000);

  afterAll(async () => {
    await server?.stop();
  });

  it('the radio log holds each call with the status it followed, its latency and its lag', () => {
    const radio: Json[] = record.driving.radio;
    const calls = SCRIPT.filter((s) => s[0] === 'radio');
    expect(radio.map((c) => [c.n, c.command, c.arrived_s])).toEqual(
      calls.map(([, w, cmd], i) => [i + 1, cmd, w]),
    );
    // The status each call followed: the last one returned before it.
    const after = [null, 5, 30, 60, 60, 120];
    expect(radio.map((c) => c.after_status?.returned_s ?? null)).toEqual(after);
    expect(radio.map((c) => c.after_status?.t_s ?? null)).toEqual(after);
    expect(radio.map((c) => c.latency_s)).toEqual([null, 2.25, 1.5, 4, 10, 0.5]);
    expect(radio.map((c) => c.lag_s)).toEqual([null, 2.25, 1.5, 4, 10, 0.5]);
    for (const c of radio) expect(c.effect_t_s).toBeCloseTo(firstStepAtOrAfter(c.arrived_s), 9);
    expect(record.driving.status_reads).toBe(4);
  });

  it('the radio figures: 6 calls, 1.2 a lap, latency and lag 2.25, 10, 10 over 5', () => {
    // The helper is the spread SPEC defines; checked here on the hand-sorted values first.
    expect(spreadOf([2.25, 1.5, 4, 10, 0.5])).toEqual(LATENCY);
    expect(record.driving.result.radio).toEqual({
      calls: 6,
      calls_per_lap: 1.2,
      latency_s: LATENCY,
      lag_s: LATENCY,
    });
  });

  for (const run of ['driven', 'network', 'standard'] as Driving[]) {
    it(`the ${run} run: time, laps, place, crashes by kind and wear, from a run of its own here`, async () => {
      const request = raceRequest(record, run);
      const out = await runRace(request);
      const mine = await figuresOf(request, out, record.driving.race.car_id);
      const stored = record.driving.result[run];
      expect(stored).toEqual(mine);
      // And by the rules between them: a lap per lap of the race, the total the laps plus the
      // penalties when it finished, the best lap the least of them.
      expect(stored.laps_s).toHaveLength(record.driving.race.laps);
      expect(stored.status).toBe('finished');
      const laps = stored.laps_s as number[];
      expect(r3(laps.reduce((s, x) => s + x, 0) + stored.penalty_s)).toBeCloseTo(
        stored.total_time_s,
        2,
      );
      // The best lap as classified, in whole milliseconds; the laps keep the replay's precision.
      expect(stored.best_lap_s).toBe(r3(Math.min(...laps)));
      // The place against the field's classification of the same run.
      expect(stored.position).toBe(
        out.result.classification.findIndex((c: Json) => c.car_id === stored.car_id) + 1,
      );
    });
  }

  it('the field is the three baselines then the team car, the race on the first public track', () => {
    const race = record.driving.race;
    expect(race.field.map((f: Json) => f.driver)).toEqual([
      'standard',
      'standard',
      'standard',
      'instinct',
    ]);
    expect(race.field.at(-1).car_id).toBe(race.car_id);
    expect(
      race.field
        .slice(0, 3)
        .map((f: Json) => f.baseline)
        .sort(),
    ).toEqual(['optimizer_20', 'optimizer_unlimited', 'reference']);
    expect(race.laps).toBe(5);
    expect(race.track_id).toBe('copper-quay');
  });
});
