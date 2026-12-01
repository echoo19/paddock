// Smoke test for the built WASM package. Run after scripts/build-wasm.sh:
//   node crates/sim-wasm/smoke.mjs
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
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

assert.equal(sim.sim_version(), '0.6.0');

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

const ruleset = readJson('rules/gt3-v1.json');
const track = readJson('schemas/examples/track.example.json');
const reference = readJson('schemas/examples/design.reference.json');
const minimal = readJson('schemas/examples/design.minimal.json');

const garbage = errorOf(sim.validate_design('{this is not json', JSON.stringify(ruleset)));
assert.equal(garbage.code, 'invalid_request');
assert.match(garbage.message, /design_json is not valid JSON/);

// run_race: a small race finishes, byte-identical on repeat, schema-shaped, with both hashes
// pinned in crates/sim-wasm/tests/envelope.rs as well (native and WASM must agree). The hashes
// change whenever the driver or the race rules do; update both together.
const raceRequest = JSON.stringify({
  cars: [
    { car_id: 'reference', name: 'Reference', design: reference },
    { car_id: 'minimal', name: 'Minimal', design: minimal },
    { car_id: 'third', name: 'Third', design: reference },
  ],
  ruleset,
  track,
  laps: 2,
  seed: 7,
});
const raceA = sim.run_race(raceRequest);
assert.equal(raceA, sim.run_race(raceRequest));
const race = valueOf(raceA);
assert.deepEqual(race.result.grid, ['reference', 'minimal', 'third']);
assert.equal(race.result.classification.length, 3);
assert.deepEqual(
  race.result.classification.map((c) => c.position),
  [1, 2, 3],
);
assert.equal(race.result.classification[0].laps_completed, 2);
assert.equal(race.replay.kind, 'race');
assert.equal(race.replay.hash, race.result.replay_hash);
assert.equal(race.replay.frames.length, 3);
// Race replays carry each car's contact body.
for (const car of race.replay.cars) {
  assert.ok(car.body.front_m > 0 && car.body.rear_m > 0 && car.body.width_m > car.design.chassis.track_width_m);
}
assert.equal(race.replay.events[0].type, 'start');
assert.ok(race.replay.events.some((e) => e.type === 'finish'));
// Grid cars start behind the line: lap -1 in the first frame.
for (const frames of race.replay.frames) assert.equal(frames[8], -1);
assert.equal(race.result.result_hash, '3655197074d06c34a64fb8438048ac3b7f4d548bb2f2a3030f0b6e88513220e1');
assert.equal(race.result.replay_hash, '002c7bc346d07e368d6e6f09ea2d040a0247e968a1c563c53949ab9cf0e2c2fa');
const quietRace = valueOf(sim.run_race(JSON.stringify({ ...JSON.parse(raceRequest), record_replay: false })));
assert.equal(quietRace.replay, undefined);
assert.deepEqual(quietRace.result, race.result);
// Steward penalties: 0 is the same bytes as absent; a penalty moves the result, not the frames.
const withPenalty = (p) => {
  const r = JSON.parse(raceRequest);
  r.cars[0].penalty_s = p;
  return JSON.stringify(r);
};
assert.equal(sim.run_race(withPenalty(0)), raceA);
const penalised = valueOf(sim.run_race(withPenalty(30)));
assert.deepEqual(penalised.replay.frames, race.replay.frames);
assert.deepEqual(penalised.replay.events[1], {
  t_s: 0,
  type: 'penalty',
  car: 0,
  lap: 1,
  time_s: 30,
  source: 'stewards',
});
assert.equal(penalised.replay.events.filter((e) => 'source' in e).length, 1);
assert.ok(race.replay.events.every((e) => !('source' in e)));
assert.equal(errorOf(sim.run_race(withPenalty(601))).code, 'invalid_request');
const badRace = errorOf(sim.run_race(JSON.stringify({ ...JSON.parse(raceRequest), cars: [] })));
assert.equal(badRace.code, 'invalid_request');

// The instinct driver (Phase 10): the last car driven by the instinct with a radio log, its
// replay trace, and the race status with stop_at_s. Pinned in crates/sim-wasm/tests/envelope.rs
// as well (native and WASM must agree on the hashes and on the status bytes). They change
// whenever the driver, the instinct network, or the race rules do; update both together.
const instinctRequest = (edit = () => {}) => {
  const r = JSON.parse(raceRequest);
  r.cars[2].driver = {
    kind: 'instinct',
    radio: [
      { t_s: 4, command: 'push' },
      { t_s: 21.5, command: 'save_tires' },
      { t_s: 40, command: 'defend' },
    ],
  };
  edit(r);
  return JSON.stringify(r);
};
const instinctA = sim.run_race(instinctRequest());
assert.equal(instinctA, sim.run_race(instinctRequest()));
const instinctRace = valueOf(instinctA);
const block = instinctRace.replay.instinct;
assert.equal(block.car, 2);
assert.deepEqual(
  block.commands.map((c) => c.command),
  ['balanced', 'push', 'save_tires', 'defend'],
);
assert.deepEqual(
  block.commands.map((c) => c.t_s),
  [0, 4, 21.5, 40],
);
assert.equal(block.trace.length, instinctRace.replay.frame_count * (block.layer_size + 3));
assert.ok(block.trace.every((v) => Number.isInteger(v) && v >= -127 && v <= 127));
assert.equal(instinctRace.replay.hash, instinctRace.result.replay_hash);
assert.equal(instinctRace.result.result_hash, 'da459d86e69a074036d59f642f148828eddd4663e472d620470ea3882729d475');
assert.equal(instinctRace.result.replay_hash, '0bb2b1d75d35ddfa427cee9c7326ae0b2b2550b518ce778a7e601549a4839385');
// No radio calls is the network alone, and a log that only says balanced is the same race.
const alone = sim.run_race(instinctRequest((r) => (r.cars[2].driver.radio = [])));
assert.equal(sim.run_race(instinctRequest((r) => (r.cars[2].driver.radio = [{ t_s: 0, command: 'balanced' }]))), alone);
assert.equal(valueOf(alone).replay.instinct.commands.length, 1);
// stop_at_s: only the status, the same bytes natively.
const statusEnvelope = sim.run_race(instinctRequest((r) => (r.stop_at_s = 30)));
const { status } = valueOf(statusEnvelope);
assert.deepEqual(Object.keys(valueOf(statusEnvelope)), ['status']);
assert.equal(status.t_s, 30);
assert.deepEqual(
  status.cars.map((c) => c.car_id),
  ['reference', 'minimal', 'third'],
);
assert.deepEqual(status.cars.map((c) => c.position).sort(), [1, 2, 3]);
assert.equal(status.cars[2].command, 'save_tires');
assert.ok(status.cars.slice(0, 2).every((c) => !('command' in c)));
assert.equal(
  createHash('sha256').update(statusEnvelope).digest('hex'),
  '93eb860ecb92f69779d005ed214b2285b0df27326f43f81a2f183ee39f5416db',
);
// The status at 30 s does not depend on calls after it.
assert.equal(
  sim.run_race(
    instinctRequest((r) => {
      r.stop_at_s = 30;
      r.cars[2].driver.radio.push({ t_s: 45, command: 'push' });
    }),
  ),
  statusEnvelope,
);
const twoInstincts = errorOf(
  sim.run_race(instinctRequest((r) => (r.cars[0].driver = { kind: 'instinct', radio: [] }))),
);
assert.equal(twoInstincts.code, 'invalid_request');
assert.equal(errorOf(sim.run_race(instinctRequest((r) => (r.stop_at_s = 0)))).code, 'invalid_request');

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
// gt3-v1 as frozen in Phase 3; crates/sim-core/tests/validator.rs derives the same
// numbers from the ruleset.
assert.equal(validation.cost.total, 74.4);
assert.equal(validation.cost.remaining, 25.6);
assert.equal(validation.mass_kg, 702.5);
assert.ok(validation.derived.theoretical_top_speed_kph > 200);
const minimalValidation = valueOf(sim.validate_design(JSON.stringify(minimal), JSON.stringify(ruleset)));
assert.equal(minimalValidation.valid, true, JSON.stringify(minimalValidation.errors));
assert.equal(minimalValidation.cost.total, 34.4);
assert.equal(minimalValidation.mass_kg, 611.5);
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
assert.equal(scripted.replay_hash, '19327a4e843745a31a942b13e29e2ba70826dc068df9477ed06fcfa45b7ee6da');
assert.equal(scripted.replay.hash, scripted.replay_hash);
assert.equal(scripted.replay.frame_count, 401);
assert.equal(scripted.replay.cars[0].body, undefined);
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
    JSON.stringify({ ...scriptedRequest, design: { ...reference, aero: { splitter_pct: 150, rear_wing_pct: 0 } } }),
  ),
);
assert.equal(tooWide.code, 'invalid_design');
assert.match(tooWide.message, /\/aero\/splitter_pct/);

// run_time_trial with the standard driver: finishes, full telemetry, byte-identical repeats.
const trialRequest = JSON.stringify({ design: reference, ruleset, track, laps: 2, seed: 3 });
const trialA = sim.run_time_trial(trialRequest);
assert.equal(trialA, sim.run_time_trial(trialRequest));
const trial = valueOf(trialA);
const telemetry = trial.telemetry;
assert.equal(telemetry.status, 'finished');
assert.equal(telemetry.laps_completed, 2);
assert.equal(telemetry.laps.length, 2);
assert.equal(telemetry.best_lap_s, Math.min(...telemetry.laps.map((l) => l.time_s)));
// The driver's own grip-limited lap: positive, and a little below the lap it drives.
assert.ok(
  telemetry.theoretical_lap_s > 0 &&
    telemetry.theoretical_lap_s < telemetry.best_lap_s &&
    telemetry.best_lap_s < telemetry.theoretical_lap_s * 1.03,
  `theoretical ${telemetry.theoretical_lap_s} s, best ${telemetry.best_lap_s} s`,
);
assert.equal(telemetry.trace.speed_kph.length, geometry.centerline.length);
assert.ok(telemetry.corners.length > 0);
assert.equal(trial.replay.hash, telemetry.replay_hash);
assert.equal(trial.replay.cars[0].body, undefined);
assert.ok(trial.replay.events.some((e) => e.type === 'finish'));
// Pinned in crates/sim-wasm/tests/envelope.rs as well: native and WASM must agree. The hash
// changes whenever the driver does; update both together.
assert.equal(telemetry.replay_hash, '07921ea4f83c29a217d5761daab7f7e734c89a3131ee02fda65bb9b53b1d193b');

// start_offset: absent or zero is the same bytes; a real offset changes the run; out of range
// is invalid_request.
const trialWith = (start_offset) =>
  sim.run_time_trial(JSON.stringify({ design: reference, ruleset, track, laps: 2, seed: 3, start_offset }));
assert.equal(trialWith({ back_m: 0, lateral_m: 0 }), trialA);
assert.equal(trialWith({}), trialA);
const offsetTrial = valueOf(trialWith({ back_m: 5, lateral_m: 1 }));
assert.equal(offsetTrial.telemetry.status, 'finished');
assert.equal(offsetTrial.telemetry.laps_completed, 2);
assert.notEqual(offsetTrial.telemetry.replay_hash, telemetry.replay_hash);
for (const bad of [{ back_m: 5.5 }, { back_m: -1 }, { lateral_m: 1.5 }, { lateral_m: -2 }, { back: 1 }, null]) {
  assert.equal(errorOf(trialWith(bad)).code, 'invalid_request', JSON.stringify(bad));
}

// The driver's practice (Phase 10): the same time trial with the instinct and a radio log.
// Pinned in crates/sim-wasm/tests/envelope.rs as well: native and WASM must agree on the hash
// and on the whole envelope. They change whenever the driver, the instinct network, or the
// physics do; update both together.
const practice = (radio) =>
  sim.run_time_trial(
    JSON.stringify({ design: reference, ruleset, track, laps: 2, seed: 3, driver: { kind: 'instinct', radio } }),
  );
const practiceEnvelope = practice([
  { t_s: 5, command: 'push' },
  { t_s: 30, command: 'save_tires' },
]);
const practiced = valueOf(practiceEnvelope);
assert.equal(practiced.telemetry.replay_hash, '36d8c41d2b091bb04dc7bcd15cd114d544bddc87ce988f62ad9d7a239cb7975a');
assert.equal(
  createHash('sha256').update(practiceEnvelope).digest('hex'),
  '4d9cd207008f4482b9d4d744b4b9f9f74897892d88c96a4de1951323314ded2c',
);
assert.equal(practiced.replay.instinct.car, 0);
assert.deepEqual(
  practiced.replay.instinct.commands.map((c) => [c.t_s, c.command]),
  [
    [0, 'balanced'],
    [5, 'push'],
    [30, 'save_tires'],
  ],
);
assert.equal(practice([]), practice([{ t_s: 0, command: 'balanced' }]));
assert.equal(errorOf(practice([{ t_s: -1, command: 'push' }])).code, 'invalid_request');

// theoretical_lap: the same number the time trial reports.
const theoretical = valueOf(sim.theoretical_lap(JSON.stringify({ design: reference, ruleset, track })));
assert.equal(Math.round(theoretical.lap_time_s * 1000) / 1000, telemetry.theoretical_lap_s);

// generate_track: a generated track that track validation accepts, the same for the same seed
// and different for another.
const generatedOne = sim.generate_track(1);
assert.equal(generatedOne, sim.generate_track(1));
const generated = valueOf(generatedOne);
assert.equal(generated.kind, 'generated');
assert.equal(generated.generator.seed, 1);
const generatedGeometry = valueOf(sim.track_geometry(JSON.stringify(generated)));
assert.ok(generatedGeometry.centerline.length > 0);
const generatedOther = valueOf(sim.generate_track(2));
assert.notDeepEqual(generatedOther.control_points, generated.control_points);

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

// The Phase 10 gate's check: an instinct race with a radio log on a public track gives the same
// controls and the same race hash in WASM as natively. Pinned in crates/sim-wasm/tests/envelope.rs
// (native_instinct_controls_and_hash_match_the_wasm_smoke_test), with the controls taken the
// same way: the instinct car's steer, throttle and brake channels in every frame, then the
// network's three outputs in every trace sample, as one JSON integer array.
// With `network` (Phase 11) the instinct car drives that network instead.
const gateRaceRequest = (network) =>
  JSON.stringify({
    cars: [
      { car_id: 'minimal', name: 'Minimal', design: minimal },
      { car_id: 'reference', name: 'Reference', design: reference },
      {
        car_id: 'instinct',
        name: 'Instinct',
        design: reference,
        driver: {
          kind: 'instinct',
          radio: [
            { t_s: 6, command: 'push' },
            { t_s: 35, command: 'defend' },
            { t_s: 60, command: 'save_tires' },
            { t_s: 90, command: 'balanced' },
          ],
          ...(network === undefined ? {} : { network }),
        },
      },
    ],
    ruleset,
    track: readJson('tracks/long-reach.json'),
    laps: 2,
    seed: 11,
  });
const instinctControls = (replay) => {
  const { car, layer_size: layerSize, trace } = replay.instinct;
  const channels = replay.channels.length;
  const frames = replay.frames[car];
  const controls = [];
  for (let i = 0; i < frames.length; i += channels) controls.push(...frames.slice(i + 4, i + 7));
  const width = layerSize + 3;
  for (let i = 0; i < trace.length; i += width) controls.push(...trace.slice(i + width - 3, i + width));
  return createHash('sha256').update(JSON.stringify(controls)).digest('hex');
};
const gateRaceEnvelope = sim.run_race(gateRaceRequest());
const gateRace = valueOf(gateRaceEnvelope);
{
  const replay = gateRace.replay;
  assert.equal(replay.instinct.car, 2);
  assert.equal(replay.instinct.layer_size, 32);
  assert.equal(instinctControls(replay), 'c5f398d03433e355e78f8700ebfae9f157f10a3e637c431350545609937b125e');
  assert.equal(gateRace.result.replay_hash, '1febc8e6acfa96700bd3a2c327247ab7852de690031c865be3aebd5ac3c2e2e6');
  assert.equal(gateRace.result.result_hash, '1bfee624227103db4a8a035fe9549ecd0cc48f1a93ad1b7dff8380c95e8547bf');
}

// A network given as data (Phase 11, SIM_API.md "A network given as data"). The committed
// instinct written as gt3-instinct-2 (the -1 file with its header lines replaced) gives the same
// envelope, byte for byte, as no network. A network of another shape (five input groups, one
// hidden layer of 20) gives the controls and hashes pinned natively in
// crates/sim-wasm/tests/network.rs. A malformed one is invalid_request naming the problem.
{
  const weights = readFileSync(new URL('crates/sim-core/src/driver/instinct/weights.txt', repo), 'utf8');
  const committedV2 = weights.replace(
    /^gt3-instinct-1\r?\n78 64 32 3\r?\n/,
    'gt3-instinct-2\ninputs car_dynamics line profile landmarks cars tires\nhidden 64 32\n',
  );
  assert.ok(committedV2.startsWith('gt3-instinct-2\n'));
  assert.equal(sim.run_race(gateRaceRequest(committedV2)), gateRaceEnvelope);
  const practiceWith = (network) =>
    sim.run_time_trial(
      JSON.stringify({
        design: reference,
        ruleset,
        track,
        laps: 2,
        seed: 3,
        driver: {
          kind: 'instinct',
          radio: [
            { t_s: 5, command: 'push' },
            { t_s: 30, command: 'save_tires' },
          ],
          network,
        },
      }),
    );
  assert.equal(practiceWith(committedV2), practiceEnvelope);

  const small = readFileSync(new URL('crates/sim-wasm/tests/fixtures/small-net.txt', repo), 'utf8');
  const smallRace = valueOf(sim.run_race(gateRaceRequest(small)));
  assert.equal(smallRace.replay.instinct.layer_size, 20);
  assert.equal(smallRace.replay.instinct.trace.length, smallRace.replay.frame_count * 23);
  assert.equal(instinctControls(smallRace.replay), 'dc21cc10d58ffd2e65eee10b7a3d6ee34fb28d5659fe203f05617ba66e8d8608');
  assert.equal(smallRace.result.replay_hash, 'b733c35dd523e10ec3975a7a00861ceea15386ec0622504c7caeefecc1cc42a4');
  assert.equal(smallRace.result.result_hash, '88cce8265858543bf0fb80140593b2663387bf322a7471043bd083aa8c4640f6');
  const smallPractice = practiceWith(small);
  assert.equal(valueOf(smallPractice).telemetry.replay_hash, '65c73188be7092e33c7dcf59e3369e9762462283df6a079a6d35676adbcca4ec');
  assert.equal(
    createHash('sha256').update(smallPractice).digest('hex'),
    '079967074796a2c808c01c5ca798258eabe98c244205ab4fad0b831002b8b604',
  );

  const bad = errorOf(sim.run_race(gateRaceRequest(small.replace('hidden 20', 'hidden 65'))));
  assert.equal(bad.code, 'invalid_request');
  assert.match(bad.message, /cars\[2\]\.driver\.network/);
  assert.match(bad.message, /65 units/);
  const truncated = errorOf(practiceWith(small.split('\n').slice(0, 50).join('\n')));
  assert.equal(truncated.code, 'invalid_request');
  assert.match(truncated.message, /driver\.network: too few parameters/);
}

console.log('sim-wasm smoke test passed');
