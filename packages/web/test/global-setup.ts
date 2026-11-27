import { execFileSync } from 'node:child_process';
import { join } from 'node:path';

/** Generates the per-test-run fixture data the fixture data source reads (scripts/fixture-data.ts). */
export default function setup(): void {
  const root = join(import.meta.dirname, '..');
  execFileSync(
    join(root, 'node_modules', '.bin', 'tsx'),
    ['--conditions=@gt3/source', 'scripts/fixture-runs.ts'],
    {
      cwd: root,
      stdio: 'inherit',
    },
  );
}
