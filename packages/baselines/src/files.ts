/**
 * Where the committed balance outputs live, and the commands that regenerate them.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { SimEngine } from '@gt3/shared';
import type { BalanceData } from './balance.js';
import { buildEntries, entryText, ROLES } from './entries.js';
import { contentHash, loadProtocolTracks, loadRuleset, repoRoot } from './protocol.js';
import { balanceReport } from './report.js';
import type { RoleStudy } from './roles.js';
import type { TipBasis } from './tips.js';

export function pkgDir(): string {
  return join(repoRoot(), 'packages', 'baselines');
}

export const DATA_PATH = (): string => join(pkgDir(), 'data', 'balance.json');
export const ROLES_PATH = (): string => join(pkgDir(), 'data', 'roles.json');
export const TIPS_PATH = (): string => join(pkgDir(), 'data', 'tip-basis.json');
export const START_RULESET_PATH = (): string => join(pkgDir(), 'data', 'gt3-v1.start.json');
export const REPORT_PATH = (): string => join(repoRoot(), 'artifacts', 'balance-report.md');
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

/** Writes a JSON file formatted by the repo's Prettier, so `pnpm format:check` accepts it as written. */
export async function writeJsonFormatted(path: string, value: unknown): Promise<void> {
  const prettier = (await import('prettier')) as {
    format(text: string, opts: Record<string, unknown>): Promise<string>;
    resolveConfig(path: string): Promise<Record<string, unknown> | null>;
  };
  const config = (await prettier.resolveConfig(path)) ?? {};
  writeFileSync(path, await prettier.format(JSON.stringify(value), { ...config, filepath: path }));
}

/** The exact commands behind every committed number, from the repo root. */
export const REPRODUCE = [
  'source scripts/env.sh',
  'scripts/build-wasm.sh && pnpm build',
  '# every heavy search (unlimited searches, 20-run search, random sample, sweep, wear, archetypes)',
  'caffeinate -i node packages/baselines/dist/cli.js balance --workers 4',
  '# the four baseline entry files and this report, from packages/baselines/data/balance.json',
  'node packages/baselines/dist/cli.js entries',
  '# what each seat of a four-agent team controls, from the public winner in balance.json',
  'node packages/baselines/dist/cli.js roles --workers 4',
  'node packages/baselines/dist/cli.js report',
];

/**
 * The report from the committed files: the balance data, the shipped and starting rulesets, and
 * the tip basis and seat study where they exist.
 */
export function reportFromRepo(
  sim: SimEngine,
  paths: { data?: string; ruleset?: string } = {},
): string {
  const rs = loadRuleset(paths.ruleset);
  const readJson = <T>(path: string): T | undefined =>
    existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')) as T) : undefined;
  const study = readJson<RoleStudy>(ROLES_PATH());
  const tips = readJson<TipBasis>(TIPS_PATH());
  return balanceReport({
    data: readData(paths.data),
    rs,
    start: loadRuleset(START_RULESET_PATH()),
    commands: REPRODUCE,
    current: { simVersion: sim.version(), rulesetHash: contentHash(rs) },
    ...(tips ? { tips } : {}),
    ...(study ? { roles: { study, pub: loadProtocolTracks(sim).filter((t) => !t.heldOut) } } : {}),
  });
}
