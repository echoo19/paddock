import { readFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import {
  defaultNoiseFloorPath,
  defaultTipCatalogPath,
  repoRoot as repoRootForDocker,
} from '../src/config.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { request as httpRequest } from 'node:http';
import WebSocket from 'ws';
import { afterEach, describe, expect, it } from 'vitest';
import type {
  AgentKeySummary,
  ConnectInfo,
  CreateAgentKeyResult,
  HealthResponse,
  SignInLink,
} from '@gt3/shared';
import { startServer, type RunningServer, type StartServerOptions } from '../src/http.js';
import { AuthLimiter } from '../src/network.js';
import type { Gt3 } from '../src/gt3.js';
import { openGt3, referenceDesign, tempDir } from './helpers.js';
import { MockAgent, runFullLoop } from './mock-agent.js';

const PUBLIC = 'https://gt3.example.test';
const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()?.();
});

async function serve(
  opts: Partial<StartServerOptions> = {},
): Promise<{ p: Gt3; s: RunningServer }> {
  const t = tempDir('selfhost');
  cleanups.push(t.cleanup);
  const p = await openGt3(t.dir);
  cleanups.push(() => p.close());
  const s = await startServer({ gt3: p, port: 0, webDistDir: null, warm: false, ...opts });
  cleanups.push(() => s.close());
  return { p, s };
}

interface Raw {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: string;
}

/** A request to 127.0.0.1 with full control over Host and the other headers. */
function raw(
  s: RunningServer,
  method: string,
  path: string,
  headers: Record<string, string>,
  body?: string,
): Promise<Raw> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      {
        host: '127.0.0.1',
        port: s.port,
        method,
        path,
        headers: { host: `127.0.0.1:${s.port}`, ...headers },
      },
      (res) => {
        let text = '';
        res.on('data', (c: Buffer) => (text += c.toString()));
        res.on('end', () =>
          resolve({ status: res.statusCode ?? 0, headers: res.headers, body: text }),
        );
      },
    );
    req.on('error', reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
}

const json = { 'content-type': 'application/json' };
const begin = JSON.stringify({ model: 'm', harness: 'h', mode: 'free_play' });

describe('self-hosting', () => {
  it('changes nothing on loopback: no agent key, loopback hosts only', async () => {
    const { s } = await serve();
    expect(s.agentKeysRequired).toBe(false);
    expect(s.connectHost).toBe('127.0.0.1');
    const health = JSON.parse((await raw(s, 'GET', '/api/health', {})).body) as HealthResponse;
    expect(health.agent_key_required).toBe(false);
    expect((await raw(s, 'POST', '/api/tools/begin_session', json, begin)).status).toBe(200);
    expect((await raw(s, 'GET', '/api/health', { host: 'gt3.example.test' })).status).toBe(403);
  });

  it('with a public URL: accepts that host and origin, links and lines use it, cookies are Secure', async () => {
    const { p, s } = await serve({ publicUrl: `${PUBLIC}/some/path` });
    expect(s.url).toBe(PUBLIC);
    expect(s.agentKeysRequired).toBe(true);
    const host = { host: 'gt3.example.test' };
    expect((await raw(s, 'GET', '/api/health', host)).status).toBe(200);
    expect((await raw(s, 'GET', '/api/health', { ...host, origin: PUBLIC })).status).toBe(200);
    expect((await raw(s, 'GET', '/api/health', { host: 'evil.example' })).status).toBe(403);
    expect(
      (await raw(s, 'GET', '/api/health', { host: 'gt3.example.test.evil.example' })).status,
    ).toBe(403);
    expect(
      (await raw(s, 'GET', '/api/health', { ...host, origin: 'https://evil.example' })).status,
    ).toBe(403);

    const auth = { authorization: `Bearer ${p.operatorToken}` };
    const link = JSON.parse(
      (await raw(s, 'POST', '/api/operator/sign-in-link', auth)).body,
    ) as SignInLink;
    expect(link.url.startsWith(`${PUBLIC}/?k=`)).toBe(true);
    const signed = await raw(s, 'GET', new URL(link.url).pathname + new URL(link.url).search, host);
    expect(signed.status).toBe(303);
    expect(String(signed.headers['set-cookie'])).toMatch(
      /HttpOnly; SameSite=Strict; Path=\/; Secure/,
    );

    const connect = JSON.parse((await raw(s, 'GET', '/api/connect', {})).body) as ConnectInfo;
    expect(connect).toMatchObject({
      mcp_url: `${PUBLIC}/mcp`,
      claude_code: {
        http: `claude mcp add --transport http gt3 ${PUBLIC}/mcp --header "Authorization: Bearer $GT3_AGENT_KEY"`,
      },
      codex: {
        http: `codex mcp add gt3 --url ${PUBLIC}/mcp --bearer-token-env-var GT3_AGENT_KEY`,
      },
      agent_key: {
        env_var: 'GT3_AGENT_KEY',
        setup: expect.stringContaining('gt3 agent-key create'),
      },
    });
  });

  it('requires an agent key on /api/tools and /mcp, accepts a live key, and refuses a revoked one', async () => {
    const { p, s } = await serve({ publicUrl: PUBLIC });
    const noKey = await raw(s, 'POST', '/api/tools/begin_session', json, begin);
    expect(noKey.status).toBe(401);
    expect(noKey.body).toMatch(/gt3 agent-key create/);
    expect(
      (
        await raw(
          s,
          'POST',
          '/mcp',
          { ...json, accept: 'application/json, text/event-stream' },
          '{}',
        )
      ).status,
    ).toBe(401);
    expect((await raw(s, 'GET', '/api/tools', {})).status).toBe(401);
    expect(
      (
        await raw(
          s,
          'POST',
          '/api/tools/begin_session',
          { ...json, authorization: 'Bearer pak_wrong' },
          begin,
        )
      ).status,
    ).toBe(401);
    // Health and the connect lines stay public.
    expect((await raw(s, 'GET', '/api/health', {})).status).toBe(200);

    const auth = { authorization: `Bearer ${p.operatorToken}` };
    expect((await raw(s, 'POST', '/api/operator/agent-keys', {}, undefined)).status).toBe(401);
    const created = JSON.parse(
      (
        await raw(
          s,
          'POST',
          '/api/operator/agent-keys',
          { ...auth, ...json },
          JSON.stringify({ label: 'laptop' }),
        )
      ).body,
    ) as CreateAgentKeyResult;
    expect(created.agent_key).toMatch(/^pak_/);
    expect(created.key).toMatchObject({ label: 'laptop', revoked_at: null, last_used_at: null });
    const keyed = { ...json, authorization: `Bearer ${created.agent_key}` };
    expect((await raw(s, 'POST', '/api/tools/begin_session', keyed, begin)).status).toBe(200);
    // The operator token works too (the local stdio proxy uses it).
    expect(
      (await raw(s, 'POST', '/api/tools/begin_session', { ...json, ...auth }, begin)).status,
    ).toBe(200);

    // The full loop over MCP with the key, as a remote harness would connect.
    const agent = new MockAgent();
    await agent.connect(
      new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${s.port}/mcp`), {
        requestInit: { headers: { authorization: `Bearer ${created.agent_key}` } },
      }),
    );
    try {
      const result = await runFullLoop(agent, referenceDesign, 'free_play');
      expect(result.raceId).toMatch(/^race_/);
    } finally {
      await agent.close();
    }

    const listed = JSON.parse(
      (await raw(s, 'GET', '/api/operator/agent-keys', auth)).body,
    ) as AgentKeySummary[];
    expect(listed).toHaveLength(1);
    expect(listed[0]?.last_used_at).not.toBeNull();
    expect(JSON.stringify(listed)).not.toContain(created.agent_key);
    const revoked = JSON.parse(
      (await raw(s, 'DELETE', `/api/operator/agent-keys/${created.key.id}`, auth)).body,
    ) as AgentKeySummary;
    expect(revoked.revoked_at).not.toBeNull();
    expect((await raw(s, 'POST', '/api/tools/begin_session', keyed, begin)).status).toBe(401);
  });

  it('honors X-Forwarded-* only with trust-proxy', async () => {
    const plain = await serve({ publicUrl: PUBLIC });
    // Without trust, the forwarded host is ignored: Host decides.
    expect(
      (await raw(plain.s, 'GET', '/api/health', { 'x-forwarded-host': 'evil.example' })).status,
    ).toBe(200);
    expect(
      (
        await raw(plain.s, 'GET', '/api/health', {
          host: 'evil.example',
          'x-forwarded-host': 'gt3.example.test',
        })
      ).status,
    ).toBe(403);

    const proxied = await serve({ publicUrl: 'http://gt3.lan:8080', trustProxy: true });
    expect(
      (await raw(proxied.s, 'GET', '/api/health', { 'x-forwarded-host': 'gt3.lan:8080' })).status,
    ).toBe(200);
    expect(
      (await raw(proxied.s, 'GET', '/api/health', { 'x-forwarded-host': 'evil.example' })).status,
    ).toBe(403);
    const { code } = proxied.p.createSignInCode();
    const signed = await raw(proxied.s, 'GET', `/?k=${code}`, { 'x-forwarded-proto': 'https' });
    expect(String(signed.headers['set-cookie'])).toMatch(/; Secure/);
    const { code: code2 } = proxied.p.createSignInCode();
    const insecure = await raw(proxied.s, 'GET', `/?k=${code2}`, {});
    expect(String(insecure.headers['set-cookie'])).not.toMatch(/Secure/);
  });

  it('limits failed authentication attempts per address', async () => {
    const { p, s } = await serve({
      publicUrl: PUBLIC,
      trustProxy: true,
      authLimits: { maxFailures: 3, windowMs: 60_000, blockMs: 60_000 },
    });
    const from = (ip: string) => ({ 'x-forwarded-for': ip });
    const good = { authorization: `Bearer ${p.operatorToken}` };
    // Requests without credentials are not attempts.
    for (let i = 0; i < 5; i++)
      expect((await raw(s, 'GET', '/api/entries', from('10.0.0.1'))).status).toBe(401);
    expect((await raw(s, 'GET', '/api/entries', { ...from('10.0.0.1'), ...good })).status).toBe(
      200,
    );
    // Wrong operator tokens, agent keys, and sign-in codes all count.
    expect(
      (await raw(s, 'GET', '/api/entries', { ...from('10.0.0.2'), authorization: 'Bearer nope' }))
        .status,
    ).toBe(401);
    expect(
      (
        await raw(
          s,
          'POST',
          '/api/tools/begin_session',
          { ...from('10.0.0.2'), ...json, authorization: 'Bearer pak_x' },
          begin,
        )
      ).status,
    ).toBe(401);
    expect((await raw(s, 'GET', '/?k=guess', from('10.0.0.2'))).status).toBe(303);
    // Paused: another guess is refused...
    const blocked = await raw(s, 'GET', '/api/entries', {
      ...from('10.0.0.2'),
      authorization: 'Bearer nope',
    });
    expect(blocked.status).toBe(429);
    expect(blocked.headers['retry-after']).toBeDefined();
    expect(JSON.parse(blocked.body)).toMatchObject({ error: { code: 'rate_limited' } });
    // ...but the owner's token is not refused because of someone else's guesses.
    expect((await raw(s, 'GET', '/api/entries', { ...from('10.0.0.2'), ...good })).status).toBe(
      200,
    );
    // Another address is unaffected.
    expect((await raw(s, 'GET', '/api/entries', { ...from('10.0.0.3'), ...good })).status).toBe(
      200,
    );
  });

  it('during a pause a valid credential still works and every guess is still refused and counted', async () => {
    const { p, s } = await serve({
      trustProxy: true,
      authLimits: { maxFailures: 2, windowMs: 60_000, blockMs: 60_000 },
    });
    const from = { 'x-forwarded-for': '10.0.0.9' };
    const goodCookie = { ...from, cookie: `gt3_operator=${p.operatorToken}` };
    const badCookie = { ...from, cookie: 'gt3_operator=whatever' };
    for (let i = 0; i < 2; i++) {
      expect((await raw(s, 'GET', '/api/entries', badCookie)).status).toBe(401);
    }
    // Locked out, yet the signed-in operator's cookie still opens operator routes.
    expect((await raw(s, 'GET', '/api/entries', goodCookie)).status).toBe(200);
    const signedIn = await raw(s, 'GET', '/api/health', goodCookie);
    expect(signedIn.status).toBe(200);
    expect(JSON.parse(signedIn.body)).toMatchObject({ operator: true });
    expect(
      (await raw(s, 'POST', '/api/operator/sign-in-link', { ...from, ...json }, '{}')).status,
    ).toBe(401);
    expect(
      (
        await raw(
          s,
          'POST',
          '/api/operator/sign-in-link',
          { ...from, authorization: `Bearer ${p.operatorToken}` },
          '{}',
        )
      ).status,
    ).toBe(200);
    // Guesses during the pause are refused with 429, whether cookie, bearer, or on health.
    for (const headers of [
      badCookie,
      { ...from, authorization: 'Bearer nope' },
      { ...from, authorization: `Bearer ${p.operatorToken.slice(0, -1)}x` },
    ]) {
      for (const path of ['/api/entries', '/api/health']) {
        const r = await raw(s, 'GET', path, headers);
        expect(r.status, `${path} ${JSON.stringify(headers)}`).toBe(429);
        expect(Number(r.headers['retry-after'])).toBeGreaterThan(0);
      }
    }
    // The UI document is not part of the pause, even with a wrong cookie.
    expect((await raw(s, 'GET', '/', badCookie)).status).toBe(200);
    // A wrong sign-in link counts and sets no cookie; a valid one still signs in.
    const wrongLink = await raw(s, 'GET', '/garage?k=guess&tab=1', from);
    expect(wrongLink.status).toBe(303);
    expect(wrongLink.headers.location).toBe('/garage?tab=1');
    expect(wrongLink.headers['set-cookie']).toBeUndefined();
    expect(Number(wrongLink.headers['retry-after'])).toBeGreaterThan(0);
    const { code } = p.createSignInCode();
    const link = await raw(s, 'GET', `/garage?k=${code}&tab=1`, from);
    expect(link.status).toBe(303);
    expect(link.headers.location).toBe('/garage?tab=1');
    expect(String(link.headers['set-cookie'])).toMatch(/^gt3_operator=/);
    // Used up as usual.
    expect((await raw(s, 'GET', `/?k=${code}`, from)).headers['set-cookie']).toBeUndefined();
  });

  it('keeps an address paused while guesses go on during the pause', () => {
    let now = 1_000_000;
    const l = new AuthLimiter({ maxFailures: 3, windowMs: 60_000, blockMs: 10_000 }, () => now);
    for (let i = 0; i < 3; i++) l.fail('a');
    expect(l.retryAfter('a')).toBe(10);
    now += 9_000;
    for (let i = 0; i < 3; i++) l.fail('a');
    expect(l.retryAfter('a')).toBe(10);
    now += 9_000;
    expect(l.retryAfter('a')).toBe(1);
    now += 1_000;
    expect(l.retryAfter('a')).toBe(0);
  });

  it('tells a caller without a cookie that sign-in is paused, and only for its own address', async () => {
    const { p, s } = await serve({
      trustProxy: true,
      authLimits: { maxFailures: 2, windowMs: 60_000, blockMs: 60_000 },
    });
    const health = async (headers: Record<string, string>): Promise<HealthResponse> => {
      const r = await raw(s, 'GET', '/api/health', headers);
      expect(r.status).toBe(200);
      return JSON.parse(r.body) as HealthResponse;
    };
    const a = { 'x-forwarded-for': '10.0.1.1' };
    const b = { 'x-forwarded-for': '10.0.1.2' };
    expect((await health(a)).sign_in_paused_s).toBe(0);
    // A wrong credential on health is a guess too: it answers `operator: false`.
    expect((await health({ ...a, authorization: 'Bearer nope' })).operator).toBe(false);
    expect((await raw(s, 'GET', '/?k=guess', a)).status).toBe(303);
    const paused = await health(a);
    expect(paused.operator).toBe(false);
    expect(paused.sign_in_paused_s).toBeGreaterThan(55);
    expect(paused.sign_in_paused_s).toBeLessThanOrEqual(60);
    // The same number a 429 carries, and nothing about the guesses themselves.
    const refused = await raw(s, 'GET', '/api/entries', { ...a, authorization: 'Bearer nope' });
    expect(
      Math.abs(Number(refused.headers['retry-after']) - (paused.sign_in_paused_s ?? 0)),
    ).toBeLessThanOrEqual(1);
    expect(Object.keys(paused).sort()).toEqual(Object.keys(await health(b)).sort());
    expect((await health(b)).sign_in_paused_s).toBe(0);
    // The operator sees it too.
    const op = await health({ ...a, authorization: `Bearer ${p.operatorToken}` });
    expect(op.operator).toBe(true);
    expect(op.sign_in_paused_s).toBeGreaterThan(0);
  });

  it('lets agent keys and the operator WebSocket through a pause, but not guesses', async () => {
    const { p, s } = await serve({
      publicUrl: PUBLIC,
      trustProxy: true,
      authLimits: { maxFailures: 2, windowMs: 60_000, blockMs: 60_000 },
    });
    const from = { 'x-forwarded-for': '10.0.2.1', 'x-forwarded-host': 'gt3.example.test' };
    const { agent_key } = p.createAgentKey('pause');
    for (let i = 0; i < 2; i++) {
      expect(
        (
          await raw(
            s,
            'POST',
            '/api/tools/begin_session',
            { ...from, ...json, authorization: 'Bearer pak_guess' },
            begin,
          )
        ).status,
      ).toBe(401);
    }
    expect(
      (
        await raw(
          s,
          'POST',
          '/api/tools/begin_session',
          { ...from, ...json, authorization: 'Bearer pak_guess' },
          begin,
        )
      ).status,
    ).toBe(429);
    expect(
      (
        await raw(
          s,
          'POST',
          '/api/tools/begin_session',
          { ...from, ...json, authorization: `Bearer ${agent_key}` },
          begin,
        )
      ).status,
    ).toBe(200);
    const upgrade = (headers: Record<string, string>): Promise<number> =>
      new Promise((resolve, reject) => {
        const ws = new WebSocket(`ws://127.0.0.1:${s.port}/ws`, {
          headers: { ...from, origin: PUBLIC, ...headers },
        });
        ws.on('open', () => {
          ws.close();
          resolve(101);
        });
        ws.on('unexpected-response', (_req, res) => resolve(res.statusCode ?? 0));
        ws.on('error', reject);
      });
    expect(await upgrade({ cookie: `gt3_operator=${p.operatorToken}` })).toBe(101);
    expect(await upgrade({ cookie: 'gt3_operator=nope' })).toBe(429);
    expect(await upgrade({})).toBe(401);
  });

  it('AuthLimiter blocks after too many failures in the window and forgets after the block', () => {
    let now = 0;
    const l = new AuthLimiter({ maxFailures: 3, windowMs: 1000, blockMs: 5000 }, () => now);
    l.fail('a');
    now = 1500; // the first failure has left the window
    l.fail('a');
    l.fail('a');
    expect(l.retryAfter('a')).toBe(0);
    l.fail('a');
    expect(l.retryAfter('a')).toBe(5);
    now += 5000;
    expect(l.retryAfter('a')).toBe(0);
  });

  it('bound to every interface: requires agent keys and is reached locally on 127.0.0.1', async () => {
    const { s } = await serve({ host: '0.0.0.0' });
    expect(s.agentKeysRequired).toBe(true);
    expect(s.connectHost).toBe('127.0.0.1');
    expect(s.url).toBe(`http://127.0.0.1:${s.port}`);
    expect((await raw(s, 'POST', '/api/tools/begin_session', json, begin)).status).toBe(401);
  });
});

describe('the proposed Docker image', () => {
  it('copies every data file the server reads by default into the runtime stage', () => {
    const root = repoRootForDocker();
    const docker = readFileSync(join(root, 'packages', 'server', 'docker', 'Dockerfile'), 'utf8');
    const runtime = docker.slice(docker.indexOf('AS runtime'));
    for (const file of [defaultNoiseFloorPath(), defaultTipCatalogPath()]) {
      // Paths in a Dockerfile are the image's, POSIX whatever the host: on Windows `relative` gives
      // backslashes, which the image would read as part of a name.
      const dir = relative(root, dirname(file)).split(sep).join('/');
      expect(runtime, dir).toContain(`COPY --from=build /src/${dir} ${dir}`);
    }
  });
});
