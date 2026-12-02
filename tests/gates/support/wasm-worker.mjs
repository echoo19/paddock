// Answers { id, fn, request } with { id, envelope, ms } from the WASM build's raw exports.
// `ms` covers only the export call and the parse.
import { createRequire } from 'node:module';
import { parentPort } from 'node:worker_threads';

const require = createRequire(import.meta.url);
const sim = require('../../../crates/sim-wasm/pkg/sim_wasm.js');

parentPort.on('message', (msg) => {
  const text = msg.fn === 'generate_track' ? msg.request : JSON.stringify(msg.request);
  const started = performance.now();
  let envelope;
  try {
    envelope = JSON.parse(sim[msg.fn](text));
  } catch (err) {
    // Exports should never throw; report it if one does.
    envelope = { ok: false, error: { code: 'thrown', message: String(err?.message ?? err) } };
  }
  parentPort.postMessage({ id: msg.id, envelope, ms: performance.now() - started });
});
