/**
 * Worker thread entry: loads its own WASM simulator and runs time trials sent
 * by the evaluator. The ruleset and the tracks arrive once in workerData.
 */
import { parentPort, workerData } from 'node:worker_threads';
import type { Design, Ruleset, Track } from '@paddock/shared';
import { loadWasmSim } from '@paddock/shared/wasm-sim';
import { runOnce } from './run.js';

interface Init {
  ruleset: Ruleset;
  tracks: Record<string, Track>;
}

export interface WorkerTask {
  id: number;
  design: Design;
  trackHash: string;
  laps: number;
  seed: number;
}

const init = workerData as Init;
const sim = loadWasmSim();
const port = parentPort;
if (!port) throw new Error('worker.ts must run in a worker thread');

port.on('message', (task: WorkerTask) => {
  try {
    const track = init.tracks[task.trackHash];
    if (!track) throw new Error(`unknown track ${task.trackHash}`);
    const result = runOnce(sim, task.design, init.ruleset, track, task.laps, task.seed);
    port.postMessage({ id: task.id, result });
  } catch (err) {
    port.postMessage({ id: task.id, error: err instanceof Error ? err.message : String(err) });
  }
});
port.postMessage({ ready: true, version: sim.version() });
