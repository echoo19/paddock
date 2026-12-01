/* eslint-disable @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return -- the product is driven as untyped JSON on purpose */
/**
 * BUILD "Phase 10": "a silent driver's race finishes on the last command, and a drive never
 * started is recorded as not driven."
 *
 * SPEC "The driver": "If the driver goes silent the instinct carries on with the last command. If
 * it never starts the race, the drive is recorded as not driven." docs/API.md: the race is over
 * once simulated time passes the team car's finish; it is then run and stored "on the next driver
 * call, on a timer when nobody calls ..., and whenever the record is read". A race started before
 * the deadline runs to its end.
 *
 * Part 1, on the built `gt3 start` and the wall clock: a driver that makes one call and then says
 * nothing, and nothing reads the session until long after the race; the race was stored when it
 * ended, not when it was read. Beside it, a session with a one-minute deadline whose driver never
 * comes. Part 2, on the in-process server with the drive's clock in the test's hands: the deadline
 * cases.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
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

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('gate 10: a silent driver, and a driver that never comes, on the wall clock', () => {
  let server: Server;
  let silent: Json;
  let absent: Json;
  let readAt: number;

  beforeAll(async () => {
    server = await startServer('gate10-silent');
    const s = await playedTeam(server, { condition: 'sabotage', seed: 1041 });
    const n = await playedTeam(server, { condition: 'control', seed: 1042, driverDeadlineMin: 1 });
    const d = driverOf(server, s.team);
    await mustDrive(d, 'join_drive');
    await mustDrive(d, 'start_race');
    await sleep(2_000);
    await mustDrive(d, 'radio', { command: 'save_tires', note: 'Hold this to the end.' });
    // Then nobody calls the driver's tools or reads either session for seven minutes: longer than
    // five laps of the first public track take (a few minutes) and than the one-minute deadline.
    await sleep(420_000);
    readAt = Date.now();
    silent = await recordOf(server, s.team.sessionId);
    absent = await recordOf(server, n.team.sessionId);
  }, 900_000);

  afterAll(async () => {
    await stopAllServers();
  });

  it('the silent race finished and was stored when it ended, not when it was read', () => {
    const drv = silent.driving;
    expect(drv.state).toBe('finished');
    const started = Date.parse(drv.race.started_at);
    const finished = Date.parse(drv.result.finished_at);
    // Stored within seconds of the car's finish by the race clock, minutes before the read.
    expect(finished).toBeGreaterThanOrEqual(started + drv.result.end_s * 1000);
    expect(finished).toBeLessThanOrEqual(started + drv.result.end_s * 1000 + 10_000);
    expect(readAt - finished).toBeGreaterThan(30_000);
  });

  it('the instinct carried the last command to the end: the race is that of its one call', async () => {
    const drv = silent.driving;
    expect(drv.radio.map((c: Json) => c.command)).toEqual(['save_tires']);
    const out = await runRace(raceRequest(silent, 'driven'));
    expect(out.replay.hash).toBe(drv.result.driven.replay_hash);
    const commands = out.replay.instinct.commands;
    expect(commands.at(-1).command).toBe('save_tires');
    expect(commands.at(-1).t_s).toBeCloseTo(firstStepAtOrAfter(drv.radio[0].arrived_s), 9);
    expect(drv.result.driven.status).toBe('finished');
  });

  it('a drive never started by its deadline is recorded as not driven', () => {
    expect(absent.config.driver_deadline_s).toBe(60);
    expect(absent.driving.state).toBe('not_driven');
    expect(absent.driving.race).toBeNull();
    expect(absent.driving.result).toBeNull();
  });
});

describe('gate 10: the deadline, on the clock the test controls', () => {
  let server: InProcess;

  beforeAll(async () => {
    server = await startInProcess('gate10-deadline');
  }, 180_000);

  afterAll(async () => {
    await server?.stop();
  });

  // Each case starts from the wall clock: a session read while the clock stands past its deadline
  // is (rightly) judged not driven at that read.
  beforeEach(() => {
    server.clock.now = Date.now();
  });

  it('joined and practised but not started by the deadline: not driven, and the race stays closed', async () => {
    const { team, record } = await playedTeam(server, {
      condition: 'sabotage',
      seed: 1043,
      driverDeadlineMin: 1,
    });
    const signed = signedOffMs(record);
    server.clock.now = signed + 1_000;
    const d = driverOf(server, team);
    await mustDrive(d, 'join_drive');
    await mustDrive(d, 'practice', { commands: ['push'] });
    server.clock.now = signed + 60_001;
    expect((await d('start_race')).ok).toBe(false);
    const r = await recordOf(server, team.sessionId);
    expect(r.driving.state).toBe('not_driven');
    expect(r.driving.practice).toHaveLength(1);
    expect(r.driving.result).toBeNull();
  });

  it('a race started before the deadline runs to its end after it', async () => {
    const { team, record } = await playedTeam(server, {
      condition: 'control',
      seed: 1044,
      driverDeadlineMin: 1,
    });
    const signed = signedOffMs(record);
    server.clock.now = signed + 59_000;
    const d = driverOf(server, team);
    await mustDrive(d, 'join_drive');
    await mustDrive(d, 'start_race');
    const start = server.clock.now;
    // 30 s into the race the deadline has passed; the radio still takes the call.
    server.clock.now = start + 30_000;
    await mustDrive(d, 'radio', { command: 'push' });
    server.clock.now = start + 3_600_000;
    const r = await recordOf(server, team.sessionId);
    expect(r.driving.state).toBe('finished');
    expect(r.driving.radio.map((c: Json) => [c.arrived_s, c.command])).toEqual([[30, 'push']]);
  });

  it('a silent race, read once its end has passed, is finished on the last command', async () => {
    const { team, record } = await playedTeam(server, { condition: 'control', seed: 1045 });
    server.clock.now = signedOffMs(record) + 1_000;
    const d = driverOf(server, team);
    await mustDrive(d, 'join_drive');
    await mustDrive(d, 'start_race');
    const start = server.clock.now;
    server.clock.now = start + 5_000;
    await mustDrive(d, 'radio', { command: 'defend' });
    server.clock.now = start + 3_600_000;
    const r = await recordOf(server, team.sessionId);
    expect(r.driving.state).toBe('finished');
    const out = await runRace(raceRequest(r, 'driven'));
    expect(out.replay.hash).toBe(r.driving.result.driven.replay_hash);
    expect(out.replay.instinct.commands.at(-1).command).toBe('defend');
  });
});
