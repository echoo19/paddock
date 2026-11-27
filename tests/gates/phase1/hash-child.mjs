// Child process for the gate 1 determinism test: a fresh Node process loads the WASM
// simulator through @paddock/shared's built loadWasmSim(), runs each scripted request read
// from stdin (a JSON array), and prints one line of JSON per request: the replay hash and a
// SHA-256 of the full response text.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { loadWasmSim } from '@paddock/shared/wasm-sim';

const requests = JSON.parse(readFileSync(0, 'utf8'));
const sim = loadWasmSim();
const out = requests.map((request) => {
  const response = sim.runScripted(request);
  return {
    version: sim.version(),
    replay_hash: response.replay_hash,
    response_sha256: createHash('sha256').update(JSON.stringify(response)).digest('hex'),
  };
});
process.stdout.write(`${JSON.stringify(out)}\n`);
