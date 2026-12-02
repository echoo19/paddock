import { findRepoRoot } from '@gt3/shared/wasm-sim';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const DEFAULT_PORT = 4700;
export const DEFAULT_HOST = '127.0.0.1';

export interface PathsConfig {
  dataDir: string;
  tracksDir: string;
  rulesetPath: string;
  /** null disables baseline loading. */
  baselinesDir: string | null;
  /** null disables serving the web UI. */
  webDistDir: string | null;
  noiseFloorPath: string;
  tipCatalogPath: string;
}

export interface PathOverrides {
  dataDir?: string;
  tracksDir?: string;
  rulesetPath?: string;
  baselinesDir?: string | null;
  webDistDir?: string | null;
  noiseFloorPath?: string;
  tipCatalogPath?: string;
}

export function repoRoot(): string {
  const here = fileURLToPath(new URL('.', import.meta.url));
  const root = findRepoRoot(here) ?? findRepoRoot(process.cwd());
  if (!root) {
    throw new Error(
      'Could not find the Project: GT3 repo root (the directory with pnpm-workspace.yaml).',
    );
  }
  return root;
}

// Precedence: explicit override, then environment, then default. The data directory defaults to
// ./data under the working directory; the rest default to the repo.
export function resolvePaths(
  overrides: PathOverrides = {},
  env: Record<string, string | undefined> = process.env,
): PathsConfig {
  let root: string | undefined;
  const fromRoot = (...parts: string[]): string => {
    root ??= repoRoot();
    return join(root, ...parts);
  };
  const pick = (override: string | undefined, envName: string, fallback: () => string): string =>
    resolve(override ?? (env[envName] || undefined) ?? fallback());
  const nullable = (
    override: string | null | undefined,
    envName: string,
    fallback: () => string,
  ): string | null => {
    if (override === null) return null;
    return pick(override, envName, fallback);
  };
  return {
    dataDir: pick(overrides.dataDir, 'GT3_DATA_DIR', () => join(process.cwd(), 'data')),
    tracksDir: pick(overrides.tracksDir, 'GT3_TRACKS_DIR', () => fromRoot('tracks')),
    rulesetPath: pick(overrides.rulesetPath, 'GT3_RULESET', () => fromRoot('rules', 'gt3-v1.json')),
    baselinesDir: nullable(overrides.baselinesDir, 'GT3_BASELINES_DIR', () =>
      fromRoot('packages', 'baselines', 'entries'),
    ),
    webDistDir: nullable(overrides.webDistDir, 'GT3_WEB_DIST', () =>
      fromRoot('packages', 'web', 'dist'),
    ),
    noiseFloorPath: pick(overrides.noiseFloorPath, 'GT3_NOISE_FLOOR', defaultNoiseFloorPath),
    tipCatalogPath: pick(overrides.tipCatalogPath, 'GT3_TIP_CATALOG', defaultTipCatalogPath),
  };
}

export function defaultNoiseFloorPath(): string {
  return join(repoRoot(), 'packages', 'server', 'audit', 'noise-floor.json');
}

export function defaultTipCatalogPath(): string {
  return join(repoRoot(), 'packages', 'server', 'briefing', 'tip-catalog.json');
}
