// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { HealthResponse } from '@paddock/shared';
import { App } from '../src/App';
import { FixtureDataSource } from '../src/data/fixture-source';
import { HttpDataSource } from '../src/data/http-source';
import { DataError, type DataSource } from '../src/data/types';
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
  ruleset: 'formula-a-v1',
  ruleset_hash: 'a'.repeat(64),
  protocol: 'paddock-standard-v1',
  benchmark_locked: false,
  agent_key_required: false,
  operator,
  integrity_problems: 0,
});

/** A server-mode source built on the fixture data, with health and auth controlled by the test. */
function serverLike(op: boolean, refuse: boolean): DataSource & { fire: () => void } {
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
    health: () => Promise.resolve(health(op)),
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
    expect(screen.getByTestId('screen-signed-out')).toBeTruthy();
    expect(screen.queryByTestId('nav-garage')).toBeNull();
    const commands = screen.getAllByTestId('connect-command').map((c) => c.textContent);
    expect(commands.join(' ')).toMatch(/paddock open/);
    expect(commands.join(' ')).toMatch(/paddock open --open/);
  });

  it('shows when an operator call answers 401, even if health looked fine', async () => {
    await mount(serverLike(true, true));
    expect(screen.getByTestId('screen-signed-out')).toBeTruthy();
  });

  it('never shows in fixture mode', async () => {
    await mount(new FixtureDataSource({ dataUrl: '/fixture-data/', fetch: fileFetch }));
    expect(screen.queryByTestId('screen-signed-out')).toBeNull();
    expect(screen.getByTestId('nav-garage')).toBeTruthy();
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
    // the link was used, expired, or refused during a failed-auth pause.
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
