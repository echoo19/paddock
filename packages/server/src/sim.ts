import type { SimEngine } from '@paddock/shared';
import { createStubSim } from '@paddock/shared/stub-sim';
import { loadWasmSim, resolveSimPkgDir } from '@paddock/shared/wasm-sim';
import { existsSync } from 'node:fs';
import type { SimSpec } from './sim-spec.js';

export type SimBackend = 'wasm' | 'stub';

export const SIM_BACKEND_ENV = 'PADDOCK_SIM';

/** Reads PADDOCK_SIM (`wasm` or `stub`). Defaults to the real WASM simulator. */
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
  /** Set when the backend was not the one asked for. */
  warning?: string;
}

/**
 * Picks the simulator. An explicit choice (argument or PADDOCK_SIM) is obeyed
 * and fails loudly if unavailable. With no choice, the WASM build is used when
 * it exists; otherwise the stub, with a warning, so a fresh checkout still runs.
 */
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
      `The WASM simulator is not built (looked in ${pkgDir}), so Paddock is using the stub ` +
      `simulator. Results carry sim_version 0.0.0-stub. Build it with scripts/build-wasm.sh.`,
  };
}

export interface ResolvedSimSpec {
  spec: SimSpec;
  backend: SimBackend;
  warning?: string;
}

/**
 * Like resolveSim, but returns a spec that the main thread and each worker can
 * load. Same rules: an explicit choice is obeyed; otherwise WASM if built, else
 * the stub with a warning.
 */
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
      `The WASM simulator is not built (looked in ${pkgDir}), so Paddock is using the stub ` +
      `simulator. Results carry sim_version 0.0.0-stub. Build it with scripts/build-wasm.sh.`,
  };
}
