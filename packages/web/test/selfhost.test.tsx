// @vitest-environment jsdom
/**
 * Self-hosting (docs/SELF_HOSTING.md, docs/API.md "Changes"): agent keys,
 * keyed connect lines, the failed-auth limit (429 with Retry-After), and the
 * sign-in host when the server has a public URL.
 */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { HealthResponse } from '@gt3/shared';
import { App } from '../src/App';
import { ConnectBlock } from '../src/components/ConnectBlock';
import { DataProvider } from '../src/data/hooks';
import { FixtureDataSource } from '../src/data/fixture-source';
import { HttpDataSource, retryAfterSeconds } from '../src/data/http-source';
import * as v from '../src/data/schema';
import { DataError, type DataSource } from '../src/data/types';
import { formatWait } from '../src/screens/RateLimitedScreen';
import { hostHint, signInOrigin } from '../src/screens/SignedOutScreen';
import { GarageScreen, raceErrorText } from '../src/screens/GarageScreen';
import { fileFetch } from './helpers';

beforeAll(() => {
  class RO {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  (globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= RO;
  if (!('matchMedia' in window)) {
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: (q: string) =>
        ({
          matches: false,
          media: q,
          addEventListener() {},
          removeEventListener() {},
        }) as unknown as MediaQueryList,
    });
  }
});
afterEach(() => cleanup());

const HASH = 'a'.repeat(64);
const healthBody = (extra: object = {}) => ({
  ok: true,
  app: 'gt3',
  version: '1',
  sim_version: '0.5.0',
  sim_backend: 'wasm',
  ruleset: 'gt3-v1',
  ruleset_hash: HASH,
  protocol: 'gt3-standard-v1',
  benchmark_locked: false,
  operator: true,
  integrity_problems: 0,
  ...extra,
});

describe('contract fields', () => {
  it('health carries agent_key_required, false when a server leaves it out', () => {
    expect(v.health(healthBody({ agent_key_required: true }), '').agent_key_required).toBe(true);
    expect(v.health(healthBody(), '').agent_key_required).toBe(false);
    expect(() => v.health(healthBody({ agent_key_required: 'yes' }), '')).toThrow(DataError);
  });

  it('connect info carries the agent key setup line', () => {
    const c = v.connectInfo(
      {
        mcp_url: 'https://gt3.example.com/mcp',
        claude_code: {
          http: 'claude mcp add x --header "Authorization: Bearer $GT3_AGENT_KEY"',
        },
        codex: { http: 'codex mcp add x --bearer-token-env-var GT3_AGENT_KEY' },
        agent_key: { env_var: 'GT3_AGENT_KEY', setup: 'export GT3_AGENT_KEY=<key>' },
      },
      '',
    );
    expect(c.agent_key).toEqual({
      env_var: 'GT3_AGENT_KEY',
      setup: 'export GT3_AGENT_KEY=<key>',
    });
  });

  it('agent key summaries and the create result are validated', () => {
    const key = {
      id: 'akey_1',
      label: 'laptop',
      created_at: '2026-11-24T00:00:00.000Z',
      last_used_at: null,
      revoked_at: null,
    };
    expect(v.createAgentKeyResult({ agent_key: 'pak_x', key }, '')).toEqual({
      agent_key: 'pak_x',
      key,
    });
    expect(() => v.agentKeySummary({ ...key, created_at: 3 }, '')).toThrow(DataError);
  });

  it('the fixture source says whether keys are required and carries the field', async () => {
    const plain = new FixtureDataSource({ dataUrl: '/fixture-data/', fetch: fileFetch });
    expect((await plain.health()).agent_key_required).toBe(false);
    expect((await plain.connect()).agent_key).toBeUndefined();
    const keyed = new FixtureDataSource({
      dataUrl: '/fixture-data/',
      fetch: fileFetch,
      agentKeys: true,
    });
    expect((await keyed.health()).agent_key_required).toBe(true);
    const c = await keyed.connect();
    expect(c.claude_code.http).toMatch(/--header "Authorization: Bearer \$GT3_AGENT_KEY"$/);
    expect(c.codex.http).toMatch(/--bearer-token-env-var GT3_AGENT_KEY$/);
    expect(c.agent_key?.setup).toMatch(/^export GT3_AGENT_KEY=/);
  });
});

describe('the failed-auth limit', () => {
  it('reads Retry-After as seconds or an HTTP date, five minutes if absent', () => {
    const now = Date.parse('2026-11-24T10:00:00.000Z');
    expect(retryAfterSeconds('120', now)).toBe(120);
    expect(retryAfterSeconds('Tue, 24 Nov 2026 10:01:30 GMT', now)).toBe(90);
    expect(retryAfterSeconds(null, now)).toBe(300);
    expect(formatWait(125_000)).toBe('2:05');
    expect(formatWait(0)).toBe('0:00');
  });

  it('HttpDataSource reports a 429 with its time to wait, to early and late listeners', async () => {
    const ds = new HttpDataSource({
      baseUrl: 'http://gt3.test',
      fetch: () =>
        Promise.resolve(
          new Response(JSON.stringify({ error: { code: 'rate_limited', message: 'slow down' } }), {
            status: 429,
            headers: { 'Retry-After': '60' },
          }),
        ),
    });
    const seen: number[] = [];
    ds.onRateLimited((until) => seen.push(until));
    const before = Date.now();
    await expect(ds.listEntries()).rejects.toMatchObject({
      code: 'rate_limited',
      status: 429,
      retryAfterS: 60,
    });
    expect(seen).toHaveLength(1);
    expect(seen[0]! - before).toBeGreaterThanOrEqual(59_000);
    let late = 0;
    ds.onRateLimited(() => late++);
    await Promise.resolve();
    expect(late).toBe(1);
  });

  it('the app shows one calm state with the wait, and asks the server nothing more', async () => {
    const base = new FixtureDataSource({ dataUrl: '/fixture-data/', fetch: fileFetch });
    const listeners = new Set<(until: number) => void>();
    let healthCalls = 0;
    const until = Date.now() + 125_000;
    const limited = (): Promise<never> => {
      listeners.forEach((l) => l(until));
      return Promise.reject(new DataError('Too many', 429, 'rate_limited', 125));
    };
    const ds: DataSource = Object.assign(
      Object.create(Object.getPrototypeOf(base) as object) as DataSource,
      base,
      {
        kind: 'server' as const,
        health: (): Promise<HealthResponse> => {
          healthCalls++;
          return limited();
        },
        // Like HttpDataSource: a refusal before subscribing is still reported.
        onRateLimited: (l: (until: number) => void) => {
          listeners.add(l);
          if (healthCalls > 0) queueMicrotask(() => l(until));
          return () => listeners.delete(l);
        },
        listSessions: limited,
      },
    );
    await act(async () => {
      render(<App source={ds} />);
      await new Promise((r) => setTimeout(r, 40));
    });
    expect(screen.getByTestId('screen-rate-limited')).toBeTruthy();
    expect(screen.getByTestId('rate-limited-wait').textContent).toMatch(/^2:0[45]$/);
    expect(screen.getByTestId<HTMLButtonElement>('rate-limited-retry').disabled).toBe(true);
    const calls = healthCalls;
    await act(async () => {
      await new Promise((r) => setTimeout(r, 1200));
    });
    expect(healthCalls).toBe(calls);
    expect(screen.queryByTestId('screen-signed-out')).toBeNull();
  });
});

describe('agent keys', () => {
  it('HttpDataSource lists, creates, and revokes with the operator endpoints', async () => {
    const calls: string[] = [];
    const key = {
      id: 'akey_1',
      created_at: '2026-11-24T00:00:00.000Z',
      last_used_at: null,
      revoked_at: null,
    };
    const ds = new HttpDataSource({
      baseUrl: 'http://gt3.test',
      fetch: (input, init) => {
        const url =
          typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        const body = typeof init?.body === 'string' ? init.body : '';
        calls.push(`${init?.method ?? 'GET'} ${url} ${body}`.trim());
        const reply =
          init?.method === 'POST'
            ? { agent_key: 'pak_1', key: { ...key, label: 'laptop' } }
            : init?.method === 'DELETE'
              ? { ...key, revoked_at: '2026-11-24T01:00:00.000Z' }
              : [key];
        return Promise.resolve(new Response(JSON.stringify(reply), { status: 200 }));
      },
    });
    expect(await ds.listAgentKeys()).toEqual([key]);
    expect((await ds.createAgentKey('laptop')).agent_key).toBe('pak_1');
    expect((await ds.revokeAgentKey('akey_1')).revoked_at).not.toBeNull();
    expect(calls).toEqual([
      'GET http://gt3.test/api/operator/agent-keys',
      'POST http://gt3.test/api/operator/agent-keys {"label":"laptop"}',
      'DELETE http://gt3.test/api/operator/agent-keys/akey_1',
    ]);
  });

  it('the connect block shows the key line first, then creates, shows once, and revokes a key', async () => {
    const ds = new FixtureDataSource({
      dataUrl: '/fixture-data/',
      fetch: fileFetch,
      agentKeys: true,
    });
    await act(async () => {
      render(
        <DataProvider source={ds}>
          <ConnectBlock />
        </DataProvider>,
      );
      await new Promise((r) => setTimeout(r, 30));
    });
    await screen.findByTestId('connect-http', {}, { timeout: 2000 });
    const block = screen.getByTestId('connect-block');
    const commands = within(block)
      .getAllByTestId(/^connect-(key-setup|http|stdio)$/)
      .map((c) => c.getAttribute('data-testid'));
    expect(commands[0]).toBe('connect-key-setup');
    expect(screen.getByTestId('connect-http').getAttribute('data-command')).toMatch(
      /Authorization: Bearer \$GT3_AGENT_KEY/,
    );
    // Collapsed until asked for.
    expect(screen.queryByTestId('agent-key-create')).toBeNull();
    await act(async () => {
      fireEvent.click(screen.getByTestId('agent-keys-toggle'));
      await new Promise((r) => setTimeout(r, 10));
    });
    fireEvent.change(screen.getByTestId('agent-key-label'), { target: { value: 'laptop' } });
    await act(async () => {
      fireEvent.click(screen.getByTestId('agent-key-create'));
      await new Promise((r) => setTimeout(r, 20));
    });
    const secret = await screen.findByTestId('agent-key-secret');
    expect(secret.getAttribute('data-command')).toMatch(/^export GT3_AGENT_KEY=pak_/);
    expect(screen.getByTestId('agent-key-new').textContent).toMatch(/laptop, shown once/);
    const row = await screen.findByTestId('agent-key-row');
    expect(row.getAttribute('data-revoked')).toBe('false');
    await act(async () => {
      fireEvent.click(within(row).getByTestId('agent-key-revoke'));
      await Promise.resolve();
    });
    expect(row.textContent).toMatch(/Revoke for good\?/);
    await act(async () => {
      fireEvent.click(within(row).getByTestId('agent-key-confirm-revoke'));
      await new Promise((r) => setTimeout(r, 20));
    });
    await waitFor(() =>
      expect(screen.getByTestId('agent-key-row').getAttribute('data-revoked')).toBe('true'),
    );
  });

  it('a server without keys shows no key line and no key panel', async () => {
    const ds = new FixtureDataSource({ dataUrl: '/fixture-data/', fetch: fileFetch });
    await act(async () => {
      render(
        <DataProvider source={ds}>
          <ConnectBlock />
        </DataProvider>,
      );
      await new Promise((r) => setTimeout(r, 30));
    });
    expect(screen.queryByTestId('connect-key-setup')).toBeNull();
    expect(screen.queryByTestId('agent-keys')).toBeNull();
  });
});

describe('the sign-in host', () => {
  it('follows the public URL, and falls back to 127.0.0.1 over localhost', () => {
    const origin = signInOrigin('https://gt3.example.com/mcp');
    expect(origin).toBe('https://gt3.example.com');
    expect(hostHint('http://192.168.1.20:4700/#/garage', origin)).toEqual({
      here: '192.168.1.20',
      there: 'gt3.example.com',
      link: 'https://gt3.example.com/#/garage',
    });
    expect(hostHint('https://gt3.example.com/#/', origin)).toBeNull();
    // A LAN public URL: localhost and 127.0.0.1 are both the wrong host.
    const lan = signInOrigin('http://192.168.1.20:4700/mcp');
    expect(hostHint('http://127.0.0.1:4700/', lan)?.there).toBe('192.168.1.20:4700');
    // No public URL known: the loopback rule.
    expect(hostHint('http://localhost:4700/#/', undefined)?.link).toBe('http://127.0.0.1:4700/#/');
    expect(hostHint('http://127.0.0.1:4700/#/', undefined)).toBeNull();
    expect(signInOrigin('not a url')).toBeUndefined();
  });
});

describe('a race that does not start', () => {
  it('says so, with the server message, whatever the error code', () => {
    expect(raceErrorText(new DataError('Unknown track x.', 404, 'unknown_track'))).toEqual({
      title: 'Race did not start',
      detail: 'Unknown track x.',
    });
    expect(raceErrorText(new DataError('nope', 501, 'not_implemented'))).toEqual({
      title: 'Race did not start',
      detail: 'nope',
    });
  });

  it('the garage shows it in the race builder', async () => {
    const base = new FixtureDataSource({ dataUrl: '/fixture-data/', fetch: fileFetch });
    const ds: DataSource = Object.assign(
      Object.create(Object.getPrototypeOf(base) as object) as DataSource,
      base,
      {
        startRace: () =>
          Promise.reject(new DataError('Simulator worker crashed.', 500, 'sim_error')),
      },
    );
    await act(async () => {
      render(
        <DataProvider source={ds}>
          <GarageScreen />
        </DataProvider>,
      );
      await new Promise((r) => setTimeout(r, 40));
    });
    await screen.findAllByTestId('garage-card');
    await act(async () => {
      fireEvent.click(screen.getByTestId('select-all'));
      await Promise.resolve();
    });
    await act(async () => {
      fireEvent.click(screen.getByTestId('start-race'));
      await new Promise((r) => setTimeout(r, 20));
    });
    const err = await screen.findByTestId('race-error');
    expect(err.textContent).toMatch(/Race did not start/);
    expect(err.textContent).toMatch(/Simulator worker crashed\./);
  });
});

describe('the showcase in a live app', () => {
  it('is no page outside fixture mode: a live app never shows the fixture bundle', async () => {
    const base = new FixtureDataSource({ dataUrl: '/fixture-data/', fetch: fileFetch });
    const ds: DataSource = Object.assign(
      Object.create(Object.getPrototypeOf(base) as object) as DataSource,
      base,
      {
        kind: 'server' as const,
        health: () => base.health().then((h) => ({ ...h, operator: true })),
      },
    );
    window.location.hash = '#/showcase';
    await act(async () => {
      render(<App source={ds} />);
      await new Promise((r) => setTimeout(r, 40));
    });
    expect(screen.getByTestId('screen-not-found')).toBeTruthy();
    expect(screen.queryByTestId('screen-showcase')).toBeNull();
    expect(screen.queryByTestId('nav-showcase')).toBeNull();
    // Nor the car-change lab, drawn from generated data.
    await act(async () => {
      window.location.hash = '#/lab/car-change';
      window.dispatchEvent(new HashChangeEvent('hashchange'));
      await new Promise((r) => setTimeout(r, 40));
    });
    expect(screen.getByTestId('screen-not-found')).toBeTruthy();
    window.location.hash = '';
  });
});
