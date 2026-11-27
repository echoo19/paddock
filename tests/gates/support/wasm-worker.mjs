// Worker thread for QA's measurement scripts and the gate 3 and 4 suites: loads the canonical
// WASM build's raw exports (crates/sim-wasm/pkg, schemas/SIM_API.md) and answers
// { id, fn, request } with { id, envelope, ms }. `fn` is an export name such as `run_race`;
// the request is serialized here, the envelope parsed here, and `ms` covers only the export
// call and the parse.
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
    // SIM_API.md: exports never throw. If one does, say so rather than hide it.
    envelope = { ok: false, error: { code: 'thrown', message: String(err?.message ?? err) } };
  }
  parentPort.postMessage({ id: msg.id, envelope, ms: performance.now() - started });
});
