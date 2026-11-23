// A stand-in for the wasm-bindgen nodejs output, used to test loadWasmSim's
// envelope handling without building the simulator. Same export names and
// string-in, string-out signatures as crates/sim-wasm/pkg/sim_wasm.js.
'use strict';

const ok = (value) => JSON.stringify({ ok: true, value });
const fail = (code, message) => JSON.stringify({ ok: false, error: { code, message } });

exports.sim_version = () => '9.9.9-fake';

exports.validate_design = (designJson, rulesetJson) => {
  const design = JSON.parse(designJson);
  const ruleset = JSON.parse(rulesetJson);
  const valid = design !== null && typeof design === 'object';
  return ok({
    valid,
    errors: valid ? [] : [{ field: '', code: 'wrong_type', message: 'design must be an object' }],
    cost: { total: 0, cap: ruleset.budget_cap, remaining: ruleset.budget_cap, breakdown: [] },
  });
};

exports.track_geometry = () => fail('invalid_track', 'fake: track rejected');

exports.generate_track = (seed) =>
  ok({
    id: `gen-1-${seed}`,
    name: `Generated ${seed}`,
    kind: 'generated',
    width_m: 12,
    control_points: [
      [0, 0],
      [100, 0],
      [100, 100],
      [0, 100],
    ],
    generator: { version: 1, seed },
  });

exports.theoretical_lap = (requestJson) => ok({ lap_time_s: JSON.parse(requestJson).laps ?? 42.5 });

exports.run_time_trial = () => fail('invalid_design', 'fake: design rejected');

exports.run_race = () => 'this is not json';

exports.run_scripted = (requestJson) => {
  const req = JSON.parse(requestJson);
  return ok({
    replay_hash: 'f'.repeat(64),
    final_state: { t_s: req.duration_s, x: 1, y: 2, heading_rad: 0, speed_ms: 3, yaw_rate_rads: 0 },
    max_speed_ms: 3,
    distance_m: 4,
  });
};
