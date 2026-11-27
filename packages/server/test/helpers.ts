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
export const rulesetPath = join(repoRoot, 'rules', 'paddock-gt-v1.json');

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

export function paddockOptions(
  dataDir: string,
  overrides: Partial<PaddockOptions> = {},
): PaddockOptions {
  return {
    dataDir,
    tracksDir,
    rulesetPath,
    baselinesDir,
    sim: createStubSim(),
    simBackend: 'stub',
    log: () => {},
    gauntlet: { seeds_per_track: 2 },
    ...overrides,
  };
}

export function openPaddock(
  dataDir: string,
  overrides: Partial<PaddockOptions> = {},
): Promise<Paddock> {
  return Paddock.open(paddockOptions(dataDir, overrides));
}

/** Calls a tool and returns the result, failing the test with the error if it was refused. */
export async function ok<K extends ToolName>(
  p: Paddock,
  name: K,
  args: unknown,
): Promise<ToolResultMap[K]> {
  const out = await callTool(p, name, args);
  if (!out.ok) throw new Error(`${name} failed: ${out.error.code}: ${out.error.message}`);
  return out.result as ToolResultMap[K];
}

/** Calls a tool that must be refused and returns the error. */
export async function refused(p: Paddock, name: string, args: unknown): Promise<ToolError> {
  const out = await callTool(p, name, args);
  if (out.ok) throw new Error(`${name} was expected to fail but succeeded`);
  return out.error;
}
