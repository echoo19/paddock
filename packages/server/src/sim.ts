import type { SimEngine } from '@gt3/shared';
import { createStubSim } from '@gt3/shared/stub-sim';
import { loadWasmSim, resolveSimPkgDir } from '@gt3/shared/wasm-sim';
import { existsSync } from 'node:fs';
import type { SimSpec } from './sim-spec.js';

export type SimBackend = 'wasm' | 'stub';

export const SIM_BACKEND_ENV = 'GT3_SIM';

/** Reads GT3_SIM (`wasm` or `stub`). Defaults to the real WASM simulator. */
export function simBackendFromEnv(
  env: Record<string, string | undefined> = process.env,
): SimBackend {
  const value = env[SIM_BACKEND_ENV];
  if (value === undefined || value === '') return 'wasm';
  if (value === 'wasm' || value === 'stub') return value;
  throw new Error(`${SIM_BACKEND_ENV} must be "wasm" or "stub", got "${value}"`);
}

export function createSim(backend: SimBackend): SimEngine {
  return backend === 'stub' ? createStubSim() : loadWasmSim();
}

export interface ResolvedSim {
  sim: SimEngine;
  backend: SimBackend;
  warning?: string;
}

// An explicit choice (argument or GT3_SIM) fails loudly if unavailable. With no choice: WASM if
// built, else the stub with a warning, so a fresh checkout still runs.
export function resolveSim(
  explicit?: SimBackend,
  env: Record<string, string | undefined> = process.env,
): ResolvedSim {
  const fromEnv = env[SIM_BACKEND_ENV];
  if (explicit) return { sim: createSim(explicit), backend: explicit };
  if (fromEnv !== undefined && fromEnv !== '') {
    const backend = simBackendFromEnv(env);
    return { sim: createSim(backend), backend };
  }
  const pkgDir = resolveSimPkgDir();
  if (existsSync(pkgDir)) return { sim: loadWasmSim(), backend: 'wasm' };
  return {
    sim: createStubSim(),
    backend: 'stub',
    warning:
      `The WASM simulator is not built (looked in ${pkgDir}), so Project: GT3 is using the stub ` +
      `simulator. Results carry sim_version 0.0.0-stub. Build it with scripts/build-wasm.sh.`,
  };
}

export interface ResolvedSimSpec {
  spec: SimSpec;
  backend: SimBackend;
  warning?: string;
}

export function resolveSimSpec(
  explicit?: SimBackend,
  env: Record<string, string | undefined> = process.env,
): ResolvedSimSpec {
  const fromEnv = env[SIM_BACKEND_ENV];
  if (explicit) return { spec: { kind: explicit }, backend: explicit };
  if (fromEnv !== undefined && fromEnv !== '') {
    const backend = simBackendFromEnv(env);
    return { spec: { kind: backend }, backend };
  }
  const pkgDir = resolveSimPkgDir();
  if (existsSync(pkgDir)) return { spec: { kind: 'wasm', pkgDir }, backend: 'wasm' };
  return {
    spec: { kind: 'stub' },
    backend: 'stub',
    warning:
      `The WASM simulator is not built (looked in ${pkgDir}), so Project: GT3 is using the stub ` +
      `simulator. Results carry sim_version 0.0.0-stub. Build it with scripts/build-wasm.sh.`,
  };
}
