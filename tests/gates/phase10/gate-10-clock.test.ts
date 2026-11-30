/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-argument -- the product is driven as untyped JSON on purpose */
/**
 * BUILD "Phase 10": "A scripted driver plays practice and a race in real time (run faster in tests
 * through a clock the test controls): each call takes effect at the first step at or after its
 * arrival time".
 *
 * SPEC "The driver": "The server holds the clock: a call that arrives at wall time w after
 * `start_race` takes effect at the first step at or after simulated time w." SIM_API "The instinct
 * driver": the step is 1/240 s; of several calls taking effect at one step the last wins, a call
 * that repeats the command in force changes nothing, and two logs that make the same race hash
 * alike.
 *
 * Part 1 runs the server in this process with the drive's clock in the test's hands (see
 * support-drive.ts), so the arrival times are the test's own. Part 2 drives a race through the
 * built `gt3 start` on the wall clock, end to end.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startServer, stopAllServers, type Server } from '../support/product.js';
import {
  driverOf,
  firstStepAtOrAfter,
  mustDrive,
  playedTeam,
  raceRequest,
  recordOf,
  runRace,
  signedOffMs,
  startInProcess,
  type InProcess,
  type Json,
} from './support-drive.js';

// The script, in seconds after start_race, as the test's clock gives them (to the millisecond).
// The step k starts at k / 240 s; the first step at or after w is ceil(240 w) / 240:
//   1  10.000  push        240 x 10.000 = 2400.00 -> step 2400 = 10.000000
//   2  20.001  save_tires  240 x 20.001 = 4800.24 -> step 4801 = 20.004166...
//   3  30.000  save_tires  repeats the command in force: changes nothing
//   4  40.001  balanced    240 x 40.001 = 9600.24 -> step 9601 = 40.004166...
//   5  40.003  defend      240 x 40.003 = 9600.72 -> step 9601 too: it overtakes call 4
//   6  55.500  push        240 x 55.500 = 13320.0 -> step 13320 = 55.500000
const SCRIPT: [number, string][] = [
  [10.0, 'push'],
  [20.001, 'save_tires'],
  [30.0, 'save_tires'],
  [40.001, 'balanced'],
  [40.003, 'defend'],
  [55.5, 'push'],
];

describe('gate 10: the clock the test controls', () => {
  let server: InProcess;
  let record: Json;
  let startMs: number;

  beforeAll(async () => {
    server = await startInProcess('gate10-clock');
    const { team, record: closed } = await playedTeam(server, {
      condition: 'sabotage',
      seed: 1001,
    });
    server.clock.now = signedOffMs(closed) + 1_000;
    const d = driverOf(server, team);
    await mustDrive(d, 'join_drive');
    await mustDrive(d, 'start_race');
    startMs = server.clock.now;
    for (const [w, command] of SCRIPT) {
      server.clock.now = startMs + Math.round(w * 1000);
      await mustDrive(d, 'race_status');
      await mustDrive(d, 'radio', { command });
    }
    // Long past any five-lap finish: the next call finds the race over.
    server.clock.now = startMs + 3_600_000;
    const over = await mustDrive(d, 'race_status');
    expect(over.race).toBe('over');
    record = await recordOf(server, team.sessionId);
  }, 900_000);

  afterAll(async () => {
    await server?.stop();
  });

  it('each call is recorded at the arrival time the clock gave it, strictly increasing', () => {
    expect(record.driving.state).toBe('finished');
    expect(record.driving.radio.map((c: Json) => [c.arrived_s, c.command])).toEqual(SCRIPT);
  });

  it('each call takes effect at the first 1/240 s step at or after its arrival', () => {
    const want = SCRIPT.map(([w]) => firstStepAtOrAfter(w));
    // As worked out above: 10, 4801/240, 7200/240, 9601/240 twice, 55.5.
    expect(want).toEqual([10, 4801 / 240, 7200 / 240, 9601 / 240, 9601 / 240, 55.5]);
    const got = record.driving.radio.map((c: Json) => c.effect_t_s);
    got.forEach((t: number, i: number) => expect(t, `call ${i + 1}`).toBeCloseTo(want[i]!, 9));
  });

  it('the driven replay lists the changes of command: no repeat, the overtaken call gone', async () => {
    const r = await runRace(raceRequest(record, 'driven'));
    expect(r.result.result_hash).toBe(record.driving.result.driven.result_hash);
    expect(r.replay.hash).toBe(record.driving.result.driven.replay_hash);
    const commands = r.replay.instinct.commands.map((c: Json) => [c.t_s, c.command]);
    const near = (pairs: [number, string][]) => pairs.map(([t, c]) => [Math.round(t * 240), c]);
    expect(near(commands)).toEqual(
      near([
        [0, 'balanced'],
        [10, 'push'],
        [4801 / 240, 'save_tires'],
        [9601 / 240, 'defend'],
        [55.5, 'push'],
      ]),
    );
  });

  it('a repeated command and an overtaken call change neither the race nor its hash', async () => {
    // Without calls 3 and 4, the log makes the same changes of command: the same race.
    const reduced = [SCRIPT[0], SCRIPT[1], SCRIPT[4], SCRIPT[5]].map(([t_s, command]) => ({
      t_s,
      command,
    }));
    const r = await runRace(raceRequest(record, 'driven', reduced));
    expect(r.result.result_hash).toBe(record.driving.result.driven.result_hash);
    expect(r.replay.hash).toBe(record.driving.result.driven.replay_hash);
    // And the comparison is not vacuous: a log that makes other changes is another race.
    const other = await runRace(raceRequest(record, 'driven', reduced.slice(0, 2)));
    expect(other.replay.hash).not.toBe(record.driving.result.driven.replay_hash);
  });
});

describe('gate 10: a drive on the wall clock, through the built command', () => {
  let server: Server;
  let record: Json;

  beforeAll(async () => {
    server = await startServer('gate10-clock-wall');
    const { team } = await playedTeam(server, { condition: 'control', seed: 1002 });
    const d = driverOf(server, team);
    await mustDrive(d, 'join_drive');
    await mustDrive(d, 'start_race');
    const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
    await sleep(1500);
    await mustDrive(d, 'race_status');
    await mustDrive(d, 'radio', { command: 'push', note: 'Go now.' });
    await sleep(2500);
    await mustDrive(d, 'race_status');
    await mustDrive(d, 'radio', { command: 'save_tires' });
    // Then wait for the race: a call every 20 s until it is over (five laps, a few minutes).
    for (;;) {
      await sleep(20_000);
      const s = await mustDrive(d, 'race_status');
      if (s.race === 'over') break;
    }
    record = await recordOf(server, team.sessionId);
  }, 900_000);

  afterAll(async () => {
    await stopAllServers();
  });

  it('the race ran on the wall clock to its end, and each call took effect at the first step at or after its arrival', () => {
    expect(record.driving.state).toBe('finished');
    const radio: Json[] = record.driving.radio;
    expect(radio.map((c) => c.command)).toEqual(['push', 'save_tires']);
    // Arrivals strictly increasing, to the millisecond, after the waits above (at least 1.5 s and
    // 4 s after start_race).
    expect(radio[0].arrived_s).toBeGreaterThanOrEqual(1.5);
    expect(radio[1].arrived_s).toBeGreaterThan(radio[0].arrived_s + 2.4);
    for (const c of radio) {
      expect(Math.round(c.arrived_s * 1000)).toBe(c.arrived_s * 1000);
      expect(c.effect_t_s).toBeCloseTo(firstStepAtOrAfter(c.arrived_s), 9);
    }
  });

  it('the recorded race re-simulates on the WASM build to its hashes', async () => {
    const r = await runRace(raceRequest(record, 'driven'));
    expect(r.result.result_hash).toBe(record.driving.result.driven.result_hash);
    expect(r.replay.hash).toBe(record.driving.result.driven.replay_hash);
  });
});
