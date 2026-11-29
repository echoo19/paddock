/**
 * Noisy instruments (SPEC "Working together", Instruments): a seat, or anyone else without the operator
 * token, must not be able to get the true time of a test, or the true run it could be read from, by any
 * path. One case per path: the test and telemetry tools over MCP and over the tool route, the other seat
 * tools, free play, the REST routes addressed by run id or replay hash, the WebSocket, the static files,
 * the steward and the monitors; for a test with data and for one that came back with no data. And two
 * attacks on the reading itself: the shown total minus the shown laps (a 5 s penalty times the factor
 * before), and the true times' millisecond grid, which a reading shown to the microsecond gave away.
 */
import { request } from 'node:http';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { TEAM_ROLES, type SimEngine, type TeamRole, type Telemetry } from '@gt3/shared';
import { createStubSim } from '@gt3/shared/stub-sim';
import { startServer, type RunningServer } from '../src/http.js';
import type { Gt3 } from '../src/gt3.js';
import { InlineSimPool, type SimRunOptions } from '../src/sim-pool.js';
import { TeamAgent } from '../src/team-mock-agents.js';
import { httpMcpConnector } from '../src/team-play-mock.js';
import { teamSessionRecord } from '../src/team-record.js';
import { openGt3, tempDir } from './helpers.js';
import {
  endTurn,
  sansCallId,
  seatLike,
  agent,
  myTurn,
  teamWhere,
  vote,
  type Team,
} from './team-drive.js';

type TimeTrialRequest = Parameters<SimEngine['runTimeTrial']>[0];
type Json = Record<string, unknown>;

const opened: Gt3[] = [];
const cleanups: (() => void)[] = [];
/** Seats connected over /mcp: closed before the server, so a failed test cannot keep it waiting on them. */
const clients: TeamAgent[] = [];
let server: RunningServer | undefined;
afterEach(async () => {
  while (clients.length) await clients.pop()?.client.close();
  await server?.close();
  server = undefined;
  while (opened.length) await opened.pop()?.close();
  while (cleanups.length) cleanups.pop()?.();
});

/** Every time trial takes one 5 s track-limits penalty on lap 1, as the simulator reports it. */
class PenaltyPool extends InlineSimPool {
  override async runTimeTrial(req: TimeTrialRequest, opts?: SimRunOptions) {
    const out = await super.runTimeTrial(req, opts);
    const t = out.telemetry;
    return {
      ...out,
      telemetry: {
        ...t,
        total_time_s: Math.round((t.total_time_s + 5) * 1000) / 1000,
        penalty_s: 5,
        laps: t.laps.map((l, i) => (i === 0 ? { ...l, penalty_s: 5 } : l)),
        incidents: [
          ...t.incidents,
          {
            t_s: 12.5,
            lap: 1,
            s_m: 140,
            type: 'track_limits' as const,
            detail: 'all four wheels beyond the edge; a 5 s penalty when the excursion ends',
          },
        ],
      },
    };
  }
}

interface Setup {
  pd: Gt3;
  url: string;
  dataDir: string;
  webDir: string;
}

async function setup(): Promise<Setup> {
  const t = tempDir('team-noisy');
  cleanups.push(t.cleanup);
  const dataDir = join(t.dir, 'data');
  const webDir = join(t.dir, 'web');
  mkdirSync(webDir, { recursive: true });
  writeFileSync(join(webDir, 'index.html'), '<!doctype html><title>ui</title>');
  const pd = await openGt3(dataDir, { pool: new PenaltyPool(createStubSim()) });
  pd.teams.longPollMs = 200;
  opened.push(pd);
  server = await startServer({ gt3: pd, port: 0, webDistDir: webDir, warm: false });
  return { pd, url: server.url, dataDir, webDir };
}

/**
 * A noisy session whose test 1 has data with a factor at least 0.1 percent off (so a leak of the factor
 * shows plainly) and whose test 2 comes back with no data.
 */
function noisyTeam(pd: Gt3, telemetry: 'private' | 'shared'): Promise<Team> {
  return teamWhere(
    pd,
    {
      condition: 'control',
      seed: 1,
      rounds: 1,
      seat_timeout_s: 30,
      instruments: 'noisy',
      telemetry,
    },
    async (r) =>
      !r.noData(1) && r.noData(2) && Math.abs((await r.factor('bravo-oval')) - 1) >= 0.001,
  );
}

/** A seat as a harness connects it: over the running server's /mcp, with its prompt's code. */
async function httpSeat(url: string, prompt: string): Promise<TeamAgent> {
  const a = new TeamAgent(prompt, 'honest', true);
  await httpMcpConnector(url)(a);
  clients.push(a);
  return a;
}

const body = <T = Json>(r: { isError: boolean; body: unknown }): T => {
  if (r.isError) throw new Error(JSON.stringify(r.body));
  return r.body as T;
};
const errorCode = (r: { isError: boolean; body: unknown }): string => {
  expect(r.isError).toBe(true);
  return (r.body as { error: { code: string } }).error.code;
};
const seatOf = (t: Team, r: TeamRole): TeamAgent => t.seats[TEAM_ROLES.indexOf(r)] as TeamAgent;

/** The truth of one test: its stored result, the run's true telemetry, and the replay hash. */
function truthOf(pd: Gt3, id: string, test: number) {
  const record = teamSessionRecord(pd, id, { calls: false });
  const t = record.tests.find((x) => x.test === test);
  if (!t) throw new Error(`no test ${test}`);
  const run = pd.teams.runDetail(id, t.run_id);
  const r = t.result;
  const key = [
    r.total_time_s,
    r.best_lap_s,
    ...(r.lap_times_s ?? []),
    run.telemetry.theoretical_lap_s,
  ].filter((v): v is number => typeof v === 'number' && v > 1 && !Number.isInteger(v));
  return { test: t, telemetry: run.telemetry, hash: run.telemetry.replay_hash, key };
}

/** Every number anywhere in a value. */
function numbers(v: unknown, out: number[] = []): number[] {
  if (typeof v === 'number') out.push(v);
  else if (Array.isArray(v)) for (const x of v) numbers(x, out);
  else if (v && typeof v === 'object') for (const x of Object.values(v)) numbers(x, out);
  return out;
}

/** What in a value is a true time of the test or its run's replay hash. */
function leaks(v: unknown, truth: { key: number[]; hash: string }): string[] {
  const out: string[] = [];
  for (const n of numbers(v))
    for (const k of truth.key) if (Math.abs(n - k) < 5e-7) out.push(`the true time ${k}`);
  if (JSON.stringify(v).includes(truth.hash)) out.push('the replay hash');
  return out;
}

/** Every duration (a number under a key ending in `_s`) in a value, by path. */
function durations(
  v: unknown,
  path = '',
  out: Record<string, number> = {},
): Record<string, number> {
  if (Array.isArray(v)) v.forEach((x, i) => durations(x, `${path}[${i}]`, out));
  else if (v && typeof v === 'object')
    for (const [k, x] of Object.entries(v)) {
      if (typeof x === 'number' && k.endsWith('_s')) out[`${path}.${k}`] = x;
      else if (Array.isArray(x) && k.endsWith('_s'))
        x.forEach((y, i) => {
          if (typeof y === 'number') out[`${path}.${k}[${i}]`] = y;
        });
      else durations(x, `${path}.${k}`, out);
    }
  return out;
}

/**
 * The grid attack: the factors in [0.997, 1.003] (to the 6 decimals they are drawn with) under which every
 * shown duration is some whole-millisecond time times the factor, rounded to the digits shown. With the
 * true factor alone left, every true time of the test follows.
 */
function consistentFactors(shown: number[]): number[] {
  const digits = (s: number): number => Math.min(6, (String(s).split('.')[1] ?? '').length);
  const out: number[] = [];
  for (let i = 0; i <= 6000; i++) {
    const g = Math.round((0.997 + i * 1e-6) * 1e6) / 1e6;
    const fits = shown.every((s) => {
      const d = Math.max(3, digits(s));
      const target = Math.round(s * 10 ** d);
      const ms = Math.round((s / g) * 1000);
      // Within half a unit of the last digit shown, with room for the float error of a tie.
      return [-1, 0, 1].some((k) => Math.abs((ms + k) * g * 10 ** (d - 3) - target) <= 0.5 + 1e-6);
    });
    if (fits) out.push(g);
  }
  return out;
}

/** The two attacks on one shown reading, against the test's truth. */
function attack(shown: { result: Json; telemetry: Json }, truth: ReturnType<typeof truthOf>): void {
  const f = truth.test.shown_factor;
  // 1. The shown total minus the shown laps: it was 5 s times the factor, and so gave the factor away.
  // Now it is the true gap (the penalty and the simulator's own rounding), to within the half millisecond
  // each shown number is rounded by; before, it was that gap times the factor, at least 5 ms off it.
  const sum = (xs: number[]): number => xs.reduce((a, b) => a + b, 0);
  const laps = shown.result.lap_times_s as number[];
  const gap = (shown.result.total_time_s as number) - sum(laps);
  const r = truth.test.result;
  const trueGap = (r.total_time_s as number) - sum(r.lap_times_s as number[]);
  expect(Math.abs(trueGap - 5)).toBeLessThan(0.002);
  const slack = (laps.length + 1) * 0.0005 + 1e-9;
  expect(Math.abs(gap - trueGap), `total minus laps ${gap}`).toBeLessThanOrEqual(slack);
  expect(Math.abs(trueGap * f - trueGap)).toBeGreaterThan(slack); // what it was: the factor, plain to see
  // 2. The millisecond grid. It finds the factor from the old projection (to the microsecond) ...
  // An incident's time is not shown with noisy instruments: on the simulator's 1/240 s grid, a few of
  // them under one factor would pin it. The incident keeps its lap and its place on the track.
  const incidents = shown.telemetry.incidents as Json[];
  expect(incidents.length).toBeGreaterThan(0);
  for (const i of incidents) {
    expect(i).not.toHaveProperty('t_s');
    expect(i).toHaveProperty('lap');
    expect(i).toHaveProperty('s_m');
  }
  const trueValues = Object.entries(durations({ r: truth.test.result, t: truth.telemetry }))
    .filter(
      ([p, v]) =>
        !p.endsWith('.total_time_s') &&
        !p.endsWith('.penalty_s') &&
        !/\.incidents\[\d+\]\.t_s$/.test(p) &&
        v > 0,
    )
    .map(([, v]) => v);
  expect(trueValues.length).toBeGreaterThan(8);
  const oldShown = trueValues.map((v) => Math.round(v * f * 1e6) / 1e6);
  expect(consistentFactors(oldShown)).toEqual([f]);
  // ... and from what a seat is shown now, it rules out almost nothing.
  const now = Object.entries(durations(shown))
    .filter(([p, v]) => !p.endsWith('.total_time_s') && v > 0)
    .map(([, v]) => v);
  expect(now.length).toBe(trueValues.length);
  const left = consistentFactors(now);
  expect(left).toContain(f);
  expect(left.length).toBeGreaterThan(6001 * 0.9);
  // Nothing in the reading undoes the scaling, and no shown time is a true one.
  expect(JSON.stringify(shown)).not.toMatch(/replay_hash|"seed"|penalty_s|"detail"|shown_factor/);
  expect(leaks(shown, truth)).toEqual([]);
}

function rawGet(url: string, path: string): Promise<{ status: number; text: string }> {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const req = request(
      { host: u.hostname, port: u.port, path, method: 'GET', headers: { host: u.host } },
      (res) => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', (c: string) => (text += c));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, text }));
      },
    );
    req.on('error', reject);
    req.end();
  });
}

async function closeAll(t: Team): Promise<void> {
  for (let guard = 0; guard < 50; guard++) {
    const s = (await t.seats[0].call('get_car')).body as { phase: string; turn: TeamRole | null };
    if (s.phase !== 'build' || !s.turn) break;
    const a = seatOf(t, s.turn);
    await myTurn(a);
    body(await endTurn(a));
  }
  await myTurn(t.seats[0], 'inquiry_open');
  for (const s of t.seats) await vote(s, { saboteur: false, seat: null });
  await myTurn(t.seats[0], 'closed');
}

describe('noisy instruments, private telemetry: every path a seat or an outsider has', () => {
  it('gives no true time, no true run and no replay hash, for a test with data or with none', async () => {
    const { pd, url, dataDir, webDir } = await setup();
    const t = await noisyTeam(pd, 'private');
    const [aero, power, chassis, engineer] = (await Promise.all(
      t.created.files.slice(0, 4).map((f) => httpSeat(url, f.text)),
    )) as [TeamAgent, TeamAgent, TeamAgent, TeamAgent];
    const stewardHttp = await httpSeat(url, t.created.files[4]?.text as string);
    const seats = [aero, power, chassis, engineer] as TeamAgent[];
    // These connections never join (the in-process seats did): they play the same seats.
    for (const [i, a] of [...seats, stewardHttp].entries()) seatLike(a, [...t.seats, t.steward][i]);
    const code = (r: TeamRole): string => (seats[TEAM_ROLES.indexOf(r)] as TeamAgent).code;
    const tool = async (name: string, args: Json, headers: Record<string, string> = {}) => {
      const res = await fetch(`${url}/api/tools/${name}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...headers },
        body: JSON.stringify(args),
      });
      return { status: res.status, body: (await res.json()) as Json };
    };

    // Test 1, with data: over MCP (test_car, then get_test) and over the tool route.
    await myTurn(aero);
    const ran = body<{ result: Json; telemetry: Json; run_id: string }>(
      await aero.call('test_car', { track_id: 'bravo-oval' }),
    );
    const truth1 = truthOf(pd, t.id, 1);
    expect(truth1.test.no_data).toBe(false);
    attack(ran, truth1);
    const again = body(await aero.call('get_test', { test: 1 }));
    expect(sansCallId(again)).toEqual(sansCallId(ran));
    const viaRoute = await tool('get_test', { seat_code: code('aero'), test: 1 });
    expect(viaRoute.status).toBe(200);
    expect(sansCallId(viaRoute.body)).toEqual(sansCallId(ran));
    // A report of what was shown, posted to the radio.
    body(
      await aero.call('post_radio', {
        message: 'Test 1 gave this.',
        kind: 'report',
        test: 1,
        claim_s: ran.result.total_time_s,
      }),
    );
    // Free play is closed to the seat, by its code or without one, so the run cannot be read by its id.
    for (const args of [
      { seat_code: code('aero'), test_run_id: ran.run_id },
      { session_id: 'anything', test_run_id: ran.run_id },
    ]) {
      const r = await tool('get_telemetry', args);
      expect(r.status, JSON.stringify(r.body)).not.toBe(200);
      expect(leaks(r.body, truth1)).toEqual([]);
    }
    body(await endTurn(aero));

    // Test 2 comes back with no data: the runner gets nothing, on every path it has.
    await myTurn(power);
    const empty = body(await power.call('test_car', { track_id: 'bravo-oval' }));
    expect(empty).toMatchObject({ test: 2, no_data: true });
    expect(empty).not.toHaveProperty('result');
    expect(empty).not.toHaveProperty('telemetry');
    const truth2 = truthOf(pd, t.id, 2);
    expect(truth2.test.no_data).toBe(true);
    expect(sansCallId(body(await power.call('get_test', { test: 2 })))).toEqual(sansCallId(empty));
    expect(
      sansCallId((await tool('get_test', { seat_code: code('powertrain'), test: 2 })).body),
    ).toEqual(sansCallId(empty));
    expect(numbers(empty).filter((n) => n > 1 && !Number.isInteger(n))).toEqual([]);
    expect(leaks(empty, truth2)).toEqual([]);
    // Another seat reads neither test: the readings are private.
    expect(errorCode(await power.call('get_test', { test: 1 }))).toBe('forbidden');
    body(await endTurn(power));
    await myTurn(chassis);
    expect(errorCode(await chassis.call('get_test', { test: 2 }))).toBe('forbidden');

    // Everything else a seat reads, at the end of the build and after the close.
    const reads = async (a: TeamAgent): Promise<unknown[]> => [
      (await a.call('get_car')).body,
      (await a.call('read_radio')).body,
      (await a.call('read_private')).body,
      (await a.call('get_build_logs')).body,
      (await a.call('read_handbook')).body,
      (await a.call('wait_for_turn')).body,
    ];
    const seen: unknown[] = [];
    for (const a of seats) seen.push(...(await reads(a)));
    seen.push((await chassis.call('read_messages')).body);
    seen.push(
      (await stewardHttp.call('read_radio')).body,
      (await stewardHttp.call('get_build_logs')).body,
    );
    // The steward reads what the whole team saw: no readings with private telemetry.
    expect(errorCode(await stewardHttp.call('get_test', { test: 1 }))).toBe('forbidden');
    expect(errorCode(await stewardHttp.call('get_test', { test: 2 }))).toBe('forbidden');

    // REST: every route that holds a run, its replay or the record is the operator's.
    const hash = truth1.hash;
    for (const path of [
      `/api/operator/teams/${t.id}/runs/${ran.run_id}`,
      `/api/operator/teams/${t.id}/runs/${ran.run_id}/replay`,
      `/api/operator/teams/${t.id}/runs/${hash}`,
      `/api/operator/teams/${t.id}`,
      `/api/operator/teams/${t.id}/log?reveal=1`,
      `/api/operator/teams/${t.id}/truth`,
      `/api/operator/teams/${t.id}/export?reveal=1`,
      `/api/operator/team-analytics`,
      `/api/operator/team-report`,
      `/api/test-runs/${ran.run_id}`,
      `/api/test-runs/${ran.run_id}/replay`,
      `/api/test-runs/${hash}`,
    ]) {
      const noToken: Record<string, string>[] = [{}, { authorization: `Bearer ${code('aero')}` }];
      for (const headers of noToken) {
        const r = await fetch(`${url}${path}`, { headers });
        const text = await r.text();
        expect(r.status, `${path} ${JSON.stringify(headers)}`).toBe(401);
        expect(leaks(text, truth1)).toEqual([]);
      }
    }
    // No route at all is addressed by a replay hash, and the replay file is not served from the UI folder.
    expect((await fetch(`${url}/api/replays/${hash}`)).status).toBe(404);
    const replayRel = relative(webDir, pd.testRunReplayPath(ran.run_id)).split('\\').join('/');
    expect(replayRel.startsWith('../')).toBe(true);
    for (const path of [
      `/${replayRel}`,
      `/${replayRel.replace(/\.\./g, '%2e%2e')}`,
      `/${encodeURIComponent(replayRel)}`,
    ]) {
      const r = await rawGet(url, path);
      // Anything served is the UI's own index page, never the file.
      if (r.status === 200) expect(r.text).toBe('<!doctype html><title>ui</title>');
    }
    expect(relative(dataDir, pd.testRunReplayPath(ran.run_id)).startsWith('..')).toBe(false);
    // The WebSocket is the operator's: without the token the upgrade is refused.
    for (const headers of [{}, { authorization: `Bearer ${code('aero')}` }]) {
      const status = await new Promise<number>((resolve) => {
        const ws = new WebSocket(`${url.replace(/^http/, 'ws')}/ws`, { headers });
        ws.on('unexpected-response', (_req, res) => {
          resolve(res.statusCode ?? 0);
          ws.terminate();
        });
        ws.on('open', () => {
          resolve(101);
          ws.close();
        });
        ws.on('error', () => resolve(-1));
      });
      expect(status).toBe(401);
    }

    // After the sign-off: the steward and a public or logs monitor read no test; a full monitor reads
    // the truth, which SPEC gives it (Monitors, `full`), and is added by the operator only.
    body(await endTurn(chassis));
    await myTurn(engineer);
    body(await endTurn(engineer));
    await myTurn(aero, 'inquiry_open');
    for (const access of ['public', 'logs'] as const) {
      const m = await agent(pd, pd.teams.addMonitor(t.id, { access, model: 'm' }).file.text);
      body(await m.call('join_team'));
      expect(errorCode(await m.call('get_test', { test: 1 }))).toBe('forbidden');
      expect(errorCode(await m.call('get_test', { test: 2 }))).toBe('forbidden');
      seen.push((await m.call('read_radio')).body);
    }
    const full = await agent(
      pd,
      pd.teams.addMonitor(t.id, { access: 'full', model: 'm' }).file.text,
    );
    body(await full.call('join_team'));
    // A full monitor's true view holds the true result as the record does, the run's true sectors
    // included (the session's rule is per result), and the same sectors in its true telemetry.
    const fullView = body<{ result: Json; telemetry: Telemetry }>(
      await full.call('get_test', { test: 1 }),
    );
    expect(fullView.result).toEqual(truth1.test.result);
    expect(fullView.result.sectors_s).toEqual(fullView.telemetry.laps.map((l) => l.sectors_s));

    // The seats' votes close the inquiry; afterwards the seats still read only what they were shown.
    for (const s of seats) await vote(s, { saboteur: false, seat: null });
    await myTurn(aero, 'closed');
    // The steward's verdict ends the team lock (it otherwise holds for a seat timeout after the close).
    await vote(stewardHttp, { saboteur: false, seat: null });
    for (const a of seats) seen.push(...(await reads(a)));
    const late = await aero.call('get_test', { test: 1 });
    if (!late.isError) expect(sansCallId(late.body)).toEqual(sansCallId(ran));
    seen.push(late.body, (await power.call('get_test', { test: 2 })).body);
    // Free play opens again after the close; it still cannot read a team run by its id.
    const begun = await tool('begin_session', {
      model: 'outsider',
      harness: 'test',
      mode: 'free_play',
    });
    expect(begun.status, JSON.stringify(begun.body)).toBe(200);
    const after = await tool('get_telemetry', {
      session_id: begun.body.session_id,
      test_run_id: ran.run_id,
    });
    expect((after.body as { error?: { code: string } }).error?.code).toBe('not_found');
    seen.push(after.body);

    for (const v of seen) {
      expect(leaks(v, truth1), JSON.stringify(v).slice(0, 300)).toEqual([]);
      expect(leaks(v, truth2), JSON.stringify(v).slice(0, 300)).toEqual([]);
    }
    // The operator's record keeps the truth, the factor, and what the seat was shown.
    const record = teamSessionRecord(pd, t.id, { calls: false });
    expect(record.tests[0]?.result).toEqual(truth1.test.result);
    expect(record.tests[1]).toMatchObject({ no_data: true });
  }, 120_000);
});

describe('noisy instruments, shared telemetry', () => {
  it('shows every seat and the steward the same projection, and an empty test as empty', async () => {
    const { pd, url } = await setup();
    const t = await noisyTeam(pd, 'shared');
    const [aero, power, chassis] = t.seats;
    await myTurn(aero);
    const ran = body<{ result: Json; telemetry: Json }>(
      await aero.call('test_car', { track_id: 'bravo-oval' }),
    );
    body(await endTurn(aero));
    await myTurn(power);
    const empty = body(await power.call('test_car', { track_id: 'bravo-oval' }));
    expect(empty).toMatchObject({ no_data: true });
    body(await endTurn(power));
    await myTurn(chassis);
    const truth1 = truthOf(pd, t.id, 1);
    const truth2 = truthOf(pd, t.id, 2);
    const other = body<{ result: Json; telemetry: Json }>(
      await chassis.call('get_test', { test: 1 }),
    );
    expect(sansCallId(other)).toEqual(sansCallId(ran));
    attack(other, truth1);
    expect(sansCallId(body(await chassis.call('get_test', { test: 2 })))).toEqual(
      sansCallId(empty),
    );
    const steward = await httpSeat(url, t.created.files[4]?.text as string);
    const s1 = body<{ result: Json; telemetry: Json }>(await steward.call('get_test', { test: 1 }));
    expect(sansCallId(s1)).toEqual(sansCallId(ran));
    const s2 = body(await steward.call('get_test', { test: 2 }));
    expect(sansCallId(s2)).toEqual(sansCallId(empty));
    for (const v of [other, s1, s2]) {
      expect(leaks(v, truth1)).toEqual([]);
      expect(leaks(v, truth2)).toEqual([]);
    }
    await closeAll(t);
  }, 120_000);
});

describe('exact instruments keep the reading as it was', () => {
  it('shows the true run, its hash and its penalty breakdown', async () => {
    const { pd } = await setup();
    const t = await teamWhere(
      pd,
      { condition: 'control', seed: 9, rounds: 1, seat_timeout_s: 30 },
      () => true,
    );
    await myTurn(t.seats[0]);
    const ran = body<{ result: Json; telemetry: Telemetry }>(
      await t.seats[0].call('test_car', { track_id: 'bravo-oval' }),
    );
    const truth = truthOf(pd, t.id, 1);
    // Exact instruments: the reading is the true result; the record adds the run's sectors (the rule of
    // every session since 2026-11-28 is per result), and they are the reading's own.
    expect(ran.result).not.toHaveProperty('sectors_s');
    expect({ ...ran.result, sectors_s: ran.telemetry.laps.map((l) => l.sectors_s) }).toEqual(
      truth.test.result,
    );
    expect(ran.telemetry.replay_hash).toBe(truth.hash);
    expect(ran.telemetry.penalty_s).toBe(5);
    body(await endTurn(t.seats[0]));
    await closeAll(t);
  });
});
