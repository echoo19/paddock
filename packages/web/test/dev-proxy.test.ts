/**
 * The Vite dev proxy never hands out operator access by default (it used to
 * add the operator token to every /api and /ws request, so anything that could
 * reach the dev server was the operator). The browser signs in with the
 * sign-in link, as the built app does; injection is an explicit opt-in that
 * binds to 127.0.0.1 and warns.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { devProxy, INJECT_ENV } from '../dev-proxy';

const env = {
  PADDOCK_URL: 'http://127.0.0.1:4700',
  PADDOCK_OPERATOR_TOKEN: 'secret-operator-token',
  PADDOCK_DATA_DIR: '/nonexistent',
};

describe('the dev proxy', () => {
  it('adds no credential by default, even with a token in the environment', () => {
    const d = devProxy(env);
    expect(d.proxy).toBeDefined();
    for (const route of Object.values(d.proxy!)) {
      expect(route.headers).toBeUndefined();
      expect(JSON.stringify(route)).not.toContain('secret-operator-token');
      expect(JSON.stringify(route)).not.toMatch(/authorization/i);
    }
    expect(d.warning).toBeUndefined();
    // On the sign-in cookie's host.
    expect(d.server?.host).toBe('127.0.0.1');
  });

  it('only adds the token when opted in, bound to 127.0.0.1, with a warning', () => {
    for (const value of ['0', 'true', 'yes', '']) {
      const d = devProxy({ ...env, [INJECT_ENV]: value });
      for (const route of Object.values(d.proxy!)) expect(route.headers).toBeUndefined();
    }
    const d = devProxy({ ...env, [INJECT_ENV]: '1' });
    expect(d.proxy!['/api']!.headers).toEqual({ Authorization: 'Bearer secret-operator-token' });
    expect(d.server).toEqual({ host: '127.0.0.1', strictPort: true });
    expect(d.warning).toMatch(/operator token/);
  });

  it('is the only place the Vite config builds its proxy from', () => {
    const config = readFileSync(join(import.meta.dirname, '..', 'vite.config.ts'), 'utf8');
    expect(config).toContain('devProxy(process.env)');
    expect(config).not.toMatch(/authorization|bearer|operator-token|PADDOCK_OPERATOR_TOKEN/i);
  });

  it('does nothing without PADDOCK_URL', () => {
    expect(devProxy({ PADDOCK_OPERATOR_TOKEN: 'x', [INJECT_ENV]: '1' })).toEqual({});
  });
});
