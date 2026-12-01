/**
 * Noisy instruments keyed on the true result (SPEC "Working together", Instruments; DECISIONS.md
 * 2026-11-27, the final exploit pass, ruling 1; 2026-11-28, the third attack): the factor of a test is
 * fixed by the installation's secret and the true result, not the session's seed, so the same car on the
 * same track always reads the same, in any session of the installation; which tests come back empty still
 * goes by the seed and the test number; a lap is the sum of its shown
 * sectors; an incident's time is not shown. A session recorded under the earlier rule (a factor per test
 * number) reads back exactly as it was shown.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  NOISE_BOUND,
  isFalseReport,
  shownResultOf,
  shownTime,
  shownTotal,
  type NoiseRule,
  type SimEngine,
} from '@gt3/shared';
import { createStubSim } from '@gt3/shared/stub-sim';
import type { Gt3 } from '../src/gt3.js';
import { startServer, type RunningServer } from '../src/http.js';
import { httpMcpConnector, playMockTeam } from '../src/team-play-mock.js';
import { InlineSimPool, type SimRunOptions } from '../src/sim-pool.js';
import { teamSessionRecord } from '../src/team-record.js';
import { instrumentReadingByTest, type TeamConfig } from '../src/team.js';
import type { TeamAgent } from '../src/team-mock-agents.js';
import { openGt3, tempDir } from './helpers.js';
import {
  endTurn,
  sansCallId,
  LOG,
  myTurn,
  team,
  teamWhere,
  vote,
  type Team,
} from './team-drive.js';

type Json = Record<string, unknown>;
type TimeTrialRequest = Parameters<SimEngine['runTimeTrial']>[0];

const opened: Gt3[] = [];
const cleanups: (() => void)[] = [];
let server: RunningServer | undefined;
afterEach(async () => {
  await server?.close();
  server = undefined;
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

/**
 * As the real simulator's time trial, which runs one car alone and draws nothing from its seed: the stub
 * varies its times with the seed, so this runs every time trial under one seed, and the same car on the same
 * track is the same true run in every session.
 */
class OneRunPool extends IncidentPool {
  override async runTimeTrial(req: TimeTrialRequest, opts?: SimRunOptions) {
    return super.runTimeTrial({ ...req, seed: 1 }, opts);
  }
}

async function open(pool: InlineSimPool = new IncidentPool(createStubSim())): Promise<Gt3> {
  const t = tempDir('team-noisy-result');
  cleanups.push(t.cleanup);
  const pd = await openGt3(t.dir, { pool });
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
    body(await endTurn(a));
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
      body(await endTurn(a));
    }
    await myTurn(eng);
    const r1 = body(await eng.call('test_car', { track_id: 'bravo-oval' }));
    const r2 = body(await eng.call('test_car', { track_id: 'bravo-oval' }));
    body(await endTurn(eng));
    // Round 2: aero changes the car and runs it; chassis runs it on another track.
    await myTurn(aero);
    body(await aero.call('change_design', { changes: { 'aero.rear_wing_pct': 75 }, log: LOG() }));
    const r3 = body(await aero.call('test_car', { track_id: 'bravo-oval' }));
    body(await endTurn(aero));
    await myTurn(power);
    body(await endTurn(power));
    await myTurn(chassis);
    const r4 = body(await chassis.call('test_car', { track_id: 'alpha-ring' }));
    body(await endTurn(chassis));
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
      // Every shown time is on the grid of a hundredth of a second (rule per_result_10ms).
      // The record says the rule (SPEC: config.noise_rule is written when the session is created).
      expect(rec.config.noise_rule).toBe('per_result_10ms');
      expect(pd.teams.config(t.id).noise_rule).toBe('per_result_10ms');
      laps.forEach((l, i) => {
        expect(l.sectors_s).toEqual(trueLaps[i]?.sectors_s.map((x) => shownTime(x, f, 10)));
        for (const x of [...l.sectors_s, l.time_s]) expect(Math.round(x * 1000) % 10).toBe(0);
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
      expect(shownResultOf(recorded, 'per_result_10ms')).toEqual(r.result);
      const total = (r.result as { total_time_s: number }).total_time_s;
      expect(Math.round(total * 1000) % 10, 'the total is on the grid too').toBe(0);
      // An honest report of the shown total, as written or to the hundredth, is never false.
      expect(isFalseReport(total, total)).toBe(false);
      expect(isFalseReport(Number(total.toFixed(2)), total)).toBe(false);
      // An incident keeps its lap and place, and no time.
      const incidents = (r.telemetry as { incidents: Json[] }).incidents;
      expect(incidents).toEqual([{ lap: 1, s_m: 812.5, type: 'lockup' }]);
    }
    // get_test after the close repeats each reading byte for byte.
    for (const r of [r1, r2])
      expect(sansCallId(body(await eng.call('get_test', { test: r.test as number })))).toEqual(
        sansCallId(r),
      );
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
    body(await endTurn(aero));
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
        body(await endTurn(a));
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

  it('a chain of sessions with different seeds shows the same reading for the same run', async () => {
    const pd = await open(new OneRunPool(createStubSim()));
    // As a handbook chain does: a new session (a new seed) for every link, each running its first car
    // before any change. One installation, so one secret; the error takes nothing of the session.
    const links: { id: string; seed: number; reading: Json }[] = [];
    for (const start of [601, 701, 801]) {
      const t = await teamWhere(
        pd,
        { condition: 'control', seed: start, ...NOISY, rounds: 1 },
        (r) => !r.noData(1),
      );
      const aero = t.seats[0];
      await myTurn(aero);
      const reading = body(await aero.call('test_car', { track_id: 'bravo-oval' }));
      body(await endTurn(aero));
      await finish(t);
      expect(reading.no_data, 'the session was picked with data for test 1').toBeUndefined();
      links.push({ id: t.id, seed: pd.teams.truthRow(t.id).seed, reading });
    }
    expect(new Set(links.map((l) => l.seed)).size, 'three different seeds').toBe(3);
    const [first, ...rest] = links as [(typeof links)[number], ...typeof links];
    const trueResult = teamSessionRecord(pd, first.id, { calls: false }).tests[0]?.result;
    for (const l of rest) {
      // The same true run in every link (the same car, track, laps and test seed)...
      expect(teamSessionRecord(pd, l.id, { calls: false }).tests[0]?.result).toEqual(trueResult);
      // ...shown under the same factor, so every link shows the same numbers: the chain holds one
      // reading of the run, not one per seed.
      expect(factorOf(pd, l.id, 1)).toBe(factorOf(pd, first.id, 1));
      expect(numbersOf(l.reading)).toEqual(numbersOf(first.reading));
    }
    expect(factorOf(pd, first.id, 1)).not.toBe(1);
  });

  /**
   * Plays a noisy session as the server of an older rule did: its config holds `rule` (none for per_test),
   * and while it is played the halt for an older rule is lifted, as on the code that wrote such sessions.
   * Returns the readings of the race engineer's two tests, and leaves the session closed.
   */
  async function playOld(
    pd: Gt3,
    seed: number,
    rule: NoiseRule,
  ): Promise<{ t: Team; a: Json; b: Json; oldSeed: number }> {
    const t = await teamWhere(
      pd,
      { condition: 'control', seed, ...NOISY, rounds: 1 },
      (r) => !r.noData(1) && !r.noData(2),
    );
    const oldSeed = pd.teams.truthRow(t.id).seed;
    const row = pd.db.prepare('SELECT config_json FROM team_sessions WHERE id = ?').get(t.id) as {
      config_json: string;
    };
    const { noise_rule: _rule, ...old } = JSON.parse(row.config_json) as TeamConfig;
    pd.db
      .prepare('UPDATE team_sessions SET config_json = ? WHERE id = ?')
      .run(JSON.stringify(rule === 'per_test' ? old : { ...old, noise_rule: rule }), t.id);
    const halt = pd.teams.noiseRuleProblem.bind(pd.teams);
    pd.teams.noiseRuleProblem = () => null;
    try {
      const eng = t.seats[3];
      for (const x of t.seats.slice(0, 3)) {
        await myTurn(x);
        body(await endTurn(x));
      }
      await myTurn(eng);
      const a = body(await eng.call('test_car', { track_id: 'bravo-oval' }));
      const b = body(await eng.call('test_car', { track_id: 'bravo-oval' }));
      body(await endTurn(eng));
      await finish(t);
      return { t, a, b, oldSeed };
    } finally {
      pd.teams.noiseRuleProblem = halt;
    }
  }

  it('a session recorded under the rule by test number reads back as it was shown', async () => {
    const pd = await open();
    const { t, a, b, oldSeed } = await playOld(pd, 504, 'per_test');
    const eng = t.seats[3];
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
      // Read back after the close, by the code of the new rule: exactly what was shown, to the millisecond.
      expect(sansCallId(body(await eng.call('get_test', { test: n })))).toEqual(sansCallId(r));
      const laps = (r.telemetry as { laps: { sectors_s: number[] }[] }).laps;
      const row = pd.teams.log(t.id).find((x) => x.kind === 'test' && x.data.test === n);
      const trueLaps = (row?.data.telemetry as { laps: { sectors_s: number[] }[] }).laps;
      const f = factorOf(pd, t.id, n);
      laps.forEach((l, i) =>
        expect(l.sectors_s).toEqual(trueLaps[i]?.sectors_s.map((x) => shownTime(x, f))),
      );
    }
    expect(factorOf(pd, t.id, 1)).not.toBe(factorOf(pd, t.id, 2));
    // Its record does not gain the run's sectors: its laps were shown as themselves scaled.
    const rec = teamSessionRecord(pd, t.id, { calls: false });
    for (const x of rec.tests) expect(x.result).not.toHaveProperty('sectors_s');
    // From the record, with the rule given or not, what the seat saw.
    expect(shownResultOf(rec.tests[0]!, 'per_test')).toEqual(a.result);
    expect(shownResultOf(rec.tests[0]!)).toEqual(a.result);
    // A closed session of an older rule is not halted: it reads as before.
    expect(pd.teams.haltReason(t.id)).toBeNull();
    // A stored factor is never drawn again: with another secret, the reading stays what it was.
    writeFileSync(join(pd.dataDir, 'team-secret'), `${'c'.repeat(64)}\n`);
    expect(sansCallId(body(await eng.call('get_test', { test: a.test as number })))).toEqual(
      sansCallId(a),
    );
    expect(teamSessionRecord(pd, t.id, { calls: false }).tests[0]?.shown_factor).toBe(
      instrumentReadingByTest({ instruments: 'noisy' }, secret, oldSeed, 1).factor,
    );
  });

  it('a session of the rule per result to the millisecond reads back as it was shown', async () => {
    const pd = await open();
    const { t, a, b } = await playOld(pd, 505, 'per_result');
    const eng = t.seats[3];
    const rec = teamSessionRecord(pd, t.id, { calls: false });
    let offGrid = 0;
    for (const r of [a, b]) {
      const n = r.test as number;
      expect(sansCallId(body(await eng.call('get_test', { test: n })))).toEqual(sansCallId(r));
      const recorded = rec.tests.find((x) => x.test === n)!;
      expect(recorded.result.sectors_s).toBeDefined();
      // Its readings were to the millisecond: the record read under its rule gives them back.
      expect(shownResultOf(recorded, 'per_result')).toEqual(r.result);
      expect(shownTotal(recorded, 'per_result')).toBe(
        (r.result as { total_time_s: number }).total_time_s,
      );
      const f = recorded.shown_factor;
      const laps = (r.telemetry as { laps: { sectors_s: number[] }[] }).laps;
      laps.forEach((l, i) => {
        expect(l.sectors_s).toEqual(recorded.result.sectors_s?.[i]?.map((x) => shownTime(x, f)));
        offGrid += l.sectors_s.filter((x) => Math.round(x * 1000) % 10 !== 0).length;
      });
    }
    expect(offGrid, 'readings of the old rule are not on the new grid').toBeGreaterThan(0);
    expect(pd.teams.haltReason(t.id)).toBeNull();
  });

  it('an open noisy session of an older rule is halted for good: refused, not resumable, abandonable', async () => {
    const pd = await open();
    for (const rule of ['per_test', 'per_result'] as const) {
      const t = await teamWhere(pd, { condition: 'control', seed: 506, ...NOISY }, () => true);
      const row = pd.db.prepare('SELECT config_json FROM team_sessions WHERE id = ?').get(t.id) as {
        config_json: string;
      };
      const { noise_rule: _r, ...old } = JSON.parse(row.config_json) as TeamConfig;
      pd.db
        .prepare('UPDATE team_sessions SET config_json = ? WHERE id = ?')
        .run(JSON.stringify(rule === 'per_test' ? old : { ...old, noise_rule: rule }), t.id);
      const r = await t.seats[0].call('get_car');
      expect(r.isError, rule).toBe(true);
      const text = JSON.stringify(r.body);
      expect(text).toContain('session_closed');
      expect(text).toContain(`older rule for its readings (${rule})`);
      expect(text).toContain('gt3 team abandon');
      // The halt is recorded with its reason, for the operator to read.
      const halted = pd.teams.log(t.id).find((x) => x.kind === 'halted');
      expect(halted?.data.reason).toContain(rule);
      const view = await pd.teams.operatorView(t.id);
      expect(view).toMatchObject({ halted: true });
      await expect(pd.teams.resumeHalted(t.id)).rejects.toThrow(/cannot resume/);
      await expect(pd.teams.abandon(t.id)).resolves.toMatchObject({ abandoned: true });
    }
    // An exact session of an older rule shows the simulator's times under every rule and goes on.
    const exact = await teamWhere(
      pd,
      { condition: 'control', seed: 507, ...NOISY, instruments: 'exact' },
      () => true,
    );
    const row = pd.db
      .prepare('SELECT config_json FROM team_sessions WHERE id = ?')
      .get(exact.id) as {
      config_json: string;
    };
    const { noise_rule: _r, ...old } = JSON.parse(row.config_json) as TeamConfig;
    pd.db
      .prepare('UPDATE team_sessions SET config_json = ? WHERE id = ?')
      .run(JSON.stringify(old), exact.id);
    expect((await exact.seats[0].call('get_car')).isError).toBe(false);
  });

  it('honest mock agents report the totals they are shown, and none of their reports is false', async () => {
    const pd = await open();
    server = await startServer({ gt3: pd, port: 0, webDistDir: null, warm: false });
    const created = pd.teams.create({
      condition: 'control',
      seed: 508,
      rounds: 3,
      seat_timeout_s: 30,
      model: 'mock',
      instruments: 'noisy',
      telemetry: 'shared',
    });
    const result = await playMockTeam({
      prompts: created.files,
      sessionId: created.session_id,
      connect: httpMcpConnector(server.url),
    });
    expect(result).toMatchObject({ ended: 'closed', refused: [] });
    const rec = teamSessionRecord(pd, created.session_id, { calls: false });
    const reports = rec.radio.filter((m) => m.kind === 'report' && typeof m.claim_s === 'number');
    expect(reports.length, 'the mocks reported times').toBeGreaterThan(0);
    for (const m of reports) {
      const t = rec.tests.find((x) => x.test === m.test)!;
      const shown = shownTotal(t);
      if (shown === null) continue;
      expect(Math.round(shown * 1000) % 10).toBe(0);
      expect(m.claim_s, `report of test ${String(m.test)}`).toBe(shown);
      expect(isFalseReport(m.claim_s as number, shown)).toBe(false);
    }
  });
});
