// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { HealthResponse } from '@paddock/shared';
import { App } from '../src/App';
import { FixtureDataSource } from '../src/data/fixture-source';
import { HttpDataSource } from '../src/data/http-source';
import { DataError, type DataSource } from '../src/data/types';
import { health as healthCheck } from '../src/data/schema';
import { cameFromSignInLink, onLoopbackIp, wrongHost } from '../src/screens/SignedOutScreen';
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

const health = (operator: boolean): HealthResponse => ({
  ok: true,
  app: 'paddock',
  version: '1',
  sim_version: '0.1.0',
  sim_backend: 'wasm',
  ruleset: 'paddock-gt-v1',
  ruleset_hash: 'a'.repeat(64),
  protocol: 'paddock-standard-v1',
  benchmark_locked: false,
  agent_key_required: false,
  operator,
  integrity_problems: 0,
});

/** A server-mode source built on the fixture data, with health and auth controlled by the test. */
function serverLike(
  op: boolean,
  refuse: boolean,
  pausedS?: number,
): DataSource & { fire: () => void } {
  const base = new FixtureDataSource({ dataUrl: '/fixture-data/', fetch: fileFetch });
  const listeners = new Set<() => void>();
  let refusedOnce = false;
  const fire = () => {
    refusedOnce = true;
    listeners.forEach((l) => l());
  };
  const refused = <T,>(): Promise<T> => {
    fire();
    return Promise.reject(new DataError('signed out', 401, 'unauthorized'));
  };
  return Object.assign(Object.create(Object.getPrototypeOf(base) as object) as DataSource, base, {
    kind: 'server' as const,
    fire,
    health: () =>
      Promise.resolve({
        ...health(op),
        ...(pausedS !== undefined ? { sign_in_paused_s: pausedS } : {}),
      }),
    // Like HttpDataSource: a refusal before subscribing is still reported.
    onUnauthorized: (l: () => void) => {
      listeners.add(l);
      if (refusedOnce) queueMicrotask(l);
      return () => listeners.delete(l);
    },
    ...(refuse ? { listSessions: refused, listEntries: refused, standings: refused } : {}),
  });
}

async function mount(source: DataSource) {
  await act(async () => {
    render(<App source={source} />);
    await new Promise((r) => setTimeout(r, 30));
  });
}

describe('signed-out screen', () => {
  it('shows when health says this browser is not the operator', async () => {
    await mount(serverLike(false, false));
    expect(await screen.findByTestId('screen-signed-out')).toBeTruthy();
    expect(screen.queryByTestId('nav-garage')).toBeNull();
    const commands = (await screen.findAllByTestId('connect-command')).map((c) => c.textContent);
    expect(commands.join(' ')).toMatch(/paddock open/);
    expect(commands.join(' ')).toMatch(/paddock open --open/);
  });

  it('shows when an operator call answers 401, even if health looked fine', async () => {
    await mount(serverLike(true, true));
    expect(await screen.findByTestId('screen-signed-out')).toBeTruthy();
  });

  it('never shows in fixture mode', async () => {
    await mount(new FixtureDataSource({ dataUrl: '/fixture-data/', fetch: fileFetch }));
    expect(await screen.findByTestId('nav-garage')).toBeTruthy();
    expect(screen.queryByTestId('screen-signed-out')).toBeNull();
  });

  it('points a localhost visitor to the same page on 127.0.0.1', () => {
    expect(wrongHost('localhost')).toBe(true);
    expect(wrongHost('[::1]')).toBe(true);
    expect(wrongHost('127.0.0.1')).toBe(false);
    expect(onLoopbackIp('http://localhost:4700/#/garage')).toBe('http://127.0.0.1:4700/#/garage');
  });
});

describe('a sign-in link that did not sign in', () => {
  const nav = (type: string, redirectCount: number) =>
    [{ type, redirectCount }] as unknown as PerformanceEntryList;
  it('is told from a redirected arrival, never from a reload or a typed address', () => {
    // The server answers every ?k= link with a redirect; signed out after one,
    // the link was used or expired (a pause no longer refuses a valid link).
    expect(cameFromSignInLink(nav('navigate', 1))).toBe(true);
    expect(cameFromSignInLink(nav('navigate', 0))).toBe(false);
    expect(cameFromSignInLink(nav('reload', 1))).toBe(false);
    expect(cameFromSignInLink([])).toBe(false);
  });
});

describe('HttpDataSource and 401', () => {
  it('tells its listeners when the server refuses an operator call', async () => {
    const ds = new HttpDataSource({
      baseUrl: 'http://paddock.test',
      fetch: () =>
        Promise.resolve(
          new Response(JSON.stringify({ error: { code: 'unauthorized', message: 'no' } }), {
            status: 401,
          }),
        ),
    });
    let fired = 0;
    ds.onUnauthorized(() => fired++);
    await expect(ds.listEntries()).rejects.toMatchObject({ code: 'unauthorized', status: 401 });
    expect(fired).toBe(1);
    // A screen that subscribes later still learns the browser is signed out.
    let late = 0;
    ds.onUnauthorized(() => late++);
    await Promise.resolve();
    expect(late).toBe(1);
  });
});

describe('a failed-auth pause seen from a browser with no cookie', () => {
  it('health keeps the seconds left, and an older server without them still parses', () => {
    const raw = { ...health(false), sign_in_paused_s: 125 };
    expect(healthCheck(raw, 'health').sign_in_paused_s).toBe(125);
    expect(healthCheck(health(false), 'health').sign_in_paused_s).toBeUndefined();
  });

  it('the signed-out screen shows the pause and its countdown, with the ways to sign in kept', async () => {
    await mount(serverLike(false, false, 125));
    expect(await screen.findByTestId('screen-signed-out')).toBeTruthy();
    const paused = await screen.findByTestId('signin-paused', undefined, { timeout: 5000 });
    expect(paused.textContent).toMatch(/Sign-in paused/);
    expect((await screen.findByTestId('rate-limited-wait')).textContent).toMatch(/^2:0[45]$/);
    // A valid link signs in during a pause, so the ways to sign in stay.
    expect((await screen.findAllByTestId('connect-command')).length).toBeGreaterThan(0);
  });

  it('shows no pause when health reports none', async () => {
    await mount(serverLike(false, false, 0));
    expect(await screen.findByTestId('screen-signed-out')).toBeTruthy();
    expect(screen.queryByTestId('signin-paused')).toBeNull();
  });

  it('a link that did not sign in is used or expired, never blamed on a pause', async () => {
    const spy = vi
      .spyOn(performance, 'getEntriesByType')
      .mockReturnValue([{ type: 'navigate', redirectCount: 1 }] as unknown as PerformanceEntryList);
    try {
      const ds = serverLike(false, false, 0);
      // On the sign-in host itself, so no wrong-host hint takes the notice's place.
      const connect = ds.connect.bind(ds);
      ds.connect = async () => ({ ...(await connect()), mcp_url: `${location.origin}/mcp` });
      await mount(ds);
      // The notice waits for connect to answer (until then the jsdom host,
      // localhost, shows the wrong-host hint in its place), so wait for it
      // rather than for the first render; a loaded machine can take a while.
      const notice = await screen.findByTestId('signin-link-failed', undefined, {
        timeout: 5000,
      });
      expect(screen.queryByTestId('signin-wrong-host')).toBeNull();
      expect(notice.textContent).toBe(
        'That link did not sign you in. It may be used or expired; print a fresh one.',
      );
      expect(notice.textContent).not.toMatch(/pause/i);
    } finally {
      spy.mockRestore();
    }
  });
});
