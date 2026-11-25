import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ProxyOptions, ServerOptions } from 'vite';

/**
 * Developing against a running Paddock instead of fixtures:
 *
 *   paddock start --allow-origin http://127.0.0.1:5173
 *   PADDOCK_URL=http://127.0.0.1:4700 pnpm --filter @paddock/web dev
 *   paddock open        # prints a one-time sign-in link; open it in the browser
 *
 * then open http://127.0.0.1:5173. The proxy forwards /api and /ws to Paddock
 * and adds nothing: the browser signs in the way the built app does. The
 * sign-in link sets the operator cookie for the host 127.0.0.1, and a cookie
 * is sent to every port of its host, so the dev page on 127.0.0.1:5173
 * carries it through the proxy. Open the dev page on 127.0.0.1, not
 * localhost, which is a different cookie jar.
 *
 * The proxy never adds the operator token on its own: anything that can reach
 * the dev server would get operator access with no credential, and operator
 * routes hold which seat of a team session has the private brief. A workflow
 * that truly needs it (a headless script against the dev server) can opt in
 * with PADDOCK_DEV_INJECT_OPERATOR_TOKEN=1, which binds the dev server to
 * 127.0.0.1 only and prints a warning. The token is then read from
 * PADDOCK_OPERATOR_TOKEN, or `<PADDOCK_DATA_DIR>/operator-token`.
 */
export interface DevProxy {
  proxy?: Record<string, ProxyOptions>;
  define?: Record<string, string>;
  server?: Pick<ServerOptions, 'host' | 'strictPort'>;
  /** Printed when the dev server starts with the token injected. */
  warning?: string;
}

/** The opt-in variable, and the only way the dev proxy ever adds the operator token. */
export const INJECT_ENV = 'PADDOCK_DEV_INJECT_OPERATOR_TOKEN';

export function devProxy(env: Record<string, string | undefined>): DevProxy {
  const target = env.PADDOCK_URL;
  if (!target) return {};
  const define = { 'import.meta.env.VITE_PADDOCK_PROXY': JSON.stringify('1') };
  // The dev page and the proxy share one host, so the sign-in cookie reaches it.
  const server = { host: '127.0.0.1', strictPort: true };
  if (env[INJECT_ENV] !== '1') {
    return {
      proxy: {
        '/api': { target, changeOrigin: true },
        '/ws': { target, changeOrigin: true, ws: true },
      },
      define,
      server,
    };
  }
  let token = env.PADDOCK_OPERATOR_TOKEN;
  const dir = env.PADDOCK_DATA_DIR;
  if (!token && dir) {
    const file = join(dir, 'operator-token');
    if (existsSync(file)) token = readFileSync(file, 'utf8').trim();
  }
  if (!token) {
    throw new Error(
      `${INJECT_ENV}=1 is set but no operator token was found. Set PADDOCK_DATA_DIR to the data directory Paddock uses (it holds operator-token), or PADDOCK_OPERATOR_TOKEN.`,
    );
  }
  const headers = { Authorization: `Bearer ${token}` };
  return {
    proxy: {
      '/api': { target, changeOrigin: true, headers },
      '/ws': { target, changeOrigin: true, ws: true, headers },
    },
    define,
    server,
    warning: `${INJECT_ENV}=1: the dev server adds the operator token to every /api and /ws request. Anything on this machine that can reach http://127.0.0.1 on the dev port has operator access, including the private brief of a team session. Leave it off unless you need it.`,
  };
}
