// Worker threads run the compiled package, so build it (and shared, if missing) first. tsc runs
// as TypeScript's JS entry: on Windows node_modules/.bin holds only shims execFileSync cannot start.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

function tscEntry(): string {
  const require = createRequire(import.meta.url);
  const manifest = require.resolve('typescript/package.json');
  const { bin } = JSON.parse(readFileSync(manifest, 'utf8')) as { bin: { tsc: string } };
  return join(dirname(manifest), bin.tsc);
}

export default function setup(): void {
  const pkg = join(import.meta.dirname, '..');
  const tsc = tscEntry();
  const run = (project: string): void => {
    execFileSync(process.execPath, [tsc, '-p', project], { stdio: 'inherit' });
  };
  const shared = join(pkg, '..', 'shared');
  if (!existsSync(join(shared, 'dist', 'wasm-sim.js'))) {
    run(join(shared, 'tsconfig.build.json'));
  }
  run(join(pkg, 'tsconfig.build.json'));
}
