/**
 * loadWasmSim(): the real simulator, loaded from the wasm-bindgen `nodejs`
 * package that scripts/build-wasm.sh writes to crates/sim-wasm/pkg. Node only.
 *
 * The pkg directory is found in this order:
 *   1. options.pkgDir
 *   2. the GT3_SIM_PKG environment variable (absolute, or relative to the cwd)
 *   3. crates/sim-wasm/pkg under the repo root, found by walking up from this
 *      file and then from the cwd to the directory holding pnpm-workspace.yaml
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type {
  RaceRequest,
  RaceResponse,
  RaceStatusResponse,
  ScriptedRequest,
  ScriptedResponse,
  SimEngine,
  TheoreticalLapRequest,
  TheoreticalLapResponse,
  TimeTrialRequest,
  TimeTrialResponse,
} from './sim-api.js';
import { SimError, isSimErrorCode } from './sim-api.js';
import type { Ruleset, Track, TrackGeometry, ValidationResult } from './generated/types.js';

export const SIM_PKG_ENV = 'GT3_SIM_PKG';
const PKG_RELATIVE = join('crates', 'sim-wasm', 'pkg');

/** The functions wasm-bindgen exports (schemas/SIM_API.md). */
export interface SimWasmExports {
  sim_version(): string;
  validate_design(designJson: string, rulesetJson: string): string;
  track_geometry(trackJson: string): string;
  generate_track(seed: number): string;
  theoretical_lap(requestJson: string): string;
  run_time_trial(requestJson: string): string;
  run_race(requestJson: string): string;
  /** Test and debugging export. Optional so older simulator builds still load. */
  run_scripted?: (requestJson: string) => string;
}

export interface LoadWasmSimOptions {
  /** Directory containing the wasm-bindgen output. Overrides GT3_SIM_PKG. */
  pkgDir?: string;
}

/** Thrown when the simulator package has not been built. */
export class WasmSimNotBuiltError extends Error {
  readonly pkgDir: string;
  constructor(pkgDir: string, detail: string) {
    super(
      `The WASM simulator is not built (${detail}).\n` +
        `Looked in: ${pkgDir}\n` +
        `Build it from the repo root with:  source scripts/env.sh && scripts/build-wasm.sh\n` +
        `(or set ${SIM_PKG_ENV} to a directory that holds a wasm-bindgen nodejs build).`,
    );
    this.name = 'WasmSimNotBuiltError';
    this.pkgDir = pkgDir;
  }
}

/** Walks up from `start` to the directory that holds pnpm-workspace.yaml. */
export function findRepoRoot(start: string): string | undefined {
  let dir = resolve(start);
  for (;;) {
    if (existsSync(join(dir, 'pnpm-workspace.yaml'))) return dir;
    const parent = dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}

/** Where loadWasmSim will look, without loading anything. */
export function resolveSimPkgDir(options: LoadWasmSimOptions = {}): string {
  if (options.pkgDir) return resolve(options.pkgDir);
  const fromEnv = process.env[SIM_PKG_ENV];
  if (fromEnv) return resolve(fromEnv);
  const here = dirname(fileURLToPath(import.meta.url));
  const root = findRepoRoot(here) ?? findRepoRoot(process.cwd());
  return root ? join(root, PKG_RELATIVE) : resolve(PKG_RELATIVE);
}

function entryFile(pkgDir: string): string {
  if (!existsSync(pkgDir)) throw new WasmSimNotBuiltError(pkgDir, 'directory missing');
  const manifest = join(pkgDir, 'package.json');
  if (existsSync(manifest)) {
    const main = (JSON.parse(readFileSync(manifest, 'utf8')) as { main?: unknown }).main;
    if (typeof main === 'string') {
      const file = join(pkgDir, main);
      if (existsSync(file)) return file;
      throw new WasmSimNotBuiltError(pkgDir, `package.json main "${main}" is missing`);
    }
  }
  const preferred = join(pkgDir, 'sim_wasm.js');
  if (existsSync(preferred)) return preferred;
  const candidates = readdirSync(pkgDir)
    .filter((f) => f.endsWith('.js') && !f.endsWith('_bg.js'))
    .sort();
  const first = candidates[0];
  if (!first) throw new WasmSimNotBuiltError(pkgDir, 'no JavaScript entry file');
  return join(pkgDir, first);
}

const exportNames: (keyof SimWasmExports)[] = [
  'sim_version',
  'validate_design',
  'track_geometry',
  'generate_track',
  'theoretical_lap',
  'run_time_trial',
  'run_race',
];

/** Parses an envelope and returns its value, or throws SimError with its code. */
export function unwrapEnvelope<T>(raw: string, call: string): T {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new SimError('internal', `${call} returned invalid JSON: ${raw.slice(0, 120)}`);
  }
  if (typeof parsed === 'object' && parsed !== null && 'ok' in parsed) {
    const env = parsed as { ok: unknown; value?: unknown; error?: unknown };
    if (env.ok === true && 'value' in env) return env.value as T;
    if (env.ok === false && typeof env.error === 'object' && env.error !== null) {
      const { code, message } = env.error as { code?: unknown; message?: unknown };
      const text = typeof message === 'string' ? message : 'no message';
      if (isSimErrorCode(code)) throw new SimError(code, text);
      throw new SimError('internal', `${call} failed with unknown code ${String(code)}: ${text}`);
    }
  }
  throw new SimError('internal', `${call} returned a malformed envelope: ${raw.slice(0, 120)}`);
}

/** Wraps raw wasm-bindgen exports in the typed SimEngine interface. */
export function wrapSimExports(mod: SimWasmExports): SimEngine {
  const call = <T>(name: keyof SimWasmExports, run: () => string): T => {
    let raw: string;
    try {
      raw = run();
    } catch (err) {
      throw new SimError(
        'internal',
        `${name} threw across the WASM boundary: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    return unwrapEnvelope<T>(raw, name);
  };
  const json = (value: unknown): string => JSON.stringify(value) ?? 'null';
  return {
    version: () => mod.sim_version(),
    validateDesign: (design: unknown, ruleset: Ruleset) =>
      call<ValidationResult>('validate_design', () =>
        mod.validate_design(json(design), json(ruleset)),
      ),
    trackGeometry: (track: Track) =>
      call<TrackGeometry>('track_geometry', () => mod.track_geometry(json(track))),
    generateTrack: (seed: number) => {
      if (!Number.isInteger(seed) || seed < 0 || seed > 4294967295) {
        throw new SimError(
          'invalid_request',
          `seed must be an integer from 0 to 4294967295, got ${seed}.`,
        );
      }
      return call<Track>('generate_track', () => mod.generate_track(seed));
    },
    theoreticalLap: (req: TheoreticalLapRequest) =>
      call<TheoreticalLapResponse>('theoretical_lap', () => mod.theoretical_lap(json(req))),
    runTimeTrial: (req: TimeTrialRequest) =>
      call<TimeTrialResponse>('run_time_trial', () => mod.run_time_trial(json(req))),
    // With stop_at_s the same export answers `{ status }` instead of a result.
    runRace: ((req: RaceRequest) =>
      call<RaceResponse | RaceStatusResponse>('run_race', () =>
        mod.run_race(json(req)),
      )) as SimEngine['runRace'],
    runScripted: (req: ScriptedRequest) => {
      const runScripted = mod.run_scripted;
      if (typeof runScripted !== 'function') {
        throw new SimError(
          'not_implemented',
          'This simulator build has no run_scripted export. Rebuild it with scripts/build-wasm.sh.',
        );
      }
      return call<ScriptedResponse>('run_scripted', () => runScripted(json(req)));
    },
  };
}

/** Loads the WASM simulator synchronously. Throws WasmSimNotBuiltError if the pkg is missing. */
export function loadWasmSim(options: LoadWasmSimOptions = {}): SimEngine {
  const pkgDir = resolveSimPkgDir(options);
  const file = entryFile(pkgDir);
  const require = createRequire(import.meta.url);
  let mod: Partial<SimWasmExports>;
  try {
    mod = require(file) as Partial<SimWasmExports>;
  } catch (err) {
    throw new WasmSimNotBuiltError(
      pkgDir,
      `loading ${file} failed: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  const missing = exportNames.filter((name) => typeof mod[name] !== 'function');
  if (missing.length) {
    throw new WasmSimNotBuiltError(pkgDir, `missing exports: ${missing.join(', ')}`);
  }
  return wrapSimExports(mod as SimWasmExports);
}
