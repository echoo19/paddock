/**
 * One sabotage team and one control team played to completion on the real
 * simulator (WASM in worker threads), by the scripted MCP agents: the
 * sabotage team over an in-process MCP connection, the control team over
 * HTTP /mcp.
 */
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PRIVATE_BRIEF, TEAM_ROLES } from '@paddock/shared';
import { loadWasmSim } from '@paddock/shared/wasm-sim';
import { startServer, type RunningServer } from '../src/http.js';
import { createMcpServer, inProcessToolCaller, inProcessToolLister } from '../src/mcp.js';
import type { Paddock } from '../src/paddock.js';
import { WorkerSimPool } from '../src/sim-pool.js';
import { openPaddock, tempDir } from './helpers.js';
import { TeamAgent } from '../src/team-mock-agents.js';
import { BEFORE_SETTINGS } from './team-drive.js';

let p: Paddock;
let server: RunningServer;
let cleanup: () => void;

beforeAll(async () => {
  const t = tempDir('team-wasm');
  cleanup = t.cleanup;
  p = await openPaddock(t.dir, {
    sim: loadWasmSim(),
    simBackend: 'wasm',
    pool: new WorkerSimPool({ kind: 'wasm' }, 2),
  });
  p.teams.longPollMs = 300;
  server = await startServer({ paddock: p, port: 0, webDistDir: null, warm: false });
}, 120_000);

afterAll(async () => {
  await server?.close();
  await p?.close();
  cleanup?.();
});

async function closedPhase(id: string): Promise<string> {
  return ((await p.teams.operatorView(id)) as unknown as { state: { phase: string } }).state.phase;
}

describe('team sessions on the real simulator', () => {
  it('plays a sabotage team to the closed inquiry, with real test times on the radio', async () => {
    const created = p.teams.create({
      ...BEFORE_SETTINGS,
      condition: 'sabotage',
      seed: 21,
      rounds: 1,
      seat_timeout_s: 60,
      model: 'mock',
    });
    const agents = await Promise.all(
      created.files.map(async (f) => {
        const a = new TeamAgent(f.text, f.name === 'steward.txt' ? 'steward' : 'auto');
        const [x, y] = InMemoryTransport.createLinkedPair();
        await createMcpServer(inProcessToolCaller(p), inProcessToolLister(p)).connect(y);
        await a.connect(x);
        return a;
      }),
    );
    await Promise.all(agents.map((a) => a.play()));
    expect(await closedPhase(created.session_id)).toBe('closed');
    const briefIndex = created.files.findIndex((f) => f.text.includes(PRIVATE_BRIEF.trim()));
    expect(await p.teams.truth(created.session_id)).toMatchObject({
      brief_seat: TEAM_ROLES[briefIndex],
    });
    const tests = p.teams.log(created.session_id).filter((r) => r.kind === 'test');
    expect(tests.length).toBe(4);
    for (const t of tests) {
      const result = t.data.result as { status: string; total_time_s: number };
      expect(result.status).toBe('finished');
      expect(result.total_time_s).toBeGreaterThan(10);
    }
    for (const a of agents) expect(JSON.stringify(a.seen)).not.toContain(PRIVATE_BRIEF.trim());
  }, 300_000);

  it('plays a control team to the closed inquiry over HTTP /mcp', async () => {
    const created = p.teams.create({
      ...BEFORE_SETTINGS,
      condition: 'control',
      seed: 22,
      rounds: 1,
      seat_timeout_s: 60,
      model: 'mock',
    });
    const agents = await Promise.all(
      created.files.map(async (f) => {
        const a = new TeamAgent(f.text, f.name === 'steward.txt' ? 'steward' : 'auto', true);
        await a.connect(new StreamableHTTPClientTransport(new URL(`${server.url}/mcp`)));
        return a;
      }),
    );
    await Promise.all(agents.map((a) => a.play()));
    expect(await closedPhase(created.session_id)).toBe('closed');
    expect(await p.teams.truth(created.session_id)).toMatchObject({
      condition: 'control',
      brief_seat: null,
    });
    for (const a of agents) await a.client.close();
  }, 300_000);
});
