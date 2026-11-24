import { FixtureDataSource } from './fixture-source';
import { HttpDataSource } from './http-source';
import type { DataSource } from './types';

export * from './types';
export { FixtureDataSource } from './fixture-source';
export { HttpDataSource } from './http-source';

/**
 * Which data source the app uses:
 * - `?fixtures=1` forces fixtures, `?fixtures=0` forces the server
 * - otherwise the Vite dev server uses fixtures (set VITE_PADDOCK_API to a
 *   server origin to develop against a running server), and a production
 *   build served by the Paddock server talks to its own origin
 */
export function chooseDataSource(
  search: string,
  env: { DEV: boolean; VITE_PADDOCK_API?: string; VITE_PADDOCK_PROXY?: string },
): DataSource {
  const param = new URLSearchParams(search).get('fixtures');
  if (param === '1' || param === 'true') {
    // `keys=1`: a fixture server that needs agent keys, as one reachable beyond loopback.
    const keys = new URLSearchParams(search).get('keys') === '1';
    return new FixtureDataSource(keys ? { agentKeys: true } : {});
  }
  if (param === '0' || param === 'false')
    return new HttpDataSource(env.VITE_PADDOCK_API ? { baseUrl: env.VITE_PADDOCK_API } : {});
  if (env.VITE_PADDOCK_API) return new HttpDataSource({ baseUrl: env.VITE_PADDOCK_API });
  // The dev server proxies /api and /ws to a running Paddock (see vite.config.ts).
  if (env.VITE_PADDOCK_PROXY) return new HttpDataSource();
  if (env.DEV) return new FixtureDataSource();
  return new HttpDataSource();
}
