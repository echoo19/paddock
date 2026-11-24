/**
 * How to build a SimEngine, as plain data, so a worker thread can build its
 * own copy. The main thread and every worker load the same spec.
 */
import type { SimEngine } from '@paddock/shared';
import { createStubSim } from '@paddock/shared/stub-sim';
import { loadWasmSim } from '@paddock/shared/wasm-sim';

export type SimSpec =
  | { kind: 'stub' }
  | { kind: 'wasm'; pkgDir?: string }
  /** A module that exports a factory returning a SimEngine. Used by tests for simulator doubles. */
  | { kind: 'module'; url: string; exportName?: string };

export async function loadEngine(spec: SimSpec): Promise<SimEngine> {
  switch (spec.kind) {
    case 'stub':
      return createStubSim();
    case 'wasm':
      return loadWasmSim(spec.pkgDir ? { pkgDir: spec.pkgDir } : {});
    case 'module': {
      const mod = (await import(spec.url)) as Record<string, unknown>;
      const factory = mod[spec.exportName ?? 'default'];
      if (typeof factory !== 'function') {
        throw new Error(
          `${spec.url} does not export a SimEngine factory "${spec.exportName ?? 'default'}"`,
        );
      }
      return (await (factory as () => SimEngine | Promise<SimEngine>)()) as SimEngine;
    }
  }
}

export function specLabel(spec: SimSpec): string {
  return spec.kind === 'module' ? 'module' : spec.kind;
}
