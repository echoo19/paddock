/** Screenshots go to artifacts/screens/ with GT3_SCREENS=1, otherwise to .tmp/web-screens/. */
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

const repo = join(import.meta.dirname, '..', '..', '..');

export const refreshScreens = process.env.GT3_SCREENS === '1';

export function shotsDir(sub: string): string {
  const dir = refreshScreens
    ? join(repo, 'artifacts', 'screens', sub)
    : join(repo, '.tmp', 'web-screens', sub);
  mkdirSync(dir, { recursive: true });
  return dir;
}
