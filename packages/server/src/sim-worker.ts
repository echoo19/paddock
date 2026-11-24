/**
 * Worker thread entry: loads its own SimEngine from the spec in workerData and
 * runs tasks posted by the pool, one at a time.
 */
import { parentPort, workerData } from 'node:worker_threads';
import { SimError, type SimEngine } from '@paddock/shared';
import { loadEngine, type SimSpec } from './sim-spec.js';
import { runTask, type SimTask } from './sim-tasks.js';

interface Request {
  id: number;
  task: SimTask;
}

const port = parentPort;
if (!port) throw new Error('sim-worker must run in a worker thread');

const { spec } = workerData as { spec: SimSpec };
let engine: Promise<SimEngine> | undefined;

port.on('message', (msg: Request) => {
  engine ??= loadEngine(spec);
  engine
    .then((sim) => {
      const value = runTask(sim, msg.task);
      port.postMessage({ id: msg.id, ok: true, value });
    })
    .catch((err: unknown) => {
      const error =
        err instanceof SimError
          ? { kind: 'sim', code: err.code, message: err.message }
          : { kind: 'other', message: err instanceof Error ? err.message : String(err) };
      port.postMessage({ id: msg.id, ok: false, error });
    });
});
