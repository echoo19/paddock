// Smoke test for the built WASM package. Run after scripts/build-wasm.sh:
//   node crates/sim-wasm/smoke.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const sim = require('./pkg/sim_wasm.js');
const repo = new URL('../../', import.meta.url);
const readJson = (path) => JSON.parse(readFileSync(new URL(path, repo), 'utf8'));

const EXPORTS = [
  'sim_version',
  'validate_design',
  'track_geometry',
  'generate_track',
  'theoretical_lap',
  'run_time_trial',
  'run_race',
  'run_scripted',
];
for (const name of EXPORTS) {
  assert.equal(typeof sim[name], 'function', `missing export ${name}`);
}

assert.equal(sim.sim_version(), '0.1.0');

function errorOf(envelopeJson) {
  const envelope = JSON.parse(envelopeJson);
  assert.equal(envelope.ok, false, envelopeJson);
  assert.deepEqual(Object.keys(envelope).sort(), ['error', 'ok']);
  assert.equal(typeof envelope.error.message, 'string');
  assert.ok(envelope.error.message.length > 0);
  return envelope.error;
}

const ruleset = readJson('rules/formula-a-v1.json');
const track = readJson('schemas/examples/track.example.json');
const reference = readJson('schemas/examples/design.reference.json');
const minimal = readJson('schemas/examples/design.minimal.json');

const garbage = errorOf(sim.validate_design('{this is not json', JSON.stringify(ruleset)));
assert.equal(garbage.code, 'invalid_request');
assert.match(garbage.message, /design_json is not valid JSON/);

const race = errorOf(
  sim.run_race(
    JSON.stringify({
      cars: [
        { car_id: 'reference', name: 'Reference', design: reference },
        { car_id: 'minimal', name: 'Minimal', design: minimal },
      ],
      ruleset,
      track,
      laps: 3,
      seed: 7,
    }),
  ),
);
assert.equal(race.code, 'not_implemented');

const scriptedRequest = {
  design: reference,
  ruleset,
  track,
  seed: 11,
  duration_s: 20,
  inputs: [
    { t_s: 0, throttle: 1, brake: 0, steer: 0 },
    { t_s: 8, throttle: 0, brake: 1, steer: 0.5 },
  ],
};
const scripted = errorOf(sim.run_scripted(JSON.stringify(scriptedRequest)));
assert.equal(scripted.code, 'not_implemented');

const badScript = errorOf(
  sim.run_scripted(
    JSON.stringify({
      ...scriptedRequest,
      inputs: [{ t_s: 0, throttle: 2, brake: 0, steer: 0 }],
    }),
  ),
);
assert.equal(badScript.code, 'invalid_request');
assert.match(badScript.message, /inputs\[0\]\.throttle/);

const badSeed = errorOf(sim.generate_track(-1));
assert.equal(badSeed.code, 'invalid_request');

console.log('sim-wasm smoke test passed');
