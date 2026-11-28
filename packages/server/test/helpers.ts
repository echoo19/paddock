import { mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import type { Design, ToolError, ToolName, ToolResultMap } from '@gt3/shared';
import { createStubSim } from '@gt3/shared/stub-sim';
import { Gt3, type Gt3Options } from '../src/gt3.js';
import { callTool } from '../src/tools.js';

export const repoRoot = join(import.meta.dirname, '..', '..', '..');
export const fixtures = join(import.meta.dirname, 'fixtures');
export const tracksDir = join(fixtures, 'tracks');
export const baselinesDir = join(fixtures, 'baselines');
export const rulesetPath = join(repoRoot, 'rules', 'gt3-v1.json');

/** A fresh data directory under the worktree's .tmp/, removed by the returned cleanup. */
export function tempDir(label: string): { dir: string; cleanup: () => void } {
  const dir = join(repoRoot, '.tmp', 'server-tests', `${label}-${randomBytes(4).toString('hex')}`);
  mkdirSync(dir, { recursive: true });
  return { dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

/** A decimal number standing alone in text: not part of a longer number on either side. */
const NUMBER_TOKEN = /(?<!\d|\d\.)\d+(?:\.\d+)?(?!\d|\.\d)/g;

/**
 * Every place in `value` that holds the number `n`: a number equal to it, or a string (value or key)
 * with a whole number token equal to it ("128.40" holds 128.4, "1128.4" and "128.45" do not). Returns
 * the paths, so `expect(whereNumber(x, n)).toEqual([])` says exactly where a match was. The value is
 * walked as it serializes, so it covers exactly what JSON output of it would carry.
 */
export function whereNumber(value: unknown, n: number): string[] {
  const inText = (s: string) => [...s.matchAll(NUMBER_TOKEN)].some((m) => Number(m[0]) === n);
  const walk = (v: unknown, path: string): string[] => {
    if (typeof v === 'number') return v === n ? [path] : [];
    if (typeof v === 'string') return inText(v) ? [path] : [];
    if (v === null || typeof v !== 'object') return [];
    return Object.entries(v).flatMap(([k, x]) => [
      ...(inText(k) ? [`${path} key ${JSON.stringify(k)}`] : []),
      ...walk(x, `${path}.${k}`),
    ]);
  };
  const text = JSON.stringify(value);
  return text === undefined ? [] : walk(JSON.parse(text), '$');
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

export function gt3Options(dataDir: string, overrides: Partial<Gt3Options> = {}): Gt3Options {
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

export function openGt3(dataDir: string, overrides: Partial<Gt3Options> = {}): Promise<Gt3> {
  return Gt3.open(gt3Options(dataDir, overrides));
}

/** Calls a tool and returns the result, failing the test with the error if it was refused. */
export async function ok<K extends ToolName>(
  p: Gt3,
  name: K,
  args: unknown,
): Promise<ToolResultMap[K]> {
  const out = await callTool(p, name, args);
  if (!out.ok) throw new Error(`${name} failed: ${out.error.code}: ${out.error.message}`);
  return out.result as ToolResultMap[K];
}

/** Calls a tool that must be refused and returns the error. */
export async function refused(p: Gt3, name: string, args: unknown): Promise<ToolError> {
  const out = await callTool(p, name, args);
  if (out.ok) throw new Error(`${name} was expected to fail but succeeded`);
  return out.error;
}
