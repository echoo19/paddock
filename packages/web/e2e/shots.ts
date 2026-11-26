/**
 * Where the browser suites write their screenshots. The tracked captures under
 * artifacts/screens/ are rewritten only when asked, so a run of ./check.sh
 * leaves the tree clean:
 *
 *   PADDOCK_SCREENS=1 pnpm --filter @paddock/web e2e
 *
 * Without it they go to .tmp/web-screens/ (ignored), where a failing run can
 * still be looked at.
 */
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

const repo = join(import.meta.dirname, '..', '..', '..');

export const refreshScreens = process.env.PADDOCK_SCREENS === '1';

export function shotsDir(sub: string): string {
  const dir = refreshScreens
    ? join(repo, 'artifacts', 'screens', sub)
    : join(repo, '.tmp', 'web-screens', sub);
  mkdirSync(dir, { recursive: true });
  return dir;
}
