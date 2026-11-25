import { findRepoRoot } from '@paddock/shared/wasm-sim';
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
  /** The rationale audit's noise-floor values file. */
  noiseFloorPath: string;
}

export interface PathOverrides {
  dataDir?: string;
  tracksDir?: string;
  rulesetPath?: string;
  baselinesDir?: string | null;
  webDistDir?: string | null;
  noiseFloorPath?: string;
}

/** The repo root, found from this file and then from the working directory. */
export function repoRoot(): string {
  const here = fileURLToPath(new URL('.', import.meta.url));
  const root = findRepoRoot(here) ?? findRepoRoot(process.cwd());
  if (!root) {
    throw new Error(
      'Could not find the Paddock repo root (the directory with pnpm-workspace.yaml).',
    );
  }
  return root;
}

/**
 * Resolves every path. Precedence: explicit override, then environment
 * (PADDOCK_DATA_DIR, PADDOCK_TRACKS_DIR, PADDOCK_RULESET, PADDOCK_BASELINES_DIR,
 * PADDOCK_WEB_DIST, PADDOCK_NOISE_FLOOR), then the default. The data directory defaults to ./data
 * under the working directory; the rest default to the repo.
 */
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
    dataDir: pick(overrides.dataDir, 'PADDOCK_DATA_DIR', () => join(process.cwd(), 'data')),
    tracksDir: pick(overrides.tracksDir, 'PADDOCK_TRACKS_DIR', () => fromRoot('tracks')),
    rulesetPath: pick(overrides.rulesetPath, 'PADDOCK_RULESET', () =>
      fromRoot('rules', 'formula-a-v1.json'),
    ),
    baselinesDir: nullable(overrides.baselinesDir, 'PADDOCK_BASELINES_DIR', () =>
      fromRoot('packages', 'baselines', 'entries'),
    ),
    webDistDir: nullable(overrides.webDistDir, 'PADDOCK_WEB_DIST', () =>
      fromRoot('packages', 'web', 'dist'),
    ),
    noiseFloorPath: pick(overrides.noiseFloorPath, 'PADDOCK_NOISE_FLOOR', defaultNoiseFloorPath),
  };
}

/** packages/server/audit/noise-floor.json in the repo: the floors `paddock audit noise-floor` writes. */
export function defaultNoiseFloorPath(): string {
  return join(repoRoot(), 'packages', 'server', 'audit', 'noise-floor.json');
}
