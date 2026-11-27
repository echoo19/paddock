// Worker thread for the gate 2 WASM suites: loads the canonical WASM simulator through
// @paddock/shared's built loadWasmSim() and answers { id, method, arg } messages with
// { id, value, ms } or { id, error: { code, message } }. `method` is a SimEngine method name.
import { parentPort } from 'node:worker_threads';
import { loadWasmSim } from '@paddock/shared/wasm-sim';

const sim = loadWasmSim();

parentPort.on('message', (msg) => {
  const started = performance.now();
  try {
    const value = sim[msg.method](msg.arg);
    parentPort.postMessage({ id: msg.id, value, ms: performance.now() - started });
  } catch (err) {
    parentPort.postMessage({
      id: msg.id,
      error: { code: err?.code ?? 'thrown', message: String(err?.message ?? err) },
      ms: performance.now() - started,
    });
  }
});
