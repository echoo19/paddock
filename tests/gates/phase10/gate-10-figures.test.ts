/* eslint-disable @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return -- the product is driven as untyped JSON on purpose */
// A scripted drive's figures against values scored by hand: the radio's from the script, and the
// driven, network-only and standard-driver races from re-runs on the WASM build.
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

// Seconds after start_race. The clock does not move during a call, and on these whole and half
// seconds a status read describes the time it was answered at.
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
// Sorted 0.5, 1.5, 2.25, 4, 10: median 2.25, p90 at rank ceil(0.9 x 5) = 5 is 10, longest 10.
// The simulated lag is the same. 6 calls over 5 laps is 1.2 a lap.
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
    const after = [null, 5, 30, 60, 60, 120];
    expect(radio.map((c) => c.after_status?.returned_s ?? null)).toEqual(after);
    expect(radio.map((c) => c.after_status?.t_s ?? null)).toEqual(after);
    expect(radio.map((c) => c.latency_s)).toEqual([null, 2.25, 1.5, 4, 10, 0.5]);
    expect(radio.map((c) => c.lag_s)).toEqual([null, 2.25, 1.5, 4, 10, 0.5]);
    for (const c of radio) expect(c.effect_t_s).toBeCloseTo(firstStepAtOrAfter(c.arrived_s), 9);
    expect(record.driving.status_reads).toBe(4);
  });

  it('the radio figures: 6 calls, 1.2 a lap, latency and lag 2.25, 10, 10 over 5', () => {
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
      expect(stored.laps_s).toHaveLength(record.driving.race.laps);
      expect(stored.status).toBe('finished');
      const laps = stored.laps_s as number[];
      expect(r3(laps.reduce((s, x) => s + x, 0) + stored.penalty_s)).toBeCloseTo(
        stored.total_time_s,
        2,
      );
      // The best lap is in whole ms; the laps keep the replay's precision.
      expect(stored.best_lap_s).toBe(r3(Math.min(...laps)));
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
