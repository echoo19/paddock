import type { Track } from '@paddock/shared';

export const repoUrl: URL;
export function readJson<T = unknown>(relative: string): T;
export function publicTracks(): Track[];
export class SimError extends Error {
  code: string;
}
export function defaultWorkers(): number;
export class WasmPool {
  constructor(size?: number);
  readonly size: number;
  /** Calls one raw export of the WASM build with a request object. */
  call<T = unknown>(fn: string, request: unknown): Promise<{ value: T; ms: number }>;
  value<T = unknown>(fn: string, request: unknown): Promise<T>;
  close(): Promise<void>;
}
export function percentile(values: number[], p: number): number;
