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

export function writeEntries(data: BalanceData, dir: string = ENTRIES_DIR()): void {
  mkdirSync(dir, { recursive: true });
  const entries = buildEntries(data);
  for (const role of ROLES) writeFileSync(join(dir, entryFileName(role)), entryText(entries[role]));
}

/** The exact commands behind every committed number, from the repo root. */
export const REPRODUCE = [
  'source scripts/env.sh',
  'scripts/build-wasm.sh && pnpm build',
  '# every heavy search (unlimited searches, 20-run search, random sample, sweep, wear, archetypes)',
  'caffeinate -i node packages/baselines/dist/cli.js balance --workers 5',
  '# the four baseline entry files and this report, from packages/baselines/data/balance.json',
  'node packages/baselines/dist/cli.js entries',
  'node packages/baselines/dist/cli.js report',
];
