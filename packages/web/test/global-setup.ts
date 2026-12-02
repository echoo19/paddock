import { execFileSync } from 'node:child_process';
import { join } from 'node:path';

export default function setup(): void {
  const root = join(import.meta.dirname, '..');
  // tsx's own entry run by this Node: `.bin/tsx` is a shell script, which Windows cannot exec.
  execFileSync(
    process.execPath,
    [
      join(root, 'node_modules', 'tsx', 'dist', 'cli.mjs'),
      '--conditions=@gt3/source',
      'scripts/fixture-runs.ts',
    ],
    {
      cwd: root,
      stdio: 'inherit',
    },
  );
}
