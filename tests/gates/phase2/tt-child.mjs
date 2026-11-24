// Child process for the gate 2 determinism test: a fresh Node process loads the raw
// wasm-bindgen module from crates/sim-wasm/pkg, runs each time-trial request read from stdin
// (a JSON array of request objects), and prints one JSON line: for each request, the SHA-256 of
// the exact response bytes and the replay hash from it.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';

const repoRoot = join(import.meta.dirname, '..', '..', '..');
const require = createRequire(import.meta.url);
const wasm = require(join(repoRoot, 'crates', 'sim-wasm', 'pkg', 'sim_wasm.js'));

const requests = JSON.parse(readFileSync(0, 'utf8'));
const out = requests.map((request) => {
  const raw = wasm.run_time_trial(JSON.stringify(request));
  const parsed = JSON.parse(raw);
  return {
    version: wasm.sim_version(),
    sha256: createHash('sha256').update(raw).digest('hex'),
    replay_hash: parsed.ok ? parsed.value.telemetry.replay_hash : null,
  };
});
process.stdout.write(`${JSON.stringify(out)}\n`);
