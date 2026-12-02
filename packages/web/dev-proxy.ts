import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ProxyOptions, ServerOptions } from 'vite';

/**
 * With GT3_URL set, the dev server proxies /api and /ws to a running server and adds no
 * credential. The sign-in cookie is set for 127.0.0.1 and reaches every port of that host, so
 * open the dev page on 127.0.0.1, not localhost.
 *
 * Adding the operator token would give anything that can reach the dev server operator access,
 * which includes the private brief of a team session. It needs an explicit opt-in.
 */
export interface DevProxy {
  proxy?: Record<string, ProxyOptions>;
  define?: Record<string, string>;
  server?: Pick<ServerOptions, 'host' | 'strictPort'>;
  warning?: string;
}

export const INJECT_ENV = 'GT3_DEV_INJECT_OPERATOR_TOKEN';

export function devProxy(env: Record<string, string | undefined>): DevProxy {
  const target = env.GT3_URL;
  if (!target) return {};
  const define = { 'import.meta.env.VITE_GT3_PROXY': JSON.stringify('1') };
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
  let token = env.GT3_OPERATOR_TOKEN;
  const dir = env.GT3_DATA_DIR;
  if (!token && dir) {
    const file = join(dir, 'operator-token');
    if (existsSync(file)) token = readFileSync(file, 'utf8').trim();
  }
  if (!token) {
    throw new Error(
      `${INJECT_ENV}=1 is set but no operator token was found. Set GT3_DATA_DIR to the data directory Project: GT3 uses (it holds operator-token), or GT3_OPERATOR_TOKEN.`,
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
