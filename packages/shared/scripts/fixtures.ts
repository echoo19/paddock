/**
 * Regenerates packages/web/fixtures/ from the stub simulator.
 * Usage: pnpm fixtures (from the repo root)
 */
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { buildFixtures, fixturesDir, repoRoot } from './fixture-data.js';

const fixtures = buildFixtures();
mkdirSync(fixturesDir, { recursive: true });

// Remove stale .json fixtures that this script no longer produces.
for (const file of readdirSync(fixturesDir)) {
  if (file.endsWith('.json') && !fixtures.has(file)) rmSync(join(fixturesDir, file));
}

let total = 0;
for (const [name, contents] of fixtures) {
  const path = join(fixturesDir, name);
  let current: string | undefined;
  try {
    current = readFileSync(path, 'utf8');
  } catch {
    current = undefined;
  }
  if (current !== contents) writeFileSync(path, contents);
  total += Buffer.byteLength(contents);
  const state = current === contents ? 'unchanged' : 'written';
  console.log(
    `${relative(repoRoot, path)}  ${(Buffer.byteLength(contents) / 1024).toFixed(1)} KiB  ${state}`,
  );
}
console.log(`total ${(total / 1024 / 1024).toFixed(2)} MiB`);
