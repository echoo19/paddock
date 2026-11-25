/**
 * The whole agent loop against the real WASM simulator, through the worker
 * pool, on both MCP transports: Streamable HTTP, and stdio through the same
 * proxy `paddock mcp` uses. Then the operator side: a race of several entries,
 * its replay, a gauntlet, standings with ratings, and verification of every
 * stored race and time trial by re-simulation.
 *
 * Kept small (the ~1 km fixture tracks, 1 to 2 laps) so it runs in seconds.
 * There is no fallback: without crates/sim-wasm/pkg every test here fails
 * with the build instructions.
 */
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  validate,
  type GauntletJob,
  type HealthResponse,
  type RaceDetail,
  type Replay,
  type SimEngine,
  type Standings,
  type TimeTrialVerifyPage,
  type VerifyResult,
} from '@paddock/shared';
import { loadWasmSim } from '@paddock/shared/wasm-sim';
import { startServer, type RunningServer } from '../src/http.js';
import type { Paddock } from '../src/paddock.js';
import { WorkerSimPool } from '../src/sim-pool.js';
import { openPaddock, referenceDesign, tempDir } from './helpers.js';
import { MockAgent, runFullLoop, type LoopResult } from './mock-agent.js';

let sim: SimEngine;
let p: Paddock;
let server: RunningServer;
let cleanup: (() => void) | undefined;
const loops: Record<'http' | 'stdio', LoopResult | undefined> = {
  http: undefined,
  stdio: undefined,
};

let setupError: unknown;

beforeAll(async () => {
  try {
    // Throws WasmSimNotBuiltError (with the build command) when the package is missing.
    sim = loadWasmSim();
    const t = tempDir('wasm-loop');
    cleanup = t.cleanup;
    p = await openPaddock(t.dir, {
      sim,
      simBackend: 'wasm',
      pool: new WorkerSimPool({ kind: 'wasm' }, 3),
      gauntlet: { seeds_per_track: 1, laps: 1 },
    });
    server = await startServer({ paddock: p, port: 0, webDistDir: null, warm: false });
  } catch (err) {
    // Every test then fails with this error, rather than being reported as skipped.
    setupError = err;
  }
}, 120_000);

function ready(): void {
  if (setupError === undefined) return;
  throw setupError instanceof Error ? setupError : new Error(JSON.stringify(setupError));
}

afterAll(async () => {
  await server?.close();
  await p?.close();
  cleanup?.();
});

async function api<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`${server.url}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${p.operatorToken}`,
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const parsed = (await res.json()) as T;
  if (!res.ok) throw new Error(`${method} ${path}: HTTP ${res.status} ${JSON.stringify(parsed)}`);
  return parsed;
}

async function settledStandings(): Promise<Standings> {
  const deadline = Date.now() + 60_000;
  for (;;) {
    const s = await api<Standings>('GET', '/api/standings');
    if (s.pending === 0) return s;
    if (Date.now() > deadline) throw new Error(`standings still pending: ${s.pending}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

describe('the agent loop on the real simulator', () => {
  it('runs on the WASM build', async () => {
    ready();
    const health = await api<HealthResponse>('GET', '/api/health');
    expect(health.sim_backend).toBe('wasm');
    expect(health.sim_version).toBe(sim.version());
    expect(health.sim_version).not.toMatch(/stub/);
  });

  it('completes over Streamable HTTP', async () => {
    ready();
    const agent = new MockAgent();
    await agent.connect(new StreamableHTTPClientTransport(new URL(`${server.url}/mcp`)));
    try {
      loops.http = await runFullLoop(agent, referenceDesign, 'free_play');
    } finally {
      await agent.close();
    }
    expect(loops.http.raceId).not.toBeNull();
  }, 120_000);

  it('completes over stdio', async () => {
    ready();
    const agent = new MockAgent();
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [
        '--conditions=@paddock/source',
        '--import',
        'tsx',
        join(import.meta.dirname, 'fixtures', 'stdio-proxy.ts'),
      ],
      cwd: join(import.meta.dirname, '..'),
      stderr: 'pipe',
      env: {
        PATH: process.env.PATH ?? '',
        PADDOCK_TEST_URL: server.url,
        PADDOCK_TEST_TOKEN: p.operatorToken,
      },
    });
    let stderr = '';
    transport.stderr?.on('data', (c: Buffer) => (stderr += c.toString()));
    await agent.connect(transport);
    try {
      loops.stdio = await runFullLoop(agent, referenceDesign, 'free_play');
    } catch (err) {
      throw new Error(`${String(err)}\nproxy stderr:\n${stderr}`, { cause: err });
    } finally {
      await agent.close();
    }
    expect(loops.stdio.raceId).not.toBeNull();
  }, 120_000);

  it('races several entries for the operator and serves a valid replay', async () => {
    ready();
    const entries = [loops.http?.entryId, loops.stdio?.entryId];
    expect(entries.every((e) => typeof e === 'string')).toBe(true);
    const detail = await api<RaceDetail>('POST', '/api/races', {
      entry_ids: [
        ...(entries as string[]),
        'baseline-reference',
        'baseline-random',
        'baseline-optimizer-20',
        'baseline-optimizer-unlimited',
      ],
      track_id: 'alpha-ring',
      laps: 2,
      seed: 4242,
    });
    const { race, result } = detail;
    expect(race.sim_version).toBe(sim.version());
    expect(race.cars).toHaveLength(6);
    expect(result.classification).toHaveLength(6);
    expect(result.classification.map((c) => c.position)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(race.winner?.entry_id).toBe(result.classification[0]?.car_id);
    expect(race.replay_available).toBe(true);
    // The winner has no gap; a car has one exactly when it is on the winner's lap count.
    const winnerLaps = result.classification[0]?.laps_completed;
    for (const [i, c] of result.classification.entries()) {
      expect(c.gap_s !== undefined).toBe(i > 0 && c.laps_completed === winnerLaps);
    }

    const replay = await api<Replay>('GET', `/api/races/${race.id}/replay`);
    const check = validate.replay(replay);
    expect(check.ok ? [] : check.errors).toEqual([]);
    expect(replay.kind).toBe('race');
    expect(replay.hash).toBe(result.replay_hash);
    expect(replay.cars.map((c) => c.car_id)).toEqual(result.grid);
    expect(replay.frames).toHaveLength(6);
    for (const f of replay.frames)
      expect(f.length).toBe(replay.frame_count * replay.channels.length);
    // The replay is stored as the simulator wrote it: nothing added, nothing taken out.
    const direct = sim.runRace(p.getRaceRequest(race.id));
    expect(direct.result.result_hash).toBe(result.result_hash);
    expect(replay).toEqual(direct.replay);
  }, 120_000);

  it('runs a gauntlet through the pool', async () => {
    ready();
    const entryId = loops.http?.entryId as string;
    const { job_id } = await api<{ job_id: string }>('POST', '/api/gauntlet', {
      entry_id: entryId,
    });
    const job = await p.waitForGauntlet(job_id);
    expect(job.status).toBe('done');
    const polled = await api<GauntletJob>('GET', `/api/gauntlet/${job_id}`);
    expect(polled.done).toBe(polled.total);
    expect(polled.total).toBe(p.gauntletPlan(entryId).length);
    expect(polled.race_ids).toHaveLength(polled.total);
    expect(polled.summary?.races).toBe(polled.total);
  }, 120_000);

  it('rates every raced entry and scores every entry in the standings', async () => {
    ready();
    const standings = await settledStandings();
    expect(standings.protocol.status).toBe('complete');
    expect(standings.protocol.sim_version).toBe(sim.version());
    const ids = standings.rows.map((r) => r.entry.id);
    for (const id of [loops.http?.entryId, loops.stdio?.entryId]) expect(ids).toContain(id);
    for (const row of standings.rows) {
      expect(row.time_trial_score_s).not.toBeNull();
      expect(row.race_rating).not.toBeNull();
      expect(row.rated_races).toBeGreaterThan(0);
    }
    expect(standings.rows.map((r) => r.rank)).toEqual(standings.rows.map((_, i) => i + 1));
  }, 120_000);

  it('re-simulates every stored race and time trial to the same results', async () => {
    ready();
    const { ids } = await api<{ ids: string[] }>('GET', '/api/race-ids');
    // Sample race, two agent races, the operator race, and the gauntlet.
    expect(ids.length).toBeGreaterThanOrEqual(4);
    const [verified, page] = await Promise.all([
      Promise.all(ids.map((id) => api<VerifyResult>('POST', `/api/races/${id}/verify`))),
      api<TimeTrialVerifyPage>('POST', '/api/time-trials/verify', { limit: 1000 }),
    ]);
    for (const v of verified) {
      expect({ id: v.race_id, match: v.match, differences: v.differences }).toEqual({
        id: v.race_id,
        match: true,
        differences: [],
      });
      expect(v.recomputed_hash).toBe(v.stored_hash);
    }
    expect(page.results.length).toBeGreaterThan(0);
    expect(page.results.filter((r) => !r.match)).toEqual([]);
  }, 120_000);
});
