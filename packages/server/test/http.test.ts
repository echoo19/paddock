import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { connect } from 'node:net';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import {
  OPERATOR_COOKIE,
  validate,
  type BenchmarkLockState,
  type ConnectInfo,
  type CreateRunTokenResult,
  type Entry,
  type EntryDetail,
  type EntrySummary,
  type GauntletJob,
  type GetRulesResult,
  type HealthResponse,
  type RaceDetail,
  type RaceIdPage,
  type RulesResponse,
  type SessionDetail,
  type SignInLink,
  type Standings,
  type TestRunDetail,
  type WsEvent,
} from '@gt3/shared';
import { startServer, type RunningServer } from '../src/http.js';
import { shellQuote } from '../src/connect.js';
import type { Gt3 } from '../src/gt3.js';
import { WorkerSimPool } from '../src/sim-pool.js';
import { minimalDesign, openGt3, referenceDesign, tempDir } from './helpers.js';
import { MockAgent, runFullLoop } from './mock-agent.js';

let p: Gt3;
let server: RunningServer;
let cleanup: () => void;
let dataDir: string;

beforeEach(async () => {
  const t = tempDir('http');
  cleanup = t.cleanup;
  dataDir = t.dir;
  p = await openGt3(t.dir, { pool: new WorkerSimPool({ kind: 'stub' }, 2) });
  const web = join(t.dir, 'web');
  mkdirSync(join(web, 'assets'), { recursive: true });
  writeFileSync(join(web, 'index.html'), '<!doctype html><title>Project: GT3 UI</title>');
  writeFileSync(join(web, 'assets', 'app.js'), 'console.log(1)');
  server = await startServer({
    gt3: p,
    port: 0,
    webDistDir: web,
    warm: false,
    allowOrigins: ['http://localhost:5173'],
  });
});

afterEach(async () => {
  await server.close();
  await p.close();
  cleanup();
});

interface Res<T> {
  status: number;
  body: T;
}

async function call<T>(
  method: string,
  path: string,
  body?: unknown,
  headers: Record<string, string> = { authorization: `Bearer ${p.operatorToken}` },
): Promise<Res<T>> {
  const res = await fetch(`${server.url}${path}`, {
    method,
    headers: { ...headers, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, body: (text ? JSON.parse(text) : undefined) as T };
}

const api = <T>(method: string, path: string, body?: unknown): Promise<Res<T>> =>
  call<T>(method, path, body);
const anon = <T>(method: string, path: string, body?: unknown): Promise<Res<T>> =>
  call<T>(method, path, body, {});
const tool = <T = unknown>(name: string, args: unknown): Promise<Res<T>> =>
  anon<T>('POST', `/api/tools/${name}`, args);

function wsEvents(
  headers: Record<string, string> = { authorization: `Bearer ${p.operatorToken}` },
): Promise<{
  events: WsEvent[];
  ws: WebSocket;
}> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`${server.url.replace('http', 'ws')}/ws`, { headers });
    const events: WsEvent[] = [];
    ws.on('message', (data) => {
      const event = JSON.parse((data as Buffer).toString('utf8')) as WsEvent;
      events.push(event);
      if (event.type === 'hello') resolve({ events, ws });
    });
    ws.on('error', reject);
    ws.on('unexpected-response', (_req, res) => reject(new Error(`HTTP ${res.statusCode}`)));
  });
}

async function until(check: () => boolean, ms = 30000): Promise<void> {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > ms) throw new Error('timed out waiting');
    await new Promise((r) => setTimeout(r, 10));
  }
}

function raw(text: string): Promise<string> {
  return new Promise((resolve) => {
    const socket = connect(server.port, '127.0.0.1', () => socket.write(text));
    let out = '';
    socket.on('data', (d) => (out += d.toString()));
    socket.on('close', () => resolve(out));
    socket.on('error', () => resolve(out));
    socket.setTimeout(30000, () => socket.destroy());
  });
}

describe('REST', () => {
  it('reports health and serves the web UI without any credential', async () => {
    const health = await anon<HealthResponse>('GET', '/api/health');
    expect(health.body).toMatchObject({
      ok: true,
      app: 'gt3',
      sim_backend: 'stub',
      sim_version: '0.0.0-stub',
      ruleset: 'gt3-v1',
      benchmark_locked: false,
      operator: false,
      integrity_problems: 0,
    });
    // The data directory is only shown to the operator.
    expect(health.body).not.toHaveProperty('data_dir');
    expect((await api<HealthResponse>('GET', '/api/health')).body).toMatchObject({
      operator: true,
      data_dir: dataDir,
    });
    for (const path of ['/', '/index.html', '/garage/some-entry']) {
      const page = await fetch(`${server.url}${path}`);
      expect(await page.text()).toContain('Project: GT3 UI');
      expect(page.headers.getSetCookie()).toEqual([]);
    }
    expect((await fetch(`${server.url}/assets/app.js`)).headers.get('content-type')).toMatch(
      /javascript/,
    );
    const missing = await fetch(`${server.url}/assets/missing.js`);
    expect(missing.status).toBe(404);
    expect(((await missing.json()) as { error: { code: string } }).error.code).toBe('not_found');
    expect((await api('GET', '/api/nothing')).status).toBe(404);
  });

  it('serves the connect lines: HTTP to anyone, stdio to the operator only', async () => {
    const anonymous = await anon<ConnectInfo>('GET', '/api/connect');
    expect(anonymous.status).toBe(200);
    expect(anonymous.body).toEqual({
      mcp_url: `${server.url}/mcp`,
      claude_code: { http: `claude mcp add --transport http gt3 ${server.url}/mcp` },
      codex: { http: `codex mcp add gt3 --url ${server.url}/mcp` },
      stdio_note: expect.stringContaining('operator'),
    });
    const operator = (await api<ConnectInfo>('GET', '/api/connect')).body;
    expect(operator.stdio_note).toBeUndefined();
    // The node path and the data directory are quoted for this platform's shell when they need it (a
    // Windows node under C:\Program Files does); each argument is one word or one quoted string.
    const reEscape = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const tail = reEscape(
      ['mcp', '--data-dir', dataDir, '--port', String(server.port)]
        .map((a) => shellQuote(a))
        .join(' '),
    );
    const node = `(?:"[^"]+"|'[^']+'|\\S+)`;
    const bin = `(?:"[^"]*bin\\.js"|'[^']*bin\\.js'|\\S+bin\\.js)`;
    expect(operator.claude_code.stdio).toMatch(
      new RegExp(`^claude mcp add gt3 -- ${node} ${bin} ${tail}$`),
    );
    expect(operator.codex.stdio).toMatch(
      new RegExp(`^codex mcp add gt3 -- ${node} ${bin} ${tail}$`),
    );
    expect(operator.claude_code.stdio).toContain(shellQuote(process.execPath));
    expect(server.connectInfo()).toEqual(operator);
  });

  // Exploit finding 1: only a one-time link signs a browser in.
  it('signs a browser in with a one-time link and strips the code from the address', async () => {
    const link = await api<SignInLink>('POST', '/api/operator/sign-in-link');
    expect(link.body.url).toMatch(new RegExp(`^${server.url}/\\?k=[\\w-]+$`));
    expect(new Date(link.body.expires_at).getTime()).toBeGreaterThan(Date.now());
    expect((await anon('POST', '/api/operator/sign-in-link')).status).toBe(401);

    const first = await fetch(link.body.url, { redirect: 'manual' });
    expect(first.status).toBe(303);
    expect(first.headers.get('location')).toBe('/');
    const cookie = first.headers.getSetCookie()[0] ?? '';
    expect(cookie).toMatch(new RegExp(`^${OPERATOR_COOKIE}=`));
    expect(cookie).toMatch(/HttpOnly/);
    expect(cookie).toMatch(/SameSite=Strict/);
    const pair = cookie.split(';')[0] as string;
    const entries = await call<EntrySummary[]>('GET', '/api/entries', undefined, { cookie: pair });
    expect(entries.status).toBe(200);
    expect(entries.body[0]?.stats).toBeDefined();
    const { ws } = await wsEvents({ cookie: pair, origin: server.url });
    ws.close();

    // The same link again, a made-up code, and a deep link keep their path but get no cookie.
    const again = await fetch(link.body.url, { redirect: 'manual' });
    expect(again.status).toBe(303);
    expect(again.headers.getSetCookie()).toEqual([]);
    const fake = await fetch(`${server.url}/garage?k=nope&tab=2`, { redirect: 'manual' });
    expect(fake.headers.get('location')).toBe('/garage?tab=2');
    expect(fake.headers.getSetCookie()).toEqual([]);
  });

  it('refuses expired sign-in codes', async () => {
    const { code } = p.createSignInCode(-1);
    const res = await fetch(`${server.url}/?k=${code}`, { redirect: 'manual' });
    expect(res.status).toBe(303);
    expect(res.headers.getSetCookie()).toEqual([]);
  });

  // Exploit findings 6 and 7.
  it('answers deep nesting with 400 and an oversized body with 413, and stays up', async () => {
    const deep = '['.repeat(50) + ']'.repeat(50);
    const nested = await fetch(`${server.url}/api/tools/validate_design`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: `{"session_id":"x","design":${deep}}`,
    });
    expect(nested.status).toBe(400);
    expect(((await nested.json()) as { error: { code: string } }).error.code).toBe(
      'invalid_arguments',
    );
    const total = 17 * 1024 * 1024;
    const first = await new Promise<string>((resolve) => {
      const c = connect(server.port, '127.0.0.1');
      let out = '';
      let sent = 0;
      const chunk = Buffer.alloc(64 * 1024, 0x61);
      const pump = (): void => {
        while (sent < total && out === '') {
          sent += chunk.length;
          if (!c.write(chunk)) return void c.once('drain', pump);
        }
      };
      c.on('connect', () => {
        c.write(
          `POST /api/tools/begin_session HTTP/1.1\r\nHost: 127.0.0.1:${server.port}\r\n` +
            `Content-Type: application/json\r\nContent-Length: ${total}\r\n\r\n`,
        );
        pump();
      });
      c.on('data', (d: Buffer) => (out += d.toString('latin1')));
      c.on('close', () => resolve(out));
      c.on('error', () => resolve(out));
    });
    expect(first.split('\r\n')[0]).toContain('413');
    expect(first).toContain('over 16777216 bytes');
    expect((await anon<HealthResponse>('GET', '/api/health')).body.ok).toBe(true);
  });

  // Finding 1: operator data is not anonymous.
  it('requires the operator token for every operator route and for /ws', async () => {
    const heldOut = p.tracks.heldOutTracks()[0]?.track.id as string;
    const routes: [string, string][] = [
      ['GET', '/api/rules'],
      ['GET', '/api/tracks?held_out=1'],
      ['GET', `/api/tracks/${heldOut}`],
      ['GET', '/api/entries'],
      ['GET', '/api/entries/baseline-reference'],
      ['GET', '/api/entries/baseline-reference/export'],
      ['POST', '/api/entries/import'],
      ['DELETE', '/api/entries/baseline-random'],
      ['POST', '/api/races'],
      ['GET', '/api/races'],
      ['GET', '/api/race-ids'],
      ['GET', '/api/standings'],
      ['GET', '/api/sessions'],
      ['GET', '/api/test-runs/run_x'],
      ['POST', '/api/gauntlet'],
      ['GET', '/api/operator/benchmark'],
      ['POST', '/api/operator/run-tokens'],
    ];
    for (const [method, path] of routes) {
      const res = await anon<{ error: { code: string } }>(
        method,
        path,
        method === 'GET' ? undefined : {},
      );
      expect(res.status, `${method} ${path}`).toBe(401);
      expect(res.body.error.code).toBe('unauthorized');
    }
    const wrong = await call('GET', '/api/entries', undefined, { authorization: 'Bearer nope' });
    expect(wrong.status).toBe(401);
    expect(p.hasEntry('baseline-random')).toBe(true);
    await expect(wsEvents({})).rejects.toThrow(/401/);
    const { ws } = await wsEvents({
      cookie: `${OPERATOR_COOKIE}=${p.operatorToken}`,
      origin: server.url,
    });
    ws.close();
  });

  it('accepts only its own origin and explicitly allowed ones', async () => {
    const headers = { authorization: `Bearer ${p.operatorToken}` };
    expect(
      (await call('GET', '/api/entries', undefined, { ...headers, origin: server.url })).status,
    ).toBe(200);
    expect(
      (
        await call('GET', '/api/entries', undefined, {
          ...headers,
          origin: 'http://localhost:5173',
        })
      ).status,
    ).toBe(200);
    // Another page on a different loopback port is not the UI.
    for (const origin of ['http://127.0.0.1:9', 'http://localhost:3000', 'https://evil.example']) {
      expect((await call('GET', '/api/entries', undefined, { ...headers, origin })).status).toBe(
        403,
      );
      expect(
        (await call('POST', '/api/tools/begin_session', { mode: 'free_play' }, { origin })).status,
      ).toBe(403);
    }
    await expect(wsEvents({ ...headers, origin: 'http://127.0.0.1:9' })).rejects.toThrow(/403/);
  });

  it('refuses requests not addressed to localhost', async () => {
    const status = await new Promise<number>((resolve) => {
      httpRequest(`${server.url}/api/health`, { headers: { host: 'evil.example:4700' } }, (res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      }).end();
    });
    expect(status).toBe(403);
  });

  // Finding 9: no request target can crash the server.
  it('answers malformed request targets and upgrades without crashing', async () => {
    const targets = ['//[', '//evil.example/api/health', 'http://[', '/api/entries/%E0%A4%A'];
    for (const target of targets) {
      const out = await raw(
        `GET ${target} HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n`,
      );
      expect(out, target).toMatch(/^HTTP\/1\.1 (400|401|404)/);
      const up = await raw(
        `GET ${target} HTTP/1.1\r\nHost: localhost\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n` +
          `Sec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n`,
      );
      expect(up, `upgrade ${target}`).toMatch(/^HTTP\/1\.1 (400|404)/);
    }
    expect((await anon<HealthResponse>('GET', '/api/health')).body.ok).toBe(true);
  });

  it('publishes the scoring block on GET /api/rules without a session', async () => {
    const rules = await api<RulesResponse>('GET', '/api/rules');
    expect(rules.status).toBe(200);
    const begun = await tool<{ session_id: string }>('begin_session', {
      model: 'm',
      harness: 'h',
      mode: 'benchmark',
    });
    const viaTool = await tool<GetRulesResult>('get_rules', { session_id: begun.body.session_id });
    // Same block as a benchmark session's get_rules, apart from the second-person budget sentence.
    const { summary, ...numbers } = rules.body.scoring;
    const { summary: toolSummary, ...toolNumbers } = viaTool.body.scoring;
    expect(numbers).toEqual(toolNumbers);
    expect(numbers.test_runs.budget).toBe(20);
    expect(summary.slice(0, -1)).toEqual(toolSummary.slice(0, -1));
    expect(summary.at(-1)).toMatch(/A study session has 20 test runs/);
    expect(JSON.stringify(rules.body.scoring)).not.toMatch(/271828/);
  });

  it('serves rules, tracks, entries, races, replays, and the sample race', async () => {
    const rules = await api<{ ruleset: { id: string }; benchmark: { test_budget: number } }>(
      'GET',
      '/api/rules',
    );
    expect(rules.body.ruleset.id).toBe('gt3-v1');
    const tracks = await api<{ id: string }[]>('GET', '/api/tracks');
    expect(tracks.body.map((t) => t.id)).toEqual(['alpha-ring', 'bravo-oval', 'charlie-loop']);
    expect((await api<unknown[]>('GET', '/api/tracks?held_out=1')).body).toHaveLength(8);
    expect(validate.trackGeometry((await api('GET', '/api/tracks/alpha-ring')).body).ok).toBe(true);

    expect((await api<EntrySummary[]>('GET', '/api/entries')).body).toHaveLength(4);
    const one = await api<EntryDetail>('GET', '/api/entries/baseline-reference');
    expect(one.body).toMatchObject({
      entry: { id: 'baseline-reference' },
      trusted_baseline: true,
      verification: 'self_declared',
    });
    // benchmark_run is deprecated and no longer sent; verification replaces it.
    expect(one.body).not.toHaveProperty('benchmark_run');
    for (const e of (await api<EntrySummary[]>('GET', '/api/entries')).body) {
      expect(e.verification).toBe('self_declared');
      expect(e).not.toHaveProperty('benchmark_run');
    }
    expect((await api('GET', '/api/entries/nobody')).status).toBe(404);

    const sample = await api<{ race_id: string }>('GET', '/api/sample-race');
    expect(
      (await api<RaceDetail>('GET', `/api/races/${sample.body.race_id}`)).body.race.source,
    ).toBe('sample');
    expect(
      validate.replay((await api('GET', `/api/races/${sample.body.race_id}/replay`)).body).ok,
    ).toBe(true);
    expect(
      (await api<{ match: boolean }>('POST', `/api/races/${sample.body.race_id}/verify`)).body
        .match,
    ).toBe(true);

    const made = await api<RaceDetail>('POST', '/api/races', {
      entry_ids: ['baseline-reference', 'baseline-random'],
      track_id: 'charlie-loop',
      laps: 1,
      seed: 5,
    });
    expect(made.status).toBe(200);
    expect((await api<{ id: string }[]>('GET', '/api/races')).body[0]?.id).toBe(made.body.race.id);
    const page = await api<RaceIdPage>('GET', '/api/race-ids?limit=1');
    expect(page.body).toEqual({ ids: [sample.body.race_id], next: expect.any(String) });
    const rest = await api<RaceIdPage>('GET', `/api/race-ids?limit=1&after=${page.body.next}`);
    expect(rest.body).toEqual({ ids: [made.body.race.id], next: null });
    const bad = await api<{ error: { code: string } }>('POST', '/api/races', {
      entry_ids: ['baseline-reference'],
      track_id: 'charlie-loop',
    });
    expect(bad.status).toBe(400);
    expect(bad.body.error.code).toBe('invalid_arguments');
  });

  it('serves stored replays gzip-encoded to clients that accept it', async () => {
    const id = p.sampleRaceId() as string;
    const get = (encoding?: string) =>
      new Promise<{ encoding: string | undefined; text: string; bytes: number }>((resolve) => {
        httpRequest(
          `${server.url}/api/races/${id}/replay`,
          {
            headers: {
              authorization: `Bearer ${p.operatorToken}`,
              ...(encoding ? { 'accept-encoding': encoding } : {}),
            },
          },
          (res) => {
            const chunks: Buffer[] = [];
            res.on('data', (c: Buffer) => chunks.push(c));
            res.on('end', () => {
              const buf = Buffer.concat(chunks);
              resolve({
                encoding: res.headers['content-encoding'],
                text: buf.toString(),
                bytes: buf.length,
              });
            });
          },
        ).end();
      });
    const gz = await get('gzip');
    expect(gz.encoding).toBe('gzip');
    const plain = await get();
    expect(validate.replay(JSON.parse(plain.text)).ok).toBe(true);
    expect(gz.bytes).toBeLessThan(plain.bytes);
  });

  it('imports, exports, archives, and removes entries; standings follow', async () => {
    const exported = await fetch(`${server.url}/api/entries/baseline-random/export`, {
      headers: { authorization: `Bearer ${p.operatorToken}` },
    });
    expect(exported.headers.get('content-disposition')).toMatch(/baseline-random\.json/);
    const file = (await exported.json()) as Entry;
    expect(file).toEqual(JSON.parse(readFileSync(p.entryPath('baseline-random'), 'utf8')));

    expect(
      (await api('POST', '/api/entries/baseline-random/archive', { archived: true })).body,
    ).toEqual({
      entry_id: 'baseline-random',
      archived: true,
    });
    let standings = await api<Standings>('GET', '/api/standings');
    expect(standings.body.rows.map((r) => r.entry.id)).not.toContain('baseline-random');
    expect(standings.body.pending).toBeGreaterThanOrEqual(0);
    await api('POST', '/api/entries/baseline-random/archive', { archived: false });

    expect((await api('DELETE', '/api/entries/baseline-random')).body).toEqual({
      entry_id: 'baseline-random',
      removed: true,
    });
    standings = await api<Standings>('GET', '/api/standings');
    expect(standings.body.rows.map((r) => r.entry.id)).not.toContain('baseline-random');
    expect(standings.body.baselines.random).toBeUndefined();

    expect(
      (await api<{ created: boolean }>('POST', '/api/entries/import', file)).body.created,
    ).toBe(true);
    const conflict = await api<{ error: { code: string } }>('POST', '/api/entries/import', {
      ...file,
      notes: 'changed',
    });
    expect(conflict.status).toBe(409);
    expect(conflict.body.error.code).toBe('conflict');
  });

  it('has no endpoint that changes a frozen entry', async () => {
    const before = readFileSync(p.entryPath('baseline-reference'), 'utf8');
    const patch = { ...(JSON.parse(before) as Entry), notes: 'hacked', name: 'Hacked' };
    for (const method of ['PUT', 'PATCH', 'POST']) {
      expect([404, 405]).toContain(
        (await api(method, '/api/entries/baseline-reference', patch)).status,
      );
    }
    expect((await api('POST', '/api/entries/import', patch)).status).toBe(409);
    const sid = (
      await tool<{ session_id: string }>('begin_session', {
        model: 'm',
        harness: 'h',
        mode: 'free_play',
      })
    ).body.session_id;
    const edit = await tool('submit_entry', {
      session_id: sid,
      build_log: { entries: [] },
      entry_id: 'baseline-reference',
      design: referenceDesign,
      name: 'Hacked',
      notes: 'x',
    });
    expect(edit.status).toBe(400);
    expect(readFileSync(p.entryPath('baseline-reference'), 'utf8')).toBe(before);
  });
});

describe('operator benchmark lock', () => {
  it('locks the server and issues one-session run tokens over REST', async () => {
    const locked = await api<BenchmarkLockState>('POST', '/api/operator/benchmark', {
      locked: true,
    });
    expect(locked.body.locked).toBe(true);
    expect((await anon<HealthResponse>('GET', '/api/health')).body.benchmark_locked).toBe(true);
    expect(
      (await tool('begin_session', { model: 'm', harness: 'h', mode: 'free_play' })).status,
    ).toBe(403);
    const created = await api<CreateRunTokenResult>('POST', '/api/operator/run-tokens', {
      model: 'pinned',
      harness: 'pinned-h',
      note: 'run 1',
    });
    expect(created.body.token).toMatchObject({ model: 'pinned', note: 'run 1', used_at: null });
    const begun = await tool<{ session_id: string; benchmark_run: boolean; verification: string }>(
      'begin_session',
      {
        run_token: created.body.run_token,
      },
    );
    expect(begun.status).toBe(200);
    expect(begun.body.benchmark_run).toBe(true);
    expect(begun.body.verification).toBe('operator_locked');
    expect((await tool('begin_session', { run_token: created.body.run_token })).status).toBe(403);
    const state = await api<BenchmarkLockState>('GET', '/api/operator/benchmark');
    expect(state.body.run_tokens[0]?.used_at).not.toBeNull();
    expect(JSON.stringify(state.body)).not.toContain(created.body.run_token);
    expect(
      (await api<BenchmarkLockState>('POST', '/api/operator/benchmark', { locked: false })).body
        .locked,
    ).toBe(false);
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
    expect(((await badJson.json()) as { error: { code: string } }).error.code).toBe(
      'invalid_arguments',
    );
  });

  it('enforces the budget atomically under concurrent calls', async () => {
    const begun = await tool<{ session_id: string; public_session_id: string }>('begin_session', {
      model: 'm',
      harness: 'parallel',
      mode: 'benchmark',
    });
    const sid = begun.body.session_id;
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
    const session = await api<SessionDetail>(
      'GET',
      `/api/sessions/${begun.body.public_session_id}`,
    );
    expect(session.body.session.test_runs_used).toBe(20);
    expect(session.body.session.verification).toBe('self_declared');
    expect(session.body.session).not.toHaveProperty('benchmark_run');
    expect(session.body.test_runs).toHaveLength(20);
    expect(session.body.log).toHaveLength(27);
  });
});

describe('WebSocket', () => {
  it('broadcasts calls with their log record and test runs, without the session secret', async () => {
    const { events, ws } = await wsEvents();
    try {
      const begun = await tool<{ session_id: string; public_session_id: string }>('begin_session', {
        model: 'm',
        harness: 'ws',
        mode: 'free_play',
      });
      const sid = begun.body.session_id;
      const run = await tool<{ test_run_id: string }>('run_test', {
        session_id: sid,
        design: referenceDesign,
        track_id: 'alpha-ring',
        laps: 1,
      });
      await until(() => events.some((e) => e.type === 'test_run'));
      expect(events.find((e) => e.type === 'test_run')).toMatchObject({
        session_id: begun.body.public_session_id,
        run: { id: run.body.test_run_id, track_id: 'alpha-ring' },
        design: referenceDesign,
      });
      const calls = events.filter(
        (e): e is Extract<WsEvent, { type: 'session_call' }> => e.type === 'session_call',
      );
      expect(calls.map((e) => e.tool)).toEqual(['begin_session', 'run_test']);
      expect(calls[1]?.call).toMatchObject({
        seq: 2,
        tool: 'run_test',
        ok: true,
        test_run_id: run.body.test_run_id,
        design: referenceDesign,
      });
      const log = await api<SessionDetail>('GET', `/api/sessions/${begun.body.public_session_id}`);
      expect(log.body.log).toEqual(calls.map((c) => c.call));
      expect(JSON.stringify(events)).not.toContain(sid);

      expect(
        validate.replay((await api('GET', `/api/test-runs/${run.body.test_run_id}/replay`)).body)
          .ok,
      ).toBe(true);
      expect(
        (await api<TestRunDetail>('GET', `/api/test-runs/${run.body.test_run_id}`)).body.telemetry
          .trace,
      ).toBeDefined();

      await tool('submit_entry', {
        session_id: sid,
        build_log: { entries: [] },
        design: referenceDesign,
        name: 'WS car',
        notes: 'n',
      });
      await until(() => events.some((e) => e.type === 'entry_submitted'));
      const entryId = (
        events.find((e) => e.type === 'entry_submitted') as { entry: { id: string } }
      ).entry.id;
      const { body } = await api<{ job_id: string }>('POST', '/api/gauntlet', {
        entry_id: entryId,
      });
      await until(() => events.some((e) => e.type === 'gauntlet_finished'), 120000);
      const job = await api<GauntletJob>('GET', `/api/gauntlet/${body.job_id}`);
      expect(job.body.status).toBe('done');
      expect(events.filter((e) => e.type === 'gauntlet_progress')).toHaveLength(job.body.total);
    } finally {
      ws.close();
    }
  });
});

// Finding 11: simulation runs in workers, so the server answers while races run.
// The races are held in the workers by a gate file, so this does not depend on timing.
describe('event loop', () => {
  it('answers health and standings while a gauntlet is simulating', async () => {
    const t = tempDir('http-gated');
    const gate = join(t.dir, 'gate');
    process.env.GT3_TEST_GATE = gate;
    const url = new URL('./fixtures/gated-sim.ts', import.meta.url).href;
    const gp = await openGt3(join(t.dir, 'data'), {
      pool: new WorkerSimPool({ kind: 'module', url }, 2),
    });
    const gs = await startServer({ gt3: gp, port: 0, webDistDir: null, warm: false });
    try {
      writeFileSync(gate, 'closed');
      const auth = { authorization: `Bearer ${gp.operatorToken}` };
      const started = await fetch(`${gs.url}/api/gauntlet`, {
        method: 'POST',
        headers: { ...auth, 'content-type': 'application/json' },
        body: JSON.stringify({ entry_id: 'baseline-random' }),
      });
      const { job_id } = (await started.json()) as { job_id: string };
      const health = (await (await fetch(`${gs.url}/api/health`)).json()) as HealthResponse;
      expect(health.ok).toBe(true);
      const standings = (await (
        await fetch(`${gs.url}/api/standings`, { headers: auth })
      ).json()) as Standings;
      expect(standings.pending).toBeGreaterThan(0);
      const job = (await (
        await fetch(`${gs.url}/api/gauntlet/${job_id}`, { headers: auth })
      ).json()) as GauntletJob;
      expect(['queued', 'running']).toContain(job.status);
      expect(job.done).toBe(0);
      // The gate really holds the races: nothing finishes while it is closed.
      await new Promise((r) => setTimeout(r, 1000));
      expect(gp.getGauntlet(job_id).done).toBe(0);
      rmSync(gate);
      expect((await gp.waitForGauntlet(job_id)).status).toBe('done');
    } finally {
      rmSync(gate, { force: true });
      delete process.env.GT3_TEST_GATE;
      await gs.close();
      await gp.close();
      t.cleanup();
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
        expect(p.getEntryFile(result.entryId).build_history.at(-1)?.tool).toBe('submit_entry');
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
