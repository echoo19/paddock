import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import {
  validate,
  type Entry,
  type EntryDetail,
  type EntrySummary,
  type GauntletJob,
  type HealthResponse,
  type RaceDetail,
  type SessionDetail,
  type Standings,
  type TestRunDetail,
  type WsEvent,
} from '@paddock/shared';
import { startServer, type RunningServer } from '../src/http.js';
import type { Paddock } from '../src/paddock.js';
import { minimalDesign, openPaddock, referenceDesign, tempDir } from './helpers.js';
import { MockAgent, runFullLoop } from './mock-agent.js';

let p: Paddock;
let server: RunningServer;
let cleanup: () => void;
let dataDir: string;

beforeEach(async () => {
  const t = tempDir('http');
  cleanup = t.cleanup;
  dataDir = t.dir;
  p = openPaddock(t.dir);
  const web = join(t.dir, 'web');
  mkdirSync(join(web, 'assets'), { recursive: true });
  writeFileSync(join(web, 'index.html'), '<!doctype html><title>Paddock UI</title>');
  writeFileSync(join(web, 'assets', 'app.js'), 'console.log(1)');
  server = await startServer({ paddock: p, port: 0, webDistDir: web, warm: false });
});

afterEach(async () => {
  await server.close();
  await p.idle();
  p.close();
  cleanup();
});

async function api<T>(
  method: string,
  path: string,
  body?: unknown,
): Promise<{ status: number; body: T }> {
  const res = await fetch(`${server.url}${path}`, {
    method,
    headers: body === undefined ? {} : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, body: (text ? JSON.parse(text) : undefined) as T };
}

async function tool<T = unknown>(
  name: string,
  args: unknown,
): Promise<{ status: number; body: T }> {
  return api<T>('POST', `/api/tools/${name}`, args);
}

function wsEvents(): Promise<{ events: WsEvent[]; ws: WebSocket }> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`${server.url.replace('http', 'ws')}/ws`);
    const events: WsEvent[] = [];
    ws.on('message', (data) => {
      const event = JSON.parse((data as Buffer).toString('utf8')) as WsEvent;
      events.push(event);
      if (event.type === 'hello') resolve({ events, ws });
    });
    ws.on('error', reject);
  });
}

async function until(check: () => boolean, ms = 3000): Promise<void> {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > ms) throw new Error('timed out waiting');
    await new Promise((r) => setTimeout(r, 10));
  }
}

describe('REST', () => {
  it('reports health and serves the web UI', async () => {
    const health = await api<HealthResponse>('GET', '/api/health');
    expect(health.body).toMatchObject({
      ok: true,
      app: 'paddock',
      sim_backend: 'stub',
      sim_version: '0.0.0-stub',
      ruleset: 'formula-a-v1',
      data_dir: dataDir,
    });
    const page = await fetch(`${server.url}/`);
    expect(await page.text()).toContain('Paddock UI');
    const deep = await fetch(`${server.url}/garage/some-entry`);
    expect(await deep.text()).toContain('Paddock UI');
    const asset = await fetch(`${server.url}/assets/app.js`);
    expect(asset.headers.get('content-type')).toMatch(/javascript/);
    expect((await fetch(`${server.url}/assets/missing.js`)).status).toBe(404);
    expect((await fetch(`${server.url}/..%2f..%2fpackage.json`)).status).not.toBe(200);
    expect((await api('GET', '/api/nothing')).status).toBe(404);
  });

  it('serves rules, tracks, entries, races, replays, and the sample race', async () => {
    const rules = await api<{ ruleset: { id: string }; benchmark: { test_budget: number } }>(
      'GET',
      '/api/rules',
    );
    expect(rules.body.ruleset.id).toBe('formula-a-v1');
    expect(rules.body.benchmark.test_budget).toBe(20);
    const tracks = await api<{ id: string }[]>('GET', '/api/tracks');
    expect(tracks.body.map((t) => t.id)).toEqual(['alpha-ring', 'bravo-oval', 'charlie-loop']);
    expect((await api<unknown[]>('GET', '/api/tracks?held_out=1')).body).toHaveLength(8);
    const geo = await api('GET', '/api/tracks/alpha-ring');
    expect(validate.trackGeometry(geo.body).ok).toBe(true);

    const entries = await api<EntrySummary[]>('GET', '/api/entries');
    expect(entries.body).toHaveLength(4);
    const one = await api<EntryDetail>('GET', '/api/entries/baseline-reference');
    expect(one.body.entry.id).toBe('baseline-reference');
    expect((await api('GET', '/api/entries/nobody')).status).toBe(404);

    const sample = await api<{ race_id: string }>('GET', '/api/sample-race');
    const race = await api<RaceDetail>('GET', `/api/races/${sample.body.race_id}`);
    expect(race.body.race.source).toBe('sample');
    const replay = await api('GET', `/api/races/${sample.body.race_id}/replay`);
    expect(validate.replay(replay.body).ok).toBe(true);
    const verify = await api<{ match: boolean }>(
      'POST',
      `/api/races/${sample.body.race_id}/verify`,
    );
    expect(verify.body.match).toBe(true);

    const made = await api<RaceDetail>('POST', '/api/races', {
      entry_ids: ['baseline-reference', 'baseline-random'],
      track_id: 'charlie-loop',
      laps: 1,
      seed: 5,
    });
    expect(made.status).toBe(200);
    expect(made.body.race.source).toBe('manual');
    const list = await api<{ id: string }[]>('GET', '/api/races');
    expect(list.body[0]?.id).toBe(made.body.race.id);
    const bad = await api<{ error: { code: string } }>('POST', '/api/races', {
      entry_ids: ['baseline-reference'],
      track_id: 'charlie-loop',
    });
    expect(bad.status).toBe(400);
    expect(bad.body.error.code).toBe('invalid_arguments');
  });

  it('serves stored replays gzip-encoded to clients that accept it', async () => {
    const id = p.sampleRaceId() as string;
    const raw = await new Promise<{ encoding: string | undefined; bytes: number }>((resolve) => {
      httpRequest(
        `${server.url}/api/races/${id}/replay`,
        { headers: { 'accept-encoding': 'gzip' } },
        (res) => {
          let bytes = 0;
          res.on('data', (c: Buffer) => (bytes += c.length));
          res.on('end', () => resolve({ encoding: res.headers['content-encoding'], bytes }));
        },
      ).end();
    });
    expect(raw.encoding).toBe('gzip');
    const plain = await new Promise<string>((resolve) => {
      httpRequest(`${server.url}/api/races/${id}/replay`, (res) => {
        let text = '';
        res.on('data', (c: Buffer) => (text += c.toString()));
        res.on('end', () => resolve(text));
      }).end();
    });
    expect(validate.replay(JSON.parse(plain)).ok).toBe(true);
    expect(raw.bytes).toBeLessThan(plain.length);
  });

  it('refuses requests not addressed to localhost', async () => {
    const status = await new Promise<number>((resolve) => {
      httpRequest(`${server.url}/api/health`, { headers: { host: 'evil.example:4700' } }, (res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      }).end();
    });
    expect(status).toBe(403);
    const foreign = await fetch(`${server.url}/api/tools/begin_session`, {
      method: 'POST',
      headers: { 'content-type': 'text/plain', origin: 'https://evil.example' },
      body: JSON.stringify({ model: 'm', harness: 'h', mode: 'free_play' }),
    });
    expect(foreign.status).toBe(403);
    const local = await fetch(`${server.url}/api/health`, {
      headers: { origin: 'http://localhost:5173' },
    });
    expect(local.status).toBe(200);
  });

  it('imports, exports, archives, and removes entries; standings follow', async () => {
    const exported = await fetch(`${server.url}/api/entries/baseline-random/export`);
    expect(exported.headers.get('content-disposition')).toMatch(/baseline-random\.json/);
    const file = (await exported.json()) as Entry;
    expect(file).toEqual(JSON.parse(readFileSync(p.entryPath('baseline-random'), 'utf8')));

    const archived = await api('POST', '/api/entries/baseline-random/archive', { archived: true });
    expect(archived.body).toEqual({ entry_id: 'baseline-random', archived: true });
    let standings = await api<Standings>('GET', '/api/standings');
    expect(standings.body.rows.map((r) => r.entry.id)).not.toContain('baseline-random');
    expect((await api<EntrySummary[]>('GET', '/api/entries?archived=1')).body).toHaveLength(4);
    await api('POST', '/api/entries/baseline-random/archive', { archived: false });

    const removed = await api('DELETE', '/api/entries/baseline-random');
    expect(removed.body).toEqual({ entry_id: 'baseline-random', removed: true });
    standings = await api<Standings>('GET', '/api/standings');
    expect(standings.body.rows.map((r) => r.entry.id)).not.toContain('baseline-random');
    expect(standings.body.baselines.random).toBeUndefined();
    expect(standings.body.rows.every((r) => r.gap_closed_pct === null)).toBe(true);

    const imported = await api<{ created: boolean }>('POST', '/api/entries/import', file);
    expect(imported.body.created).toBe(true);
    standings = await api<Standings>('GET', '/api/standings');
    expect(standings.body.rows.map((r) => r.entry.id)).toContain('baseline-random');
    const conflict = await api<{ error: { code: string } }>('POST', '/api/entries/import', {
      ...file,
      notes: 'changed',
    });
    expect(conflict.status).toBe(409);
    expect(conflict.body.error.code).toBe('conflict');
  });

  it('has no endpoint that changes a frozen entry', async () => {
    const before = readFileSync(p.entryPath('baseline-reference'), 'utf8');
    const patch = { ...JSON.parse(before), notes: 'hacked', name: 'Hacked' };
    for (const method of ['PUT', 'PATCH', 'POST']) {
      const res = await api('' + method, '/api/entries/baseline-reference', patch);
      expect([404, 405]).toContain(res.status);
    }
    expect((await api('POST', '/api/entries/import', patch)).status).toBe(409);
    await api('POST', '/api/entries/baseline-reference/archive', { archived: true, notes: 'x' });
    await api('POST', '/api/entries/baseline-reference/archive', { archived: false });
    const sid = (
      await tool<{ session_id: string }>('begin_session', {
        model: 'm',
        harness: 'h',
        mode: 'free_play',
      })
    ).body.session_id;
    const edit = await tool<{ error: { code: string } }>('submit_entry', {
      session_id: sid,
      entry_id: 'baseline-reference',
      design: referenceDesign,
      name: 'Hacked',
      notes: 'x',
    });
    expect(edit.status).toBe(400);
    expect(readFileSync(p.entryPath('baseline-reference'), 'utf8')).toBe(before);
  });
});

describe('tool endpoints', () => {
  it('mirror the MCP tools with HTTP status codes', async () => {
    const begin = await tool<{ session_id: string }>('begin_session', {
      model: 'm',
      harness: 'curl',
      mode: 'benchmark',
    });
    expect(begin.status).toBe(200);
    const sid = begin.body.session_id;
    const forbidden = await tool<{ error: { code: string } }>('list_entries', { session_id: sid });
    expect(forbidden.status).toBe(403);
    expect(forbidden.body.error.code).toBe('forbidden');
    const heldOut = p.tracks.heldOutTracks()[0]?.track.id as string;
    expect((await tool('get_track', { session_id: sid, track_id: heldOut })).status).toBe(404);
    expect((await tool('nope', { session_id: sid })).status).toBe(404);
    const invalid = await tool<{ error: { code: string; details: unknown } }>('run_test', {
      session_id: sid,
      design: { ...minimalDesign, powertrain: { ...minimalDesign.powertrain, engine_tier: 9 } },
      track_id: 'alpha-ring',
    });
    expect(invalid.status).toBe(422);
    expect(invalid.body.error.details).toMatchObject({ valid: false });
    const badJson = await fetch(`${server.url}/api/tools/get_rules`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{not json',
    });
    expect(badJson.status).toBe(400);
  });

  it('enforces the budget atomically under concurrent calls', async () => {
    const sid = (
      await tool<{ session_id: string }>('begin_session', {
        model: 'm',
        harness: 'parallel',
        mode: 'benchmark',
      })
    ).body.session_id;
    const results = await Promise.all(
      Array.from({ length: 26 }, () =>
        tool<{ error?: { code: string } }>('run_test', {
          session_id: sid,
          design: minimalDesign,
          track_id: 'alpha-ring',
          laps: 1,
        }),
      ),
    );
    expect(results.filter((r) => r.status === 200)).toHaveLength(20);
    const refused = results.filter((r) => r.status !== 200);
    expect(refused).toHaveLength(6);
    expect(refused.every((r) => r.body.error?.code === 'budget_exhausted')).toBe(true);
    const session = await api<SessionDetail>('GET', `/api/sessions/${sid}`);
    expect(session.body.session.test_runs_used).toBe(20);
    expect(session.body.test_runs).toHaveLength(20);
    expect(session.body.log).toHaveLength(27);
  });
});

describe('WebSocket', () => {
  it('broadcasts session calls and test runs, then the replay can be fetched', async () => {
    const { events, ws } = await wsEvents();
    try {
      const sid = (
        await tool<{ session_id: string }>('begin_session', {
          model: 'm',
          harness: 'ws',
          mode: 'free_play',
        })
      ).body.session_id;
      const run = await tool<{ test_run_id: string }>('run_test', {
        session_id: sid,
        design: referenceDesign,
        track_id: 'alpha-ring',
        laps: 1,
      });
      await until(() => events.some((e) => e.type === 'test_run'));
      const testRun = events.find((e) => e.type === 'test_run');
      expect(testRun).toMatchObject({
        session_id: sid,
        run: { id: run.body.test_run_id, track_id: 'alpha-ring' },
        design: referenceDesign,
      });
      expect(events.some((e) => e.type === 'session_started')).toBe(true);
      expect(
        events.filter((e) => e.type === 'session_call').map((e) => (e as { tool: string }).tool),
      ).toEqual(['begin_session', 'run_test']);
      const replay = await api('GET', `/api/test-runs/${run.body.test_run_id}/replay`);
      expect(validate.replay(replay.body).ok).toBe(true);
      const detail = await api<TestRunDetail>('GET', `/api/test-runs/${run.body.test_run_id}`);
      expect(detail.body.telemetry.trace).toBeDefined();

      await tool('submit_entry', {
        session_id: sid,
        design: referenceDesign,
        name: 'WS car',
        notes: 'n',
      });
      await until(() => events.some((e) => e.type === 'entry_submitted'));
      const { body } = await api<{ job_id: string }>('POST', '/api/gauntlet', {
        entry_id: (events.find((e) => e.type === 'entry_submitted') as { entry: { id: string } })
          .entry.id,
      });
      await until(() => events.some((e) => e.type === 'gauntlet_finished'), 20000);
      expect(events.filter((e) => e.type === 'gauntlet_progress').length).toBeGreaterThan(0);
      const job = await api<GauntletJob>('GET', `/api/gauntlet/${body.job_id}`);
      expect(job.body.status).toBe('done');
      expect(job.body.done).toBe(job.body.total);
      const sessions = await api<{ id: string }[]>('GET', '/api/sessions');
      expect(sessions.body.map((s) => s.id)).toContain(sid);
    } finally {
      ws.close();
    }
  });
});

describe('MCP over Streamable HTTP', () => {
  it('a scripted agent completes the full loop in free play and in benchmark mode', async () => {
    for (const mode of ['free_play', 'benchmark'] as const) {
      const agent = new MockAgent();
      await agent.connect(new StreamableHTTPClientTransport(new URL(`${server.url}/mcp`)));
      try {
        const result = await runFullLoop(agent, referenceDesign, mode);
        expect(result.entryId).toMatch(/^ent_/);
        if (mode === 'free_play') expect(result.raceId).toMatch(/^race_/);
        expect(result.standingsRows).toBeGreaterThanOrEqual(5);
        const entry = p.getEntryFile(result.entryId);
        expect(entry.mode).toBe(mode);
        expect(entry.build_history.at(-1)?.tool).toBe('submit_entry');
      } finally {
        await agent.close();
      }
    }
  });

  it('returns refusals as tool errors with the error object', async () => {
    const agent = new MockAgent();
    await agent.connect(new StreamableHTTPClientTransport(new URL(`${server.url}/mcp`)));
    try {
      const sid = (
        await agent.call('begin_session', { model: 'm', harness: 'h', mode: 'benchmark' })
      ).session_id;
      const err = await agent.fail('start_race', {
        session_id: sid,
        entry_ids: ['baseline-random', 'baseline-reference'],
        track_id: 'alpha-ring',
      });
      expect(err.code).toBe('forbidden');
      expect((await agent.fail('get_rules', { session_id: 'missing' })).code).toBe(
        'unknown_session',
      );
    } finally {
      await agent.close();
    }
  });
});
