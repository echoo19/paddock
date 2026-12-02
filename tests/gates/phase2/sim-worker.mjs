// Answers { id, method, arg } with { id, value, ms } or { id, error: { code, message } }, where
// `method` is a SimEngine method on the WASM build.
import { parentPort } from 'node:worker_threads';
import { loadWasmSim } from '@gt3/shared/wasm-sim';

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
