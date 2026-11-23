/**
 * @paddock/server: the only place results are computed. Skeleton for now: it
 * picks the simulator backend. HTTP, WebSocket, MCP, and storage come later.
 */
import type { SimEngine } from '@paddock/shared';
import { createStubSim } from '@paddock/shared/stub-sim';
import { loadWasmSim } from '@paddock/shared/wasm-sim';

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
