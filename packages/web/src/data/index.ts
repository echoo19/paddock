import { FixtureDataSource } from './fixture-source';
import { HttpDataSource } from './http-source';
import type { DataSource } from './types';

export * from './types';
export { FixtureDataSource } from './fixture-source';
export { HttpDataSource } from './http-source';

/**
 * `?fixtures=1` forces fixtures, `?fixtures=0` the server. Otherwise dev uses fixtures (or
 * VITE_GT3_API) and a production build talks to its own origin.
 */
export function chooseDataSource(
  search: string,
  env: { DEV: boolean; VITE_GT3_API?: string; VITE_GT3_PROXY?: string },
): DataSource {
  const param = new URLSearchParams(search).get('fixtures');
  if (param === '1' || param === 'true') {
    const q = new URLSearchParams(search);
    const keys = q.get('keys') === '1';
    // `team_step=<ms>` paces the team session played as if live.
    const step = Number(q.get('team_step'));
    return new FixtureDataSource({
      ...(keys ? { agentKeys: true } : {}),
      ...(Number.isFinite(step) && step > 0 ? { teamStepMs: step } : {}),
    });
  }
  if (param === '0' || param === 'false')
    return new HttpDataSource(env.VITE_GT3_API ? { baseUrl: env.VITE_GT3_API } : {});
  if (env.VITE_GT3_API) return new HttpDataSource({ baseUrl: env.VITE_GT3_API });
  // The dev server proxies /api and /ws (vite.config.ts).
  if (env.VITE_GT3_PROXY) return new HttpDataSource();
  if (env.DEV) return new FixtureDataSource();
  return new HttpDataSource();
}
