import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { schemaNames, type Entry, type Standings } from '@paddock/shared';
import { createStubSim } from '@paddock/shared/stub-sim';
import { Paddock, startServer } from '@paddock/server';
import { runCli, USAGE, type CliIo } from '../src/index.js';
import {
  baselinesDir,
  referenceDesign,
  rulesetPath,
  tempDir,
  tracksDir,
} from '../../server/test/helpers.js';
import { MockAgent, runFullLoop } from '../../server/test/mock-agent.js';

const cliDir = join(import.meta.dirname, '..');
const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()?.();
});

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address() as { port: number };
      s.close(() => resolve(port));
    });
  });
}

interface Run {
  code: number;
  stdout: string;
  stderr: string;
}

async function cli(argv: string[], extra: Partial<CliIo> = {}): Promise<Run> {
  let stdout = '';
  let stderr = '';
  const code = await runCli(argv, {
    stdout: (t) => (stdout += t),
    stderr: (t) => (stderr += t),
    ...extra,
  });
  return { code, stdout, stderr };
}

async function setup(label: string): Promise<{ dir: string; common: string[]; port: number }> {
  const t = tempDir(`cli-${label}`);
  cleanups.push(t.cleanup);
  const port = await freePort();
  return {
    dir: t.dir,
    port,
    common: [
      '--data-dir',
      t.dir,
      '--tracks-dir',
      tracksDir,
      '--baselines-dir',
      baselinesDir,
      '--sim',
      'stub',
      '--port',
      String(port),
    ],
  };
}

function openServerPaddock(dir: string): Paddock {
  return Paddock.open({
    dataDir: dir,
    tracksDir,
    rulesetPath,
    baselinesDir,
    sim: createStubSim(),
    simBackend: 'stub',
    log: () => {},
    gauntlet: { seeds_per_track: 1 },
  });
}

describe('basics', () => {
  it('prints usage, version, and schemas', async () => {
    expect(await cli(['help'])).toEqual({ code: 0, stdout: `${USAGE}\n`, stderr: '' });
    expect((await cli(['--help'])).stdout).toContain('Usage: paddock');
    expect((await cli(['version'])).stdout).toMatch(/^\d+\.\d+\.\d+\n$/);
    const out = await cli(['schemas']);
    expect(out.stdout.trim().split('\n')).toEqual([...schemaNames]);
  });

  it('fails on unknown commands, options, and stray arguments', async () => {
    expect(await cli(['launch'])).toMatchObject({
      code: 1,
      stderr: expect.stringContaining('unknown command "launch"'),
    });
    expect((await cli(['version', 'extra'])).code).toBe(1);
    expect((await cli(['standings', '--frobnicate'])).code).toBe(1);
    expect((await cli(['race', 'a', 'b'])).stderr).toContain('--track');
  });

  it('keeps a clear seam for bench', async () => {
    const out = await cli(['bench']);
    expect(out.code).toBe(2);
    expect(out.stderr).toMatch(/not built yet/);
  });
});

describe('garage commands in process', () => {
  it('lists, races, runs the gauntlet, ranks, verifies, exports, removes, and re-imports', async () => {
    const { dir, common } = await setup('local');
    const list = await cli(['entry', 'list', ...common]);
    expect(list.code).toBe(0);
    expect(list.stdout).toContain('baseline-reference');

    const listed = JSON.parse((await cli(['entry', 'list', '--json', ...common])).stdout) as {
      id: string;
    }[];
    expect(listed).toHaveLength(4);

    const race = await cli([
      'race',
      'baseline-reference',
      'baseline-random',
      '--track',
      'alpha-ring',
      '--laps',
      '1',
      '--seed',
      '3',
      ...common,
    ]);
    expect(race.code).toBe(0);
    expect(race.stdout).toMatch(/Race race_\w+ on Alpha Ring, 1 laps, seed 3/);

    const gauntlet = await cli(['gauntlet', 'baseline-random', ...common]);
    expect(gauntlet.code).toBe(0);
    expect(gauntlet.stdout).toMatch(/Gauntlet for baseline-random: 15 races/);
    expect(gauntlet.stderr).toContain('15/15');

    const standings = JSON.parse(
      (await cli(['standings', '--json', ...common])).stdout,
    ) as Standings;
    const before = Object.fromEntries(standings.rows.map((r) => [r.entry.id, r.race_rating]));
    expect(before['baseline-random']).not.toBeNull();
    expect((await cli(['standings', ...common])).stdout).toContain('TIME TRIAL');

    const verify = await cli(['verify', '--all', ...common]);
    expect(verify.code).toBe(0);
    expect(verify.stdout).toMatch(/17 of 17 races reproduce/);

    const file = join(dir, 'export.json');
    expect((await cli(['entry', 'export', 'baseline-random', file, ...common])).code).toBe(0);
    const exported = JSON.parse(readFileSync(file, 'utf8')) as Entry;
    expect(exported.id).toBe('baseline-random');
    expect((await cli(['entry', 'export', 'baseline-random', ...common])).stdout).toBe(
      readFileSync(file, 'utf8'),
    );

    expect((await cli(['entry', 'remove', 'baseline-random', ...common])).code).toBe(0);
    const after = JSON.parse((await cli(['standings', '--json', ...common])).stdout) as Standings;
    expect(after.rows.map((r) => r.entry.id)).not.toContain('baseline-random');

    expect((await cli(['entry', 'import', file, ...common])).stdout).toMatch(/Imported/);
    expect((await cli(['entry', 'import', file, ...common])).stdout).toMatch(/already/);
    writeFileSync(file, JSON.stringify({ ...exported, notes: 'changed' }));
    const conflict = await cli(['entry', 'import', file, ...common]);
    expect(conflict.code).toBe(1);
    expect(conflict.stderr).toMatch(/different content/);

    const again = await cli(['gauntlet', 'baseline-random', ...common]);
    expect(again.code).toBe(0);
    const restored = JSON.parse(
      (await cli(['standings', '--json', ...common])).stdout,
    ) as Standings;
    expect(Object.fromEntries(restored.rows.map((r) => [r.entry.id, r.race_rating]))).toEqual(
      before,
    );

    expect((await cli(['entry', 'archive', 'baseline-random', ...common])).stdout).toMatch(
      /Archived/,
    );
    expect((await cli(['entry', 'list', ...common])).stdout).not.toContain('baseline-random');
    expect((await cli(['entry', 'list', '--archived', ...common])).stdout).toMatch(
      /baseline-random.*archived/,
    );
    expect((await cli(['entry', 'remove', 'nobody', ...common])).code).toBe(1);
  }, 60_000);
});

describe('against a running server', () => {
  it('sends garage commands to the server that owns the data directory', async () => {
    const { dir, common } = await setup('remote');
    const port = Number(common[common.indexOf('--port') + 1]);
    const p = openServerPaddock(dir);
    const server = await startServer({ paddock: p, port, webDistDir: null, warm: false });
    cleanups.push(() => p.close());
    cleanups.push(() => server.close());
    const events: string[] = [];
    p.events.on((e) => events.push(e.type));

    expect((await cli(['entry', 'remove', 'baseline-optimizer-20', ...common])).code).toBe(0);
    expect(p.hasEntry('baseline-optimizer-20')).toBe(false);
    expect(events).toContain('entry_removed');
    const gauntlet = await cli(['gauntlet', 'baseline-reference', ...common]);
    expect(gauntlet.code).toBe(0);
    expect(gauntlet.stdout).toMatch(/3 races/);
    expect((await cli(['verify', '--all', ...common])).code).toBe(0);
  });

  it('start serves the API and stops cleanly', async () => {
    const { common } = await setup('start');
    let stop: () => void = () => {};
    let url = '';
    const stopped = new Promise<void>((r) => (stop = r));
    const running = cli(['start', ...common], {
      waitForStop: () => stopped,
      onListening: (u) => (url = u),
    });
    const start = Date.now();
    while (!url && Date.now() - start < 10_000) await new Promise((r) => setTimeout(r, 20));
    const health = (await (await fetch(`${url}/api/health`)).json()) as { app: string };
    expect(health.app).toBe('paddock');
    stop();
    const out = await running;
    expect(out.code).toBe(0);
    expect(out.stdout).toContain('claude mcp add --transport http paddock');
    expect(out.stdout).toContain('codex mcp add paddock');
    await expect(fetch(`${url}/api/health`)).rejects.toThrow();
  });

  it('start reports a busy port', async () => {
    const { common } = await setup('busy');
    const port = Number(common[common.indexOf('--port') + 1]);
    const blocker = createServer();
    await new Promise<void>((r) => blocker.listen(port, '127.0.0.1', () => r()));
    cleanups.push(() => new Promise<void>((r) => blocker.close(() => r())));
    const out = await cli(['start', ...common], { waitForStop: () => Promise.resolve() });
    expect(out.code).toBe(1);
    expect(out.stderr).toMatch(/in use/);
  });
});

function stdioTransport(common: string[]): {
  transport: StdioClientTransport;
  stderr: () => string;
} {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [
      '--conditions=@paddock/source',
      '--import',
      'tsx',
      join(cliDir, 'src', 'bin.ts'),
      'mcp',
      ...common,
    ],
    cwd: cliDir,
    stderr: 'pipe',
    env: { PATH: process.env.PATH ?? '' },
  });
  let text = '';
  transport.stderr?.on('data', (c: Buffer) => (text += c.toString()));
  return { transport, stderr: () => text };
}

describe('paddock mcp over stdio', () => {
  it('runs in process when no server is up, and the full loop completes', async () => {
    const { dir, common } = await setup('stdio-local');
    const { transport, stderr } = stdioTransport(common);
    const agent = new MockAgent();
    await agent.connect(transport);
    try {
      const result = await runFullLoop(agent, referenceDesign, 'free_play');
      expect(result.raceId).toMatch(/^race_/);
      const bench = await runFullLoop(agent, referenceDesign, 'benchmark');
      expect(bench.standingsRows).toBeGreaterThanOrEqual(6);
      expect(existsSync(join(dir, 'entries', `${bench.entryId}.json`))).toBe(true);
    } finally {
      await agent.close();
    }
    expect(stderr()).toMatch(/running in-process/);
  }, 60_000);

  it('proxies to a running server so the server sees the session live', async () => {
    const { dir, common } = await setup('stdio-proxy');
    const port = Number(common[common.indexOf('--port') + 1]);
    const p = openServerPaddock(dir);
    const server = await startServer({ paddock: p, port, webDistDir: null, warm: false });
    cleanups.push(() => p.close());
    cleanups.push(() => server.close());
    const seen: string[] = [];
    p.events.on((e) => seen.push(e.type));

    const { transport, stderr } = stdioTransport(common);
    const agent = new MockAgent();
    await agent.connect(transport);
    try {
      const result = await runFullLoop(agent, referenceDesign, 'benchmark');
      expect(p.hasEntry(result.entryId)).toBe(true);
      expect(seen).toContain('session_started');
      expect(seen).toContain('test_run');
      expect(seen).toContain('entry_submitted');
      const budgetErr = await agent.fail('run_test', {
        session_id: result.sessionId,
        design: referenceDesign,
        track_id: 'alpha-ring',
      });
      expect(budgetErr.code).toBe('session_closed');
    } finally {
      await agent.close();
    }
    expect(stderr()).toMatch(/proxying to the running server/);
  }, 60_000);
});
