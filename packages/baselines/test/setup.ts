/**
 * Worker threads run the compiled package (src/ is TypeScript), so the tests
 * build it first. The shared package is built too if its output is missing.
 */
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

export default function setup(): void {
  const pkg = join(import.meta.dirname, '..');
  const tsc = join(pkg, 'node_modules', '.bin', 'tsc');
  const shared = join(pkg, '..', 'shared');
  if (!existsSync(join(shared, 'dist', 'wasm-sim.js'))) {
    execFileSync(tsc, ['-p', join(shared, 'tsconfig.build.json')], { stdio: 'inherit' });
  }
  execFileSync(tsc, ['-p', join(pkg, 'tsconfig.build.json')], { stdio: 'inherit' });
}
