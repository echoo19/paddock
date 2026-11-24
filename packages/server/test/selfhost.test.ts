import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { request as httpRequest } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import type {
  AgentKeySummary,
  ConnectInfo,
  CreateAgentKeyResult,
  HealthResponse,
  SignInLink,
} from '@paddock/shared';
import { startServer, type RunningServer, type StartServerOptions } from '../src/http.js';
import { AuthLimiter } from '../src/network.js';
import type { Paddock } from '../src/paddock.js';
import { openPaddock, referenceDesign, tempDir } from './helpers.js';
import { MockAgent, runFullLoop } from './mock-agent.js';

const PUBLIC = 'https://paddock.example.test';
const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()?.();
});

async function serve(
  opts: Partial<StartServerOptions> = {},
): Promise<{ p: Paddock; s: RunningServer }> {
  const t = tempDir('selfhost');
  cleanups.push(t.cleanup);
  const p = await openPaddock(t.dir);
  cleanups.push(() => p.close());
  const s = await startServer({ paddock: p, port: 0, webDistDir: null, warm: false, ...opts });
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
    expect((await raw(s, 'GET', '/api/health', { host: 'paddock.example.test' })).status).toBe(403);
  });

  it('with a public URL: accepts that host and origin, links and lines use it, cookies are Secure', async () => {
    const { p, s } = await serve({ publicUrl: `${PUBLIC}/some/path` });
    expect(s.url).toBe(PUBLIC);
    expect(s.agentKeysRequired).toBe(true);
    const host = { host: 'paddock.example.test' };
    expect((await raw(s, 'GET', '/api/health', host)).status).toBe(200);
    expect((await raw(s, 'GET', '/api/health', { ...host, origin: PUBLIC })).status).toBe(200);
    expect((await raw(s, 'GET', '/api/health', { host: 'evil.example' })).status).toBe(403);
    expect(
      (await raw(s, 'GET', '/api/health', { host: 'paddock.example.test.evil.example' })).status,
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
        http: `claude mcp add --transport http paddock ${PUBLIC}/mcp --header "Authorization: Bearer $PADDOCK_AGENT_KEY"`,
      },
      codex: {
        http: `codex mcp add paddock --url ${PUBLIC}/mcp --bearer-token-env-var PADDOCK_AGENT_KEY`,
      },
      agent_key: {
        env_var: 'PADDOCK_AGENT_KEY',
        setup: expect.stringContaining('paddock agent-key create'),
      },
    });
  });

  it('requires an agent key on /api/tools and /mcp, accepts a live key, and refuses a revoked one', async () => {
    const { p, s } = await serve({ publicUrl: PUBLIC });
    const noKey = await raw(s, 'POST', '/api/tools/begin_session', json, begin);
    expect(noKey.status).toBe(401);
    expect(noKey.body).toMatch(/paddock agent-key create/);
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
          'x-forwarded-host': 'paddock.example.test',
        })
      ).status,
    ).toBe(403);

    const proxied = await serve({ publicUrl: 'http://paddock.lan:8080', trustProxy: true });
    expect(
      (await raw(proxied.s, 'GET', '/api/health', { 'x-forwarded-host': 'paddock.lan:8080' }))
        .status,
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
    const blocked = await raw(s, 'GET', '/api/entries', { ...from('10.0.0.2'), ...good });
    expect(blocked.status).toBe(429);
    expect(blocked.headers['retry-after']).toBeDefined();
    expect(JSON.parse(blocked.body)).toMatchObject({ error: { code: 'rate_limited' } });
    const { code } = p.createSignInCode();
    const lockedLink = await raw(s, 'GET', `/?k=${code}`, from('10.0.0.2'));
    expect(lockedLink.status).toBe(303);
    expect(lockedLink.headers['set-cookie']).toBeUndefined();
    // Another address is unaffected.
    expect((await raw(s, 'GET', '/api/entries', { ...from('10.0.0.3'), ...good })).status).toBe(
      200,
    );
  });

  it('during a lockout the UI still loads and a sign-in link redirects without a cookie, unused', async () => {
    const { p, s } = await serve({
      trustProxy: true,
      authLimits: { maxFailures: 2, windowMs: 60_000, blockMs: 1500 },
    });
    const from = { 'x-forwarded-for': '10.0.0.9' };
    for (let i = 0; i < 2; i++) {
      expect(
        (await raw(s, 'GET', '/api/entries', { ...from, authorization: 'Bearer nope' })).status,
      ).toBe(401);
    }
    const good = { authorization: `Bearer ${p.operatorToken}` };
    expect((await raw(s, 'GET', '/api/entries', { ...from, ...good })).status).toBe(429);
    // The UI document is not part of the lockout, even with a cookie.
    const page = await raw(s, 'GET', '/', { ...from, cookie: 'paddock_operator=whatever' });
    expect(page.status).toBe(200);
    const { code } = p.createSignInCode();
    const locked = await raw(s, 'GET', `/garage?k=${code}&tab=1`, from);
    expect(locked.status).toBe(303);
    expect(locked.headers.location).toBe('/garage?tab=1');
    expect(locked.headers['set-cookie']).toBeUndefined();
    expect(locked.headers['retry-after']).toBeDefined();
    await new Promise((r) => setTimeout(r, 1600));
    // The code was not used up: after the block it signs in.
    const after = await raw(s, 'GET', `/?k=${code}`, from);
    expect(String(after.headers['set-cookie'])).toMatch(/^paddock_operator=/);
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
