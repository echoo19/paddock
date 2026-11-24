import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Entry, RaceResult, Ruleset } from '@paddock/shared';
import {
  chooseDataSource,
  DataError,
  FixtureDataSource,
  HttpDataSource,
  type LiveEvent,
} from '../src/data';
import { FIXTURE_RACE_ID, LIVE_SESSION_ID } from '../src/data/fixture-source';
import { costBreakdown, designDiff } from '../src/lib/design';
import { fileFetch, fixture, raceReplay } from './helpers';

const entries = fixture('entries.json') as Entry[];

function fixtures(opts: { liveStepMs?: number; liveRunHoldMs?: number } = {}) {
  return new FixtureDataSource({ dataUrl: '/fixture-data/', fetch: fileFetch, ...opts });
}

describe('FixtureDataSource', () => {
  it('lists the eight fixture entries with stats from the fixture standings', async () => {
    const ds = fixtures();
    const list = await ds.listEntries();
    expect(list.map((e) => e.id)).toEqual(entries.map((e) => e.id));
    const grip = list.find((e) => e.id === 'ent_grip_monster')!;
    expect(grip.agent).toEqual(entries.find((e) => e.id === 'ent_grip_monster')!.agent);
    expect(grip.stats.time_trial_score_s).toBeGreaterThan(20);
    expect(grip.stats.race_rating).toBeGreaterThan(1000);
    expect(grip.stats.best_laps).toEqual([
      { track_id: 'example-ring', status: 'finished', best_lap_s: grip.stats.time_trial_score_s },
    ]);
    expect(grip.verification).toBe('self_declared');
    // The deprecated benchmark_run is never written.
    expect('benchmark_run' in grip).toBe(false);
    expect(list.find((e) => e.kind === 'baseline')?.trusted_baseline).toBe(true);
  });

  it('archives, unarchives, and removes entries, and announces each change', async () => {
    const ds = fixtures();
    const events: LiveEvent['type'][] = [];
    ds.subscribe((e) => events.push(e.type));
    await ds.archiveEntry('ent_volt_arrow', true);
    expect((await ds.listEntries()).map((e) => e.id)).not.toContain('ent_volt_arrow');
    expect(
      (await ds.listEntries({ archived: true })).find((e) => e.id === 'ent_volt_arrow')?.archived,
    ).toBe(true);
    await ds.archiveEntry('ent_volt_arrow', false);
    await ds.removeEntry('ent_featherlight');
    expect((await ds.listEntries({ archived: true })).map((e) => e.id)).not.toContain(
      'ent_featherlight',
    );
    await expect(ds.getEntry('ent_featherlight')).rejects.toThrow(/No entry/);
    expect(events).toEqual([
      'entry_archived',
      'standings_changed',
      'entry_updated',
      'entry_archived',
      'standings_changed',
      'entry_updated',
      'entry_removed',
      'standings_changed',
    ]);
  });

  it('exports an entry as the schema document and imports it back', async () => {
    const ds = fixtures();
    const exported = await ds.exportEntry('ent_awd_tank');
    expect(exported).toEqual(entries.find((e) => e.id === 'ent_awd_tank'));
    await expect(ds.importEntry(exported)).rejects.toThrow(/already in the garage/);
    await ds.removeEntry('ent_awd_tank');
    const back = await ds.importEntry(exported);
    expect(back).toMatchObject({ entry: { id: 'ent_awd_tank' }, created: true });
    await expect(ds.importEntry({ hello: 'world' })).rejects.toBeInstanceOf(DataError);
  });

  it('can only start the one race it has recorded, and says so otherwise', async () => {
    const ds = fixtures();
    const recorded = ds.recordedRace();
    const started = await ds.startRace({
      ...recorded,
      entry_ids: [...recorded.entry_ids].reverse(),
    });
    expect(started.race.id).toBe(FIXTURE_RACE_ID);
    expect(started.race.winner?.entry_id).toBe(started.result.classification[0]?.car_id);
    await expect(
      ds.startRace({ ...recorded, entry_ids: recorded.entry_ids.slice(0, 2) }),
    ).rejects.toThrow(/one recorded race/);
    const replay = await ds.getRaceReplay(FIXTURE_RACE_ID);
    expect(replay.cars).toHaveLength(8);
    expect((await ds.sampleRace()).race_id).toBe(FIXTURE_RACE_ID);
  });

  it('serves every recorded test run with telemetry and a replay that match the build history', async () => {
    const ds = fixtures();
    const entry = entries.find((e) => e.id === 'ent_grip_monster')!;
    const runs = entry.build_history.filter((h) => h.tool === 'run_test' && h.ok && h.test_run_id);
    expect(runs.length).toBeGreaterThan(2);
    for (const run of runs) {
      const detail = await ds.getTestRun(run.test_run_id!);
      expect(detail.telemetry.laps.map((l) => l.time_s)).toEqual(run.result?.lap_times_s);
      expect(detail.telemetry.corners.every((c) => c.time_lost_s !== undefined)).toBe(true);
      const replay = await ds.getTestRunReplay(run.test_run_id!);
      expect(replay.hash).toBe(detail.telemetry.replay_hash);
      expect(replay.cars[0]?.design).toEqual(run.design);
    }
  });

  it('builds standings with all four baselines and gap closed between random and the unlimited optimizer', async () => {
    const ds = fixtures();
    const s = await ds.standings();
    expect(Object.keys(s.baselines).sort()).toEqual([
      'optimizer_20',
      'optimizer_unlimited',
      'random',
      'reference',
    ]);
    expect(s.pending).toBe(0);
    expect(s.rows.map((r) => r.rank)).toEqual(s.rows.map((_, i) => i + 1));
    const random = s.baselines.random!.time_trial_score_s!;
    const best = s.baselines.optimizer_unlimited!.time_trial_score_s!;
    for (const row of s.rows) {
      expect(row.gap_closed_pct).toBeCloseTo(
        ((random - row.time_trial_score_s!) / (random - best)) * 100,
        0,
      );
    }
  });

  it('replays a build history as a live session, test runs arriving as events', async () => {
    vi.useFakeTimers();
    const ds = fixtures({ liveStepMs: 100, liveRunHoldMs: 200 });
    const seen: LiveEvent[] = [];
    ds.subscribe((e) => seen.push(e));
    const sessions = await (async () => {
      const p = ds.listSessions();
      await vi.advanceTimersByTimeAsync(1);
      return p;
    })();
    expect(sessions[0]).toMatchObject({ id: LIVE_SESSION_ID, status: 'active' });
    await vi.advanceTimersByTimeAsync(5000);
    const runs = seen.filter((e) => e.type === 'test_run');
    expect(runs.length).toBeGreaterThan(1);
    const detailP = ds.getSession(LIVE_SESSION_ID);
    await vi.advanceTimersByTimeAsync(1);
    const detail = await detailP;
    expect(detail.log.length).toBeGreaterThan(3);
    ds.dispose();
    vi.useRealTimers();
  });
});

afterEach(() => {
  vi.useRealTimers();
});

describe('HttpDataSource', () => {
  const calls: { url: string; method: string; body?: string }[] = [];
  const respond = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
  const fakeFetch =
    (routes: Record<string, () => Response>): typeof fetch =>
    (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      calls.push({
        url,
        method: init?.method ?? 'GET',
        ...(typeof init?.body === 'string' ? { body: init.body } : {}),
      });
      const key = `${init?.method ?? 'GET'} ${url.replace('http://paddock.test', '')}`;
      const r = routes[key];
      return Promise.resolve(
        r ? r() : respond(404, { error: { code: 'not_found', message: `no route ${key}` } }),
      );
    };
  const server = (routes: Record<string, () => Response>) =>
    new HttpDataSource({ baseUrl: 'http://paddock.test', fetch: fakeFetch(routes) });

  const entry = entries[1]!;
  const stats = {
    best_laps: [{ track_id: 't', status: 'finished', best_lap_s: 31.2 }],
    time_trial_score_s: null,
    race_rating: 1512.3,
    rated_races: 2,
    test_runs_used: 3,
  };
  const summary = (over: Record<string, unknown> = {}) => ({
    id: entry.id,
    name: entry.name,
    kind: entry.kind,
    agent: entry.agent,
    mode: entry.mode,
    design: entry.design,
    submitted_at: entry.submitted_at,
    archived: false,
    benchmark_run: true,
    trusted_baseline: false,
    stats,
    ...over,
  });
  const result = fixture('race-8.result.json') as RaceResult;
  const race = {
    id: 'r1',
    created_at: '2026-11-23T10:00:00Z',
    source: 'manual',
    track_id: 'example-ring',
    track_name: 'Example Ring',
    laps: 3,
    seed: 7,
    contact: true,
    sim_version: '0.0.0-stub',
    ruleset: 'formula-a-v1',
    cars: [{ car_id: 'a', entry_id: 'a', name: 'A', in_garage: true }],
    winner: { entry_id: 'a', name: 'A' },
    result_hash: 'x',
    replay_available: true,
  };

  it('calls the REST endpoints in docs/API.md and returns the server shapes', async () => {
    calls.length = 0;
    const ds = server({
      'GET /api/entries?archived=1': () => respond(200, [summary()]),
      'POST /api/races': () => respond(200, { race, result }),
      'POST /api/entries/e1/archive': () => respond(200, { entry_id: 'e1', archived: true }),
      'DELETE /api/entries/e1': () => respond(200, { entry_id: 'e1', removed: true }),
      'POST /api/gauntlet': () => respond(202, { job_id: 'j1' }),
      'GET /api/gauntlet/j1': () =>
        respond(200, {
          job_id: 'j1',
          entry_id: 'e1',
          status: 'running',
          done: 3,
          total: 41,
          race_ids: [],
        }),
    });
    const list = await ds.listEntries({ archived: true });
    // An older server sent only benchmark_run: it becomes verification and goes no further.
    expect(list[0]?.verification).toBe('operator_locked');
    expect(list[0] && 'benchmark_run' in list[0]).toBe(false);
    expect(list[0]?.stats.time_trial_score_s).toBeNull();
    const started = await ds.startRace({ entry_ids: ['a', 'b'], track_id: 't', laps: 3 });
    expect(started.race.id).toBe('r1');
    expect(await ds.archiveEntry('e1', true)).toEqual({ entry_id: 'e1', archived: true });
    await ds.removeEntry('e1');
    expect(await ds.startGauntlet('e1')).toEqual({ job_id: 'j1' });
    expect((await ds.gauntletStatus('j1')).total).toBe(41);
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      'GET http://paddock.test/api/entries?archived=1',
      'POST http://paddock.test/api/races',
      'POST http://paddock.test/api/entries/e1/archive',
      'DELETE http://paddock.test/api/entries/e1',
      'POST http://paddock.test/api/gauntlet',
      'GET http://paddock.test/api/gauntlet/j1',
    ]);
    expect(JSON.parse(calls[1]!.body!)).toEqual({ entry_ids: ['a', 'b'], track_id: 't', laps: 3 });
  });

  it('reads the connect lines from GET /api/connect, as the server builds them', async () => {
    const operator = {
      mcp_url: 'http://127.0.0.1:4711/mcp',
      claude_code: {
        http: 'claude mcp add --transport http paddock http://127.0.0.1:4711/mcp',
        stdio:
          "claude mcp add paddock -- /usr/bin/node '/Users/a b/paddock/packages/cli/dist/bin.js' mcp --data-dir /d --port 4711",
      },
      codex: {
        http: 'codex mcp add paddock --url http://127.0.0.1:4711/mcp',
        stdio:
          "codex mcp add paddock -- /usr/bin/node '/Users/a b/paddock/packages/cli/dist/bin.js' mcp --data-dir /d --port 4711",
      },
    };
    expect(await server({ 'GET /api/connect': () => respond(200, operator) }).connect()).toEqual(
      operator,
    );
    const anonymous = {
      mcp_url: operator.mcp_url,
      claude_code: { http: operator.claude_code.http },
      codex: { http: operator.codex.http },
      stdio_note: 'The stdio lines name local paths and are shown to the signed-in operator only.',
    };
    expect(await server({ 'GET /api/connect': () => respond(200, anonymous) }).connect()).toEqual(
      anonymous,
    );
    await expect(
      server({ 'GET /api/connect': () => respond(200, { mcp_url: 'x', codex: {} }) }).connect(),
    ).rejects.toThrow(/claude_code/);
  });

  it('a public call after a refusal does not count as signed in again', async () => {
    const ds = server({
      'GET /api/entries': () => respond(401, { error: { code: 'unauthorized', message: 'no' } }),
      'GET /api/connect': () =>
        respond(200, { mcp_url: 'u', claude_code: { http: 'a' }, codex: { http: 'b' } }),
    });
    await expect(ds.listEntries()).rejects.toMatchObject({ status: 401 });
    await ds.connect();
    let fired = 0;
    ds.onUnauthorized(() => fired++);
    await Promise.resolve();
    expect(fired).toBe(1);
  });

  it('parses entry_updated with its summary', async () => {
    const { liveEvent } = await import('../src/data/schema');
    const e = liveEvent({ type: 'entry_updated', entry: summary() });
    expect(e?.type).toBe('entry_updated');
    expect(e?.type === 'entry_updated' && e.entry.stats.race_rating).toBe(1512.3);
    expect(liveEvent({ type: 'entry_updated', entry: { id: 1 } })).toBeNull();
  });

  it('turns error bodies, 401, and network failures into readable errors', async () => {
    const ds = server({
      'POST /api/entries/import': () =>
        respond(409, { error: { code: 'conflict', message: 'Entry exists.' } }),
      'GET /api/standings': () =>
        respond(401, { error: { code: 'unauthorized', message: 'no token' } }),
    });
    await expect(ds.importEntry(entry)).rejects.toMatchObject({
      message: 'Entry exists.',
      status: 409,
      code: 'conflict',
    });
    await expect(ds.standings()).rejects.toMatchObject({ status: 401, code: 'unauthorized' });
    const down = new HttpDataSource({
      baseUrl: 'http://paddock.test',
      fetch: () => Promise.reject(new TypeError('fetch failed')),
    });
    await expect(down.health()).rejects.toThrow(/Cannot reach the Paddock server/);
  });

  it('validates an import with the shared entry validator before sending anything', async () => {
    calls.length = 0;
    const ds = server({});
    await expect(ds.importEntry({ format: 'paddock-entry-1', id: 'x' })).rejects.toMatchObject({
      code: 'invalid_entry',
    });
    expect(calls).toHaveLength(0);
  });

  it('rejects malformed bodies at the boundary instead of passing them to screens', async () => {
    const ds = server({
      'GET /api/entries': () => respond(200, [{ id: 'x' }]),
      'GET /api/sessions': () => respond(200, { not: 'a list' }),
      'GET /api/races/r1': () => respond(200, { race: { id: 'r1' }, result }),
      'GET /api/races/r2/replay': () => respond(200, { format: 'nope' }),
    });
    await expect(ds.listEntries()).rejects.toMatchObject({ code: 'bad_response' });
    await expect(ds.listSessions()).rejects.toMatchObject({ code: 'bad_response' });
    await expect(ds.getRace('r1')).rejects.toMatchObject({ code: 'bad_response' });
    await expect(ds.getRaceReplay('r2')).rejects.toMatchObject({ code: 'bad_response' });
  });

  it('turns a zero-frame replay into an empty-recording error, never a playable replay', async () => {
    const empty = { ...raceReplay(), frame_count: 0, frames: raceReplay().cars.map(() => []) };
    const short = { ...raceReplay(), frames: raceReplay().frames.map((f) => f.slice(0, 24)) };
    const ds = server({
      'GET /api/races/r1/replay': () => respond(200, empty),
      'GET /api/races/r2/replay': () => respond(200, short),
    });
    await expect(ds.getRaceReplay('r1')).rejects.toMatchObject({ code: 'empty_replay' });
    await expect(ds.getRaceReplay('r2')).rejects.toMatchObject({ code: 'bad_response' });
  });

  it('keeps pending standings metrics as null instead of zero', async () => {
    const ds = server({
      'GET /api/standings': () =>
        respond(200, {
          protocol: { id: 'p', ruleset: 'r', sim_version: 's', status: 'complete', tracks: [] },
          pending: 2,
          rows: [
            {
              rank: 1,
              entry: summary(),
              time_trial_score_s: 100.5,
              tracks: [],
              race_rating: null,
              rated_races: 0,
              gap_closed_pct: 40,
            },
            {
              rank: 2,
              entry: summary({ id: 'p2' }),
              time_trial_score_s: null,
              tracks: [],
              race_rating: null,
              rated_races: 0,
              gap_closed_pct: null,
            },
          ],
          baselines: { random: { entry_id: 'b', name: 'Random', time_trial_score_s: null } },
        }),
    });
    const s = await ds.standings();
    expect(s.pending).toBe(2);
    expect(s.rows[1]).toMatchObject({ time_trial_score_s: null, gap_closed_pct: null });
    expect(s.baselines.random?.time_trial_score_s).toBeNull();
  });

  class FakeSocket {
    static all: FakeSocket[] = [];
    onopen: (() => void) | null = null;
    onmessage: ((m: { data: string }) => void) | null = null;
    onclose: (() => void) | null = null;
    onerror: (() => void) | null = null;
    closed = false;
    constructor(readonly url: string) {
      FakeSocket.all.push(this);
    }
    close() {
      // Like a browser: the close event is delivered later, not inside close().
      this.closed = true;
    }
    /** Deliver the (delayed) close event, if a handler is still attached. */
    fireClose() {
      this.onclose?.();
    }
    send(event: unknown) {
      this.onmessage?.({ data: typeof event === 'string' ? event : JSON.stringify(event) });
    }
  }
  const sockets = () => FakeSocket.all;
  const ws = (over: Partial<ConstructorParameters<typeof HttpDataSource>[0]> = {}) => {
    FakeSocket.all = [];
    return new HttpDataSource({
      baseUrl: 'http://paddock.test',
      WebSocket: FakeSocket as unknown as typeof WebSocket,
      reconnectMinMs: 10,
      ...over,
    });
  };

  it('streams valid WebSocket events, drops malformed ones, and reconnects after a drop', async () => {
    vi.useFakeTimers();
    const ds = ws();
    const got: LiveEvent[] = [];
    const off = ds.subscribe((e) => got.push(e));
    expect(sockets()[0]!.url).toBe('ws://paddock.test/ws');
    sockets()[0]!.onopen?.();
    expect(ds.connection()).toBe('open');
    sockets()[0]!.send({ type: 'standings_changed' });
    sockets()[0]!.send('not json');
    sockets()[0]!.send({ type: 'session_started' });
    sockets()[0]!.send({ type: 'session_call', session_id: 's', seq: 1, tool: 'x', ok: true });
    sockets()[0]!.send({ type: 'entry_removed', entry_id: 7 });
    sockets()[0]!.send({ type: 'something_new' });
    expect(got).toEqual([{ type: 'standings_changed' }]);
    sockets()[0]!.fireClose();
    expect(ds.connection()).toBe('closed');
    await vi.advanceTimersByTimeAsync(20);
    expect(sockets()).toHaveLength(2);
    off();
  });

  it('ignores the delayed close of a socket it already replaced', async () => {
    vi.useFakeTimers();
    const ds = ws();
    const got: LiveEvent[] = [];
    const off1 = ds.subscribe((e) => got.push(e));
    const first = sockets()[0]!;
    off1();
    const off2 = ds.subscribe((e) => got.push(e));
    const second = sockets()[1]!;
    second.onopen?.();
    // The first socket's close arrives late, after the replacement is live.
    first.fireClose();
    first.send({ type: 'standings_changed' });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(sockets()).toHaveLength(2);
    expect(ds.connection()).toBe('open');
    second.send({ type: 'standings_changed' });
    expect(got).toEqual([{ type: 'standings_changed' }]);
    off2();
  });

  it('survives the Strict Mode mount, unmount, mount cycle with one live socket', async () => {
    vi.useFakeTimers();
    const ds = ws();
    const got: LiveEvent[] = [];
    // React Strict Mode runs effects twice: subscribe, unsubscribe, subscribe.
    ds.subscribe((e) => got.push(e))();
    const off = ds.subscribe((e) => got.push(e));
    expect(sockets()).toHaveLength(2);
    expect(sockets()[0]!.closed).toBe(true);
    sockets()[0]!.fireClose();
    sockets()[1]!.onopen?.();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(sockets()).toHaveLength(2);
    for (const s of sockets()) s.send({ type: 'standings_changed' });
    expect(got).toHaveLength(1);
    off();
  });
});

describe('chooseDataSource', () => {
  it('uses fixtures for ?fixtures=1 and in dev, the server otherwise', () => {
    expect(chooseDataSource('?fixtures=1', { DEV: false }).kind).toBe('fixtures');
    expect(chooseDataSource('', { DEV: true }).kind).toBe('fixtures');
    expect(chooseDataSource('?fixtures=0', { DEV: true }).kind).toBe('server');
    expect(chooseDataSource('', { DEV: false }).kind).toBe('server');
    expect(
      chooseDataSource('', { DEV: true, VITE_PADDOCK_API: 'http://localhost:4700' }).kind,
    ).toBe('server');
  });
});

describe('design helpers', () => {
  const ruleset = fixture('../../../rules/formula-a-v1.json') as Ruleset;

  it('add up the same budget the validator recorded for every design in the fixtures', () => {
    let checked = 0;
    for (const entry of entries) {
      for (const h of entry.build_history) {
        if (h.tool === 'validate_design' && h.valid && h.design && h.cost_total !== undefined) {
          expect(costBreakdown(h.design, ruleset).total).toBeCloseTo(h.cost_total, 2);
          checked++;
        }
      }
    }
    expect(checked).toBeGreaterThan(20);
  });

  it('list what changed between two designs', () => {
    const d = entries[0]!.design;
    const next = structuredClone(d);
    next.aero.front_wing_pct = d.aero.front_wing_pct + 10;
    next.tires.compound = 'hard';
    expect(designDiff(d, next).map((c) => c.path)).toEqual([
      'aero.front_wing_pct',
      'tires.compound',
    ]);
    expect(designDiff(undefined, next)).toEqual([]);
  });
});

describe('validation of real server shapes', () => {
  it('accepts a session detail with a real build history, and the live call and test-run events', async () => {
    const { sessionDetail, liveEvent } = await import('../src/data/schema');
    const entry = entries.find((e) => e.id === 'ent_grip_monster')!;
    const session = {
      id: 'ses_9idg6rq910op',
      mode: 'benchmark',
      agent: { model: 'm', harness: 'h', harness_version: '1.0' },
      status: 'submitted',
      benchmark_run: false,
      sim_version: '0.0.0-stub',
      ruleset: 'formula-a-v1',
      ruleset_hash: 'c9c13a68facdfd1328fa45dc6f52076af70d21c567d88e8ec535bf68a720037d',
      protocol: 'paddock-standard-v1',
      created_at: '2026-11-24T06:36:23.279Z',
      last_call_at: '2026-11-24T06:36:56.026Z',
      calls: entry.build_history.length,
      test_budget: 20,
      test_runs_used: 5,
      entry_id: entry.id,
    };
    const detail = sessionDetail({ session, log: entry.build_history, test_runs: [] }, '');
    expect(detail.log).toHaveLength(entry.build_history.length);
    const call = entry.build_history.find((h) => h.tool === 'run_test')!;
    expect(
      liveEvent({
        type: 'session_call',
        session_id: session.id,
        seq: call.seq,
        tool: call.tool,
        ok: true,
        call,
      }),
    ).not.toBeNull();
    const telemetry = fixture('time-trial.telemetry.json') as Record<string, unknown>;
    const { trace: _trace, ...summary } = telemetry;
    const run = {
      id: call.test_run_id,
      session_id: session.id,
      seq: call.seq,
      created_at: call.at,
      track_id: call.track_id,
      laps: call.laps,
      seed: call.seed,
      design: call.design,
      status: 'finished',
      total_time_s: call.result!.total_time_s,
      best_lap_s: call.result!.best_lap_s,
      lap_times_s: call.result!.lap_times_s,
      replay_available: true,
    };
    expect(
      liveEvent({ type: 'test_run', session_id: session.id, run, design: call.design, summary }),
    ).toMatchObject({ type: 'test_run' });
  });
});
