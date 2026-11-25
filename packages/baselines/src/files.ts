/**
 * Where the committed balance outputs live, and the commands that regenerate them.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { BalanceData } from './balance.js';
import { buildEntries, entryText, ROLES } from './entries.js';
import { repoRoot } from './protocol.js';

export function pkgDir(): string {
  return join(repoRoot(), 'packages', 'baselines');
}

export const DATA_PATH = (): string => join(pkgDir(), 'data', 'balance.json');
export const ENTRIES_DIR = (): string => join(pkgDir(), 'entries');

export function readData(path: string = DATA_PATH()): BalanceData {
  return JSON.parse(readFileSync(path, 'utf8')) as BalanceData;
}

export function entryFileName(role: string): string {
  return `${role.replace('_', '-')}.json`;
}

/**
 * Writes the four entry files, formatted by the repo's Prettier so `pnpm format:check` accepts
 * them as they are written. Prettier is the workspace root's formatter; it changes layout only.
 */
export async function writeEntries(data: BalanceData, dir: string = ENTRIES_DIR()): Promise<void> {
  mkdirSync(dir, { recursive: true });
  const entries = buildEntries(data);
  const prettier = (await import('prettier')) as {
    format(text: string, opts: Record<string, unknown>): Promise<string>;
    resolveConfig(path: string): Promise<Record<string, unknown> | null>;
  };
  for (const role of ROLES) {
    const path = join(dir, entryFileName(role));
    const config = (await prettier.resolveConfig(path)) ?? {};
    writeFileSync(
      path,
      await prettier.format(entryText(entries[role]), { ...config, filepath: path }),
    );
  }
}

/** The exact commands behind every committed number, from the repo root. */
export const REPRODUCE = [
  'source scripts/env.sh',
  'scripts/build-wasm.sh && pnpm build',
  '# every heavy search (unlimited searches, 20-run search, random sample, sweep, wear, archetypes)',
  'caffeinate -i node packages/baselines/dist/cli.js balance --workers 4',
  '# the four baseline entry files and this report, from packages/baselines/data/balance.json',
  'node packages/baselines/dist/cli.js entries',
  '# the tip basis (per track and parameter: best value, cost of other values), from balance.json',
  'caffeinate -i node packages/baselines/dist/cli.js tips --workers 4',
  'node packages/baselines/dist/cli.js report',
];
