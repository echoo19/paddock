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

assert.equal(sim.sim_version(), '0.4.0');

function valueOf(envelopeJson) {
  const envelope = JSON.parse(envelopeJson);
  assert.equal(envelope.ok, true, envelopeJson.slice(0, 500));
  assert.deepEqual(Object.keys(envelope).sort(), ['ok', 'value']);
  return envelope.value;
}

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
// validate_design: the examples are valid, broken designs name the field.
const validation = valueOf(sim.validate_design(JSON.stringify(reference), JSON.stringify(ruleset)));
assert.equal(validation.valid, true);
assert.equal(validation.cost.total, 52.6);
assert.equal(validation.mass_kg, 708);
assert.ok(validation.derived.theoretical_top_speed_kph > 200);
assert.equal(valueOf(sim.validate_design(JSON.stringify(minimal), JSON.stringify(ruleset))).valid, true);
const broken = valueOf(
  sim.validate_design(
    JSON.stringify({ ...reference, chassis: { ...reference.chassis, wheelbase_m: 9 } }),
    JSON.stringify(ruleset),
  ),
);
assert.equal(broken.valid, false);
assert.equal(broken.errors[0].field, '/chassis/wheelbase_m');
assert.equal(broken.errors[0].code, 'out_of_range');

// track_geometry: length is exactly ds times the sample count.
const geometry = valueOf(sim.track_geometry(JSON.stringify(track)));
assert.equal(geometry.track_id, 'example-ring');
assert.equal(geometry.length_m, geometry.ds_m * geometry.centerline.length);
assert.equal(geometry.sector_starts_m.length, 3);
assert.ok(geometry.corners.length > 0);
const eight = {
  ...track,
  control_points: [[0, 0], [200, 200], [400, 0], [200, -200], [0, 1], [-200, 200], [-400, 0], [-200, -200]],
};
assert.equal(errorOf(sim.track_geometry(JSON.stringify(eight))).code, 'invalid_track');

// run_scripted: the same request twice gives byte-identical output and the same hash.
const first = sim.run_scripted(JSON.stringify(scriptedRequest));
const second = sim.run_scripted(JSON.stringify(scriptedRequest));
assert.equal(first, second);
const scripted = valueOf(first);
// Pinned in crates/sim-wasm/tests/envelope.rs as well: the native build must produce the same
// hash. A deliberate physics change updates both and bumps SIM_VERSION.
assert.equal(scripted.replay_hash, '508db00705237de70c52f18dab5cdc64197b9860790d8671b877e2f5cafb062c');
assert.equal(scripted.replay.hash, scripted.replay_hash);
assert.equal(scripted.replay.frame_count, 401);
assert.equal(scripted.final_state.t_s, 20);
assert.ok(scripted.max_speed_ms > 30);
const quiet = valueOf(sim.run_scripted(JSON.stringify({ ...scriptedRequest, record_replay: false })));
assert.equal(quiet.replay, undefined);
assert.equal(quiet.replay_hash, scripted.replay_hash);
assert.notEqual(
  valueOf(sim.run_scripted(JSON.stringify({ ...scriptedRequest, seed: 12 }))).replay_hash,
  scripted.replay_hash,
);
const tooWide = errorOf(
  sim.run_scripted(
    JSON.stringify({ ...scriptedRequest, design: { ...reference, aero: { front_wing_pct: 150, rear_wing_pct: 0 } } }),
  ),
);
assert.equal(tooWide.code, 'invalid_design');
assert.match(tooWide.message, /\/aero\/front_wing_pct/);

// run_time_trial with the placeholder driver: finishes, full telemetry, byte-identical repeats.
const trialRequest = JSON.stringify({ design: reference, ruleset, track, laps: 2, seed: 3 });
const trialA = sim.run_time_trial(trialRequest);
assert.equal(trialA, sim.run_time_trial(trialRequest));
const trial = valueOf(trialA);
const telemetry = trial.telemetry;
assert.equal(telemetry.status, 'finished');
assert.equal(telemetry.laps_completed, 2);
assert.equal(telemetry.laps.length, 2);
assert.equal(telemetry.best_lap_s, Math.min(...telemetry.laps.map((l) => l.time_s)));
assert.equal(telemetry.theoretical_lap_s, undefined, 'the placeholder driver has no theoretical lap');
assert.equal(telemetry.trace.speed_kph.length, geometry.centerline.length);
assert.ok(telemetry.corners.length > 0);
assert.equal(trial.replay.hash, telemetry.replay_hash);
assert.ok(trial.replay.events.some((e) => e.type === 'finish'));
// Pinned in crates/sim-wasm/tests/envelope.rs as well: native and WASM must agree. The hash
// changes whenever the driver does; update both together.
assert.equal(telemetry.replay_hash, 'dcd9d4a7c511510bd9e94816f7d70dd8061d07983d3584d7f6d262c13c1e5468');

// Still owned by the driver engineer: the placeholder answers not_implemented.
assert.equal(errorOf(sim.generate_track(1)).code, 'not_implemented');
assert.equal(
  errorOf(sim.theoretical_lap(JSON.stringify({ design: reference, ruleset, track }))).code,
  'not_implemented',
);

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
