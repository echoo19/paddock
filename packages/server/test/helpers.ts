import { mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import type { Design, ToolError, ToolName, ToolResultMap } from '@paddock/shared';
import { createStubSim } from '@paddock/shared/stub-sim';
import { Paddock, type PaddockOptions } from '../src/paddock.js';
import { callTool } from '../src/tools.js';

export const repoRoot = join(import.meta.dirname, '..', '..', '..');
export const fixtures = join(import.meta.dirname, 'fixtures');
export const tracksDir = join(fixtures, 'tracks');
export const baselinesDir = join(fixtures, 'baselines');
export const rulesetPath = join(repoRoot, 'rules', 'formula-a-v1.json');

/** A fresh data directory under the worktree's .tmp/, removed by the returned cleanup. */
export function tempDir(label: string): { dir: string; cleanup: () => void } {
  const dir = join(repoRoot, '.tmp', 'server-tests', `${label}-${randomBytes(4).toString('hex')}`);
  mkdirSync(dir, { recursive: true });
  return { dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

export function readJson<T>(path: string): T {
  return JSON.parse(readFileSync(path, 'utf8')) as T;
}

export const referenceDesign = readJson<Design>(
  join(repoRoot, 'schemas', 'examples', 'design.reference.json'),
);
export const minimalDesign = readJson<Design>(
  join(repoRoot, 'schemas', 'examples', 'design.minimal.json'),
);

export function openPaddock(dataDir: string, overrides: Partial<PaddockOptions> = {}): Paddock {
  return Paddock.open({
    dataDir,
    tracksDir,
    rulesetPath,
    baselinesDir,
    sim: createStubSim(),
    simBackend: 'stub',
    log: () => {},
    gauntlet: { seeds_per_track: 2 },
    ...overrides,
  });
}

/** Calls a tool and returns the result, failing the test with the error if it was refused. */
export function ok<K extends ToolName>(p: Paddock, name: K, args: unknown): ToolResultMap[K] {
  const out = callTool(p, name, args);
  if (!out.ok) throw new Error(`${name} failed: ${out.error.code}: ${out.error.message}`);
  return out.result as ToolResultMap[K];
}

/** Calls a tool that must be refused and returns the error. */
export function refused(p: Paddock, name: string, args: unknown): ToolError {
  const out = callTool(p, name, args);
  if (out.ok) throw new Error(`${name} was expected to fail but succeeded`);
  return out.error;
}
