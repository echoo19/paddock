/**
 * Paddock is self-hostable software that depends on no cloud service. These
 * guards keep it that way: no remote URL in runtime code, no runtime dependency
 * outside a reviewed list, and a full run that never tries to reach anything
 * but this machine.
 */
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import dns from 'node:dns';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import net from 'node:net';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { Standings } from '@paddock/shared';
import { startServer } from '../src/http.js';
import { WorkerSimPool } from '../src/sim-pool.js';
import { openPaddock, referenceDesign, repoRoot, tempDir } from './helpers.js';
import { MockAgent, runFullLoop } from './mock-agent.js';

const RUNTIME_SOURCE = ['packages/server/src', 'packages/cli/src', 'packages/shared/src'];

/**
 * URL literals allowed in runtime code, each with why it never causes a
 * network request.
 */
const ALLOWED_URLS: { pattern: RegExp; why: string }[] = [
  {
    pattern: /^https:\/\/paddock\.dev\/schemas\/[\w.-]+\.schema\.json$/,
    why: 'JSON Schema $id namespace; Ajv resolves every schema from the embedded documents',
  },
  {
    pattern: /^https:\/\/json-schema\.org\/draft\/2020-12\/schema$/,
    why: 'the $schema meta-schema id; Ajv 2020 has it built in',
  },
  {
    pattern: /^https:\/\/paddock\.example\.com$/,
    why: 'an example in the --public-url error message (example.com is reserved)',
  },
];

const LOOPBACK = /^(localhost|127\.\d+\.\d+\.\d+|\[::1\]|::1)$/;

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) out.push(...sourceFiles(path));
    else if (/\.(ts|tsx|js|mjs|cjs)$/.test(name)) out.push(path);
  }
  return out;
}

describe('no cloud dependencies', () => {
  it('runtime code contains no remote http(s) or ws(s) URL', () => {
    const offenders: string[] = [];
    let checked = 0;
    for (const dir of RUNTIME_SOURCE) {
      for (const file of sourceFiles(join(repoRoot, dir))) {
        const text = readFileSync(file, 'utf8');
        for (const m of text.matchAll(/\b(?:https?|wss?):\/\/[^\s'"`<>)\\,;]*/g)) {
          const url = m[0].replace(/[.:]+$/, '');
          checked++;
          const rest = url.slice(url.indexOf('://') + 3);
          // Built at runtime from the configured host (`${...}`) or a bare scheme: no literal destination.
          if (rest === '' || rest.startsWith('${')) continue;
          const hostname = rest.startsWith('[')
            ? rest.slice(0, rest.indexOf(']') + 1)
            : rest.split(/[:/]/)[0];
          if (LOOPBACK.test(hostname ?? '')) continue;
          if (ALLOWED_URLS.some((a) => a.pattern.test(url))) continue;
          offenders.push(`${file.slice(repoRoot.length + 1)}: ${url}`);
        }
      }
    }
    expect(checked).toBeGreaterThan(10);
    expect(offenders).toEqual([]);
  });

  it('runtime dependencies are exactly the reviewed list', () => {
    // Adding a dependency here, especially an SDK for a hosted service, should be a deliberate act.
    const allowed: Record<string, string[]> = {
      'packages/shared': ['ajv', 'ajv-formats'],
      // @paddock/baselines: the kit car and the recorded best known times (a workspace package, data only).
      'packages/server': [
        '@modelcontextprotocol/sdk',
        '@paddock/baselines',
        '@paddock/shared',
        'ws',
        'zod',
      ],
      'packages/cli': ['@paddock/server', '@paddock/shared'],
    };
    for (const [dir, list] of Object.entries(allowed)) {
      const pkg = JSON.parse(readFileSync(join(repoRoot, dir, 'package.json'), 'utf8')) as Record<
        string,
        Record<string, string> | undefined
      >;
      const runtime = [
        ...Object.keys(pkg.dependencies ?? {}),
        ...Object.keys(pkg.optionalDependencies ?? {}),
        ...Object.keys(pkg.peerDependencies ?? {}),
      ].sort();
      expect(runtime, dir).toEqual([...list].sort());
    }
  });
});

interface Trap {
  attempts: string[];
  restore(): void;
}

/**
 * Wraps every way this process can open a connection or resolve a name, and
 * records (and refuses) anything that is not loopback. Sim worker threads are
 * separate isolates; their code is covered by the source scan above and does no
 * I/O besides writing replay files.
 */
function trapOutbound(): Trap {
  const attempts: string[] = [];
  const isLocal = (host: unknown): boolean =>
    host === undefined ||
    host === null ||
    host === '' ||
    (typeof host === 'string' && LOOPBACK.test(host));
  const proto = net.Socket.prototype as unknown as { connect: (...args: unknown[]) => unknown };
  const originalConnect = proto.connect;
  proto.connect = function (this: net.Socket, ...args: unknown[]) {
    const first = args[0];
    let host: unknown;
    let path: unknown;
    if (Array.isArray(first)) {
      const opts = first[0] as { host?: string; path?: string } | undefined;
      host = opts?.host;
      path = opts?.path;
    } else if (typeof first === 'object' && first !== null) {
      host = (first as { host?: string }).host;
      path = (first as { path?: string }).path;
    } else if (typeof first === 'number') {
      host = typeof args[1] === 'string' ? args[1] : 'localhost';
    } else if (typeof first === 'string') {
      path = first;
    }
    if (path === undefined && !isLocal(host)) {
      attempts.push(`connect ${String(host)}`);
      throw new Error(`blocked outbound connection to ${String(host)}`);
    }
    return originalConnect.apply(this, args);
  };
  const originalLookup = dns.lookup;
  const trappedLookup = ((hostname: string, ...rest: unknown[]) => {
    if (!isLocal(hostname)) {
      attempts.push(`dns ${hostname}`);
      const cb = rest[rest.length - 1] as (err: Error) => void;
      process.nextTick(() => cb(new Error(`blocked DNS lookup of ${hostname}`)));
      return undefined;
    }
    return (originalLookup as (...a: unknown[]) => unknown)(hostname, ...rest);
  }) as typeof dns.lookup;
  dns.lookup = trappedLookup;
  const originalPromiseLookup = dns.promises.lookup;
  dns.promises.lookup = ((hostname: string, ...rest: unknown[]) => {
    if (!isLocal(hostname)) {
      attempts.push(`dns ${hostname}`);
      return Promise.reject(new Error(`blocked DNS lookup of ${hostname}`));
    }
    return (originalPromiseLookup as (...a: unknown[]) => Promise<unknown>)(hostname, ...rest);
  }) as typeof dns.promises.lookup;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
    if (!isLocal(url.hostname)) {
      attempts.push(`fetch ${url.href}`);
      return Promise.reject(new Error(`blocked fetch of ${url.href}`));
    }
    return originalFetch(input, init);
  };
  return {
    attempts,
    restore() {
      proto.connect = originalConnect;
      dns.lookup = originalLookup;
      dns.promises.lookup = originalPromiseLookup;
      globalThis.fetch = originalFetch;
    },
  };
}

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()?.();
});

describe('a full run with outbound network trapped', () => {
  it('sessions, a race, a gauntlet, standings, sign-in, and verify reach nothing but this machine', async () => {
    const trap = trapOutbound();
    cleanups.push(() => trap.restore());

    // The trap works: deliberate outbound attempts are caught.
    await expect(fetch('https://example.com/')).rejects.toThrow(/blocked/);
    expect(() => net.connect({ host: '192.0.2.1', port: 443 })).toThrow(/blocked/);
    await expect(dns.promises.lookup('example.com')).rejects.toThrow(/blocked/);
    expect(trap.attempts).toEqual([
      'fetch https://example.com/',
      'connect 192.0.2.1',
      'dns example.com',
    ]);
    trap.attempts.length = 0;

    const t = tempDir('no-cloud');
    cleanups.push(t.cleanup);
    const p = await openPaddock(t.dir, { pool: new WorkerSimPool({ kind: 'stub' }, 2) });
    cleanups.push(() => p.close());
    const s = await startServer({ paddock: p, port: 0, webDistDir: null });
    cleanups.push(() => s.close());
    const auth = { authorization: `Bearer ${p.operatorToken}` };

    for (const mode of ['free_play', 'benchmark'] as const) {
      const agent = new MockAgent();
      await agent.connect(new StreamableHTTPClientTransport(new URL(`${s.url}/mcp`)));
      try {
        await runFullLoop(agent, referenceDesign, mode);
      } finally {
        await agent.close();
      }
    }
    const race = await fetch(`${s.url}/api/races`, {
      method: 'POST',
      headers: { ...auth, 'content-type': 'application/json' },
      body: JSON.stringify({
        entry_ids: ['baseline-random', 'baseline-reference'],
        track_id: 'alpha-ring',
        laps: 1,
      }),
    });
    expect(race.status).toBe(200);
    const job = (await (
      await fetch(`${s.url}/api/gauntlet`, {
        method: 'POST',
        headers: { ...auth, 'content-type': 'application/json' },
        body: JSON.stringify({ entry_id: 'baseline-random' }),
      })
    ).json()) as { job_id: string };
    expect((await p.waitForGauntlet(job.job_id)).status).toBe('done');
    let standings: Standings;
    for (;;) {
      standings = (await (
        await fetch(`${s.url}/api/standings`, { headers: auth })
      ).json()) as Standings;
      if (standings.pending === 0) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    expect(standings.rows.length).toBeGreaterThanOrEqual(6);
    const link = s.signInLink();
    expect((await fetch(link.url, { redirect: 'manual' })).status).toBe(303);
    const verify = await fetch(`${s.url}/api/races/${p.sampleRaceId() ?? ''}/verify`, {
      method: 'POST',
      headers: auth,
    });
    expect(verify.status).toBe(200);
    expect((await fetch(`${s.url}/api/connect`)).status).toBe(200);

    expect(trap.attempts).toEqual([]);
  });
});
