import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Entry, Ruleset } from '@paddock/shared';
import {
  chooseDataSource,
  DataError,
  FixtureDataSource,
  HttpDataSource,
  type LiveEvent,
} from '../src/data';
import { FIXTURE_RACE_ID, LIVE_SESSION_ID } from '../src/data/fixture-source';
import { costBreakdown, designDiff } from '../src/lib/design';
import { fileFetch, fixture } from './helpers';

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
    expect(grip.stats.best_laps?.['example-ring']).toBe(grip.stats.time_trial_score_s);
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
      'entry_archived',
      'standings_changed',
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
    expect(back.id).toBe('ent_awd_tank');
    await expect(ds.importEntry({ hello: 'world' })).rejects.toBeInstanceOf(DataError);
  });

  it('can only start the one race it has recorded, and says so otherwise', async () => {
    const ds = fixtures();
    const recorded = ds.recordedRace();
    const started = await ds.startRace({
      ...recorded,
      entry_ids: [...recorded.entry_ids].reverse(),
    });
    expect(started.race_id).toBe(FIXTURE_RACE_ID);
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
    expect(s.sample).toBe(true);
    expect(s.baselines.map((b) => b.kind)).toEqual([
      'reference',
      'random',
      'optimizer_20',
      'optimizer_unlimited',
    ]);
    const random = s.baselines[1]!.time_trial_score_s!;
    const best = s.baselines[3]!.time_trial_score_s!;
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
    (routes: Record<string, Response>): typeof fetch =>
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
        r ?? respond(404, { error: { code: 'not_found', message: `no route ${key}` } }),
      );
    };

  it('calls the endpoints in the API sketch', async () => {
    calls.length = 0;
    const ds = new HttpDataSource({
      baseUrl: 'http://paddock.test',
      fetch: fakeFetch({
        'GET /api/entries?archived=1': respond(200, []),
        'POST /api/races': respond(200, { race_id: 'r1', result: {} }),
        'POST /api/entries/e1/archive': respond(200, { archived: true }),
        'DELETE /api/entries/e1': new Response(null, { status: 204 }),
        'POST /api/gauntlet': respond(200, { job_id: 'j1' }),
        'GET /api/standings': respond(200, { rows: [], baselines: [], protocol: 'p' }),
      }),
    });
    await ds.listEntries({ archived: true });
    await ds.startRace({ entry_ids: ['a', 'b'], track_id: 't', laps: 3 });
    await ds.archiveEntry('e1', true);
    await ds.removeEntry('e1');
    await ds.startGauntlet('e1');
    await ds.standings();
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      'GET http://paddock.test/api/entries?archived=1',
      'POST http://paddock.test/api/races',
      'POST http://paddock.test/api/entries/e1/archive',
      'DELETE http://paddock.test/api/entries/e1',
      'POST http://paddock.test/api/gauntlet',
      'GET http://paddock.test/api/standings',
    ]);
    expect(JSON.parse(calls[1]!.body!)).toEqual({ entry_ids: ['a', 'b'], track_id: 't', laps: 3 });
    expect(ds.mcpUrl).toBe('http://paddock.test/mcp');
  });

  it('turns error bodies and network failures into readable errors', async () => {
    const ds = new HttpDataSource({
      baseUrl: 'http://paddock.test',
      fetch: fakeFetch({
        'POST /api/entries/import': respond(409, {
          error: { code: 'conflict', message: 'Entry exists.' },
        }),
      }),
    });
    await expect(ds.importEntry({})).rejects.toMatchObject({
      message: 'Entry exists.',
      status: 409,
      code: 'conflict',
    });
    const down = new HttpDataSource({
      baseUrl: 'http://paddock.test',
      fetch: () => Promise.reject(new TypeError('fetch failed')),
    });
    await expect(down.health()).rejects.toThrow(/Cannot reach the Paddock server/);
  });

  it('schema-checks replays before handing them to the renderer', async () => {
    const ds = new HttpDataSource({
      baseUrl: 'http://paddock.test',
      fetch: fakeFetch({ 'GET /api/races/r1/replay': respond(200, { format: 'nope' }) }),
    });
    await expect(ds.getRaceReplay('r1')).rejects.toThrow(/must/);
  });

  it('streams WebSocket events to subscribers and reconnects', async () => {
    vi.useFakeTimers();
    const sockets: FakeSocket[] = [];
    class FakeSocket {
      onopen: (() => void) | null = null;
      onmessage: ((m: { data: string }) => void) | null = null;
      onclose: (() => void) | null = null;
      onerror: (() => void) | null = null;
      constructor(readonly url: string) {
        sockets.push(this);
      }
      close() {
        this.onclose?.();
      }
    }
    const ds = new HttpDataSource({
      baseUrl: 'http://paddock.test',
      WebSocket: FakeSocket as unknown as typeof WebSocket,
      reconnectMinMs: 10,
    });
    const got: LiveEvent[] = [];
    const off = ds.subscribe((e) => got.push(e));
    expect(sockets[0]!.url).toBe('ws://paddock.test/ws');
    sockets[0]!.onopen?.();
    expect(ds.connection()).toBe('open');
    sockets[0]!.onmessage?.({ data: JSON.stringify({ type: 'standings_changed' }) });
    sockets[0]!.onmessage?.({ data: 'not json' });
    expect(got).toEqual([{ type: 'standings_changed' }]);
    sockets[0]!.close();
    expect(ds.connection()).toBe('closed');
    await vi.advanceTimersByTimeAsync(20);
    expect(sockets).toHaveLength(2);
    off();
    vi.useRealTimers();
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
