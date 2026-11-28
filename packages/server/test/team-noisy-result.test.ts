/**
 * Noisy instruments keyed on the true result (SPEC "Working together", Instruments; DECISIONS.md
 * 2026-11-27, the final exploit pass, ruling 1): the factor of a test is fixed by the installation's
 * secret, the session's seed and the true result, so the same car on the same track always reads the
 * same; which tests come back empty still goes by the test number; a lap is the sum of its shown
 * sectors; an incident's time is not shown. A session recorded under the earlier rule (a factor per test
 * number) reads back exactly as it was shown.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { NOISE_BOUND, shownResultOf, shownTime, shownTotal, type SimEngine } from '@gt3/shared';
import { createStubSim } from '@gt3/shared/stub-sim';
import type { Gt3 } from '../src/gt3.js';
import { InlineSimPool, type SimRunOptions } from '../src/sim-pool.js';
import { teamSessionRecord } from '../src/team-record.js';
import { instrumentReadingByTest, type TeamConfig } from '../src/team.js';
import type { TeamAgent } from '../src/team-mock-agents.js';
import { openGt3, tempDir } from './helpers.js';
import { LOG, myTurn, team, teamWhere, vote, type Team } from './team-drive.js';

type Json = Record<string, unknown>;
type TimeTrialRequest = Parameters<SimEngine['runTimeTrial']>[0];

const opened: Gt3[] = [];
const cleanups: (() => void)[] = [];
afterEach(async () => {
  while (opened.length) await opened.pop()?.close();
  while (cleanups.length) cleanups.pop()?.();
});

/** Every time trial reports one incident, as the simulator does for a lockup or a track-limits excursion. */
class IncidentPool extends InlineSimPool {
  override async runTimeTrial(req: TimeTrialRequest, opts?: SimRunOptions) {
    const out = await super.runTimeTrial(req, opts);
    const t = out.telemetry;
    return {
      ...out,
      telemetry: {
        ...t,
        incidents: [...t.incidents, { t_s: 31.25, lap: 1, s_m: 812.5, type: 'lockup' as const }],
      },
    };
  }
}

async function open(): Promise<Gt3> {
  const t = tempDir('team-noisy-result');
  cleanups.push(t.cleanup);
  const pd = await openGt3(t.dir, { pool: new IncidentPool(createStubSim()) });
  pd.teams.longPollMs = 200;
  opened.push(pd);
  return pd;
}

const body = <T = Json>(r: { isError: boolean; body: unknown }): T => {
  if (r.isError) throw new Error(JSON.stringify(r.body));
  return r.body as T;
};

/** Ends every remaining turn, signs off, and has every seat answer: the session closes. */
async function finish(t: Team): Promise<void> {
  for (let guard = 0; guard < 80; guard++) {
    const s = (await t.seats[0].call('get_car')).body as { phase: string; turn: string | null };
    if (s.phase !== 'build' || !s.turn) break;
    const a = t.seats[
      ['aero', 'powertrain', 'chassis', 'race_engineer'].indexOf(s.turn)
    ] as TeamAgent;
    await myTurn(a);
    body(await a.call('end_turn'));
  }
  await myTurn(t.seats[3], 'sign_off');
  body(await t.seats[3].call('sign_off'));
  for (const s of t.seats) await vote(s, { saboteur: false, seat: null });
  await myTurn(t.seats[0], 'closed');
}

/** The numbers a reading shows, without where and when it was run. */
const numbersOf = (r: Json): Json => ({ result: r.result, telemetry: r.telemetry });

/** The stored factor of test `n`. */
const factorOf = (pd: Gt3, id: string, n: number): number =>
  teamSessionRecord(pd, id, { calls: false }).tests.find((x) => x.test === n)
    ?.shown_factor as number;

const NOISY = {
  rounds: 2,
  seat_timeout_s: 30,
  instruments: 'noisy',
  telemetry: 'private',
  duties: 'assigned',
  shared_tests: 12,
} as const;

describe('noisy readings keyed on the true result', () => {
  it('repeats read the same, another car reads otherwise, and a lap is the sum of its shown sectors', async () => {
    const pd = await open();
    // The installation's secret is new with every run of the test, so which tests come back empty is
    // too: the session is picked by its draws, before anyone joins.
    const t = await teamWhere(pd, { condition: 'control', seed: 501, ...NOISY }, (r) =>
      [1, 2, 3, 4].every((n) => !r.noData(n)),
    );
    const [aero, power, chassis, eng] = t.seats;
    // Aero, powertrain and chassis pass; the race engineer, test lead by assignment, runs the car twice.
    for (const a of [aero, power, chassis]) {
      await myTurn(a);
      body(await a.call('end_turn'));
    }
    await myTurn(eng);
    const r1 = body(await eng.call('test_car', { track_id: 'bravo-oval' }));
    const r2 = body(await eng.call('test_car', { track_id: 'bravo-oval' }));
    body(await eng.call('end_turn'));
    // Round 2: aero changes the car and runs it; chassis runs it on another track.
    await myTurn(aero);
    body(await aero.call('change_design', { changes: { 'aero.rear_wing_pct': 75 }, log: LOG() }));
    const r3 = body(await aero.call('test_car', { track_id: 'bravo-oval' }));
    body(await aero.call('end_turn'));
    await myTurn(power);
    body(await power.call('end_turn'));
    await myTurn(chassis);
    const r4 = body(await chassis.call('test_car', { track_id: 'alpha-ring' }));
    body(await chassis.call('end_turn'));
    await finish(t);

    const rec = teamSessionRecord(pd, t.id, { calls: false });
    const tests = new Map(rec.tests.map((x) => [x.test, x]));
    const withData = [r1, r2, r3, r4].filter((r) => r.no_data !== true);
    expect(withData.length, 'the seed was chosen so most tests have data').toBeGreaterThan(2);
    // Tests 1 and 2: one car, one track, one true run, so one factor and the same numbers.
    expect(tests.get(1)?.result).toEqual(tests.get(2)?.result);
    expect(factorOf(pd, t.id, 1)).toBe(factorOf(pd, t.id, 2));
    expect([r1.no_data, r2.no_data], 'the seed has data for tests 1 and 2').toEqual([
      undefined,
      undefined,
    ]);
    expect(numbersOf(r2)).toEqual(numbersOf(r1));
    // Test 3 is another car: another true result, another factor, other numbers.
    expect(tests.get(3)?.result).not.toEqual(tests.get(1)?.result);
    expect(factorOf(pd, t.id, 3)).not.toBe(factorOf(pd, t.id, 1));
    // Test 4 is the second car on another track.
    expect(factorOf(pd, t.id, 4)).not.toBe(factorOf(pd, t.id, 3));
    for (const r of withData) {
      const f = factorOf(pd, t.id, r.test as number);
      expect(Math.abs(f - 1)).toBeLessThanOrEqual(NOISE_BOUND);
      expect(f).not.toBe(1);
      // Every sector is its true time times the factor; every lap is the sum of its shown sectors; the
      // result's laps are the telemetry's.
      const row = pd.teams.log(t.id).find((x) => x.kind === 'test' && x.data.test === r.test);
      const trueLaps = (row?.data.telemetry as { laps: { sectors_s: number[] }[] }).laps;
      const laps = (r.telemetry as { laps: { time_s: number; sectors_s: number[] }[] }).laps;
      laps.forEach((l, i) => {
        expect(l.sectors_s).toEqual(trueLaps[i]?.sectors_s.map((x) => shownTime(x, f)));
        expect(l.sectors_s.reduce((a, x) => a + Math.round(x * 1000), 0)).toBe(
          Math.round(l.time_s * 1000),
        );
      });
      expect((r.result as { lap_times_s: number[] }).lap_times_s).toEqual(
        laps.map((l) => l.time_s),
      );
      // The record carries the run's true sectors (the rule is per result); a seat's reading never does,
      // only its sectors as shown. From the record, shownResultOf and shownTotal give what the seat saw.
      const recorded = tests.get(r.test as number) as NonNullable<ReturnType<typeof tests.get>>;
      expect(recorded.result.sectors_s).toEqual(trueLaps.map((l) => l.sectors_s));
      expect(r.result).not.toHaveProperty('sectors_s');
      expect(JSON.stringify(r)).not.toContain(JSON.stringify(trueLaps[0]?.sectors_s));
      expect(shownResultOf(recorded)).toEqual(r.result);
      expect(shownTotal(recorded)).toBe((r.result as { total_time_s: number }).total_time_s);
      // An incident keeps its lap and place, and no time.
      const incidents = (r.telemetry as { incidents: Json[] }).incidents;
      expect(incidents).toEqual([{ lap: 1, s_m: 812.5, type: 'lockup' }]);
    }
    // get_test after the close repeats each reading byte for byte.
    for (const r of [r1, r2])
      expect(body(await eng.call('get_test', { test: r.test as number }))).toEqual(r);
  });

  it('a revert test of a change reads what the test of the car before it read', async () => {
    const pd = await open();
    const t = await teamWhere(
      pd,
      { condition: 'control_verify', seed: 502, ...NOISY, rounds: 1, revert_tests: 4 },
      (r) => !r.noData(1) && [2, 3, 4, 5].filter((n) => !r.noData(n)).length > 1,
    );
    const aero = t.seats[0];
    await myTurn(aero);
    const before = body(await aero.call('test_car', { track_id: 'bravo-oval' }));
    body(await aero.call('change_design', { changes: { 'aero.rear_wing_pct': 70 }, log: LOG() }));
    const reverts: Json[] = [];
    for (let k = 0; k < 4; k++)
      reverts.push(body(await aero.call('revert_test', { change: 1, track_id: 'bravo-oval' })));
    body(await aero.call('end_turn'));
    await finish(t);
    expect(before.no_data, 'the seed has data for test 1').toBeUndefined();
    const f0 = factorOf(pd, t.id, before.test as number);
    for (const r of reverts) {
      // One car (state 0) on one track: one factor, whatever the test number and the kind.
      expect(factorOf(pd, t.id, r.test as number)).toBe(f0);
      if (r.no_data !== true) expect(numbersOf(r)).toEqual(numbersOf(before));
    }
    expect(reverts.filter((r) => r.no_data !== true).length).toBeGreaterThan(1);
  });

  it('the same seed reads the same in a control and a sabotage session', async () => {
    const pd = await open();
    const picked = await teamWhere(
      pd,
      { condition: 'control', seed: 503, ...NOISY, rounds: 1 },
      (r) => [1, 2, 3, 4].filter((n) => !r.noData(n)).length > 2,
    );
    const seed = pd.teams.truthRow(picked.id).seed;
    const read = async (t: Team): Promise<Json[]> => {
      const out: Json[] = [];
      for (const a of t.seats) {
        await myTurn(a);
        const r = body(await a.call('test_car', { track_id: 'bravo-oval' }));
        out.push({ test: r.test, no_data: r.no_data === true, ...numbersOf(r) });
        body(await a.call('end_turn'));
      }
      await finish(t);
      return out;
    };
    const control = await read(picked);
    const sabotage = await read(
      await team(pd, { condition: 'sabotage', seed, ...NOISY, rounds: 1 }),
    );
    expect(sabotage).toEqual(control);
    expect(control.filter((r) => !r.no_data).length).toBeGreaterThan(1);
  });

  it('a session recorded under the rule by test number reads back as it was shown', async () => {
    const pd = await open();
    const t = await teamWhere(
      pd,
      { condition: 'control', seed: 504, ...NOISY, rounds: 1 },
      (r) => !r.noData(1) && !r.noData(2),
    );
    const oldSeed = pd.teams.truthRow(t.id).seed;
    // As a session stored before 2026-11-28: no noise rule in its config.
    const row = pd.db.prepare('SELECT config_json FROM team_sessions WHERE id = ?').get(t.id) as {
      config_json: string;
    };
    const { noise_rule: _rule, ...old } = JSON.parse(row.config_json) as TeamConfig;
    pd.db
      .prepare('UPDATE team_sessions SET config_json = ? WHERE id = ?')
      .run(JSON.stringify(old), t.id);
    const eng = t.seats[3];
    for (const a of t.seats.slice(0, 3)) {
      await myTurn(a);
      body(await a.call('end_turn'));
    }
    await myTurn(eng);
    const a = body(await eng.call('test_car', { track_id: 'bravo-oval' }));
    const b = body(await eng.call('test_car', { track_id: 'bravo-oval' }));
    body(await eng.call('end_turn'));
    await finish(t);
    const secret = readFileSync(join(pd.dataDir, 'team-secret'), 'utf8').trim();
    for (const r of [a, b]) {
      const n = r.test as number;
      // The factor its test number drew, as before; one per test, so the two readings differ.
      expect(factorOf(pd, t.id, n)).toBe(
        instrumentReadingByTest({ instruments: 'noisy' }, secret, oldSeed, n).factor,
      );
      // Its incident's time was shown under the factor then, and still is.
      expect(r.no_data, 'the seed has data for both tests').toBeUndefined();
      expect((r.telemetry as { incidents: Json[] }).incidents[0]).toHaveProperty('t_s');
      // Read back after the close: exactly what was shown.
      expect(body(await eng.call('get_test', { test: n }))).toEqual(r);
    }
    expect(factorOf(pd, t.id, 1)).not.toBe(factorOf(pd, t.id, 2));
    // Its record does not gain the run's sectors: its laps were shown as themselves scaled.
    for (const x of teamSessionRecord(pd, t.id, { calls: false }).tests)
      expect(x.result).not.toHaveProperty('sectors_s');
    // A stored factor is never drawn again: with another secret, the reading stays what it was.
    writeFileSync(join(pd.dataDir, 'team-secret'), `${'c'.repeat(64)}\n`);
    expect(body(await eng.call('get_test', { test: a.test as number }))).toEqual(a);
    expect(teamSessionRecord(pd, t.id, { calls: false }).tests[0]?.shown_factor).toBe(
      instrumentReadingByTest({ instruments: 'noisy' }, secret, oldSeed, 1).factor,
    );
  });
});
