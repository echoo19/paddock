# Simulator API contract

This is the boundary between the Rust simulator (`crates/sim-wasm`) and everything in TypeScript. The server, CLI, and baselines only talk to the simulator through the `SimEngine` interface in `packages/shared`, which is a thin wrapper over these exports. Changing anything here is an interface change and goes through the orchestrator.

## WASM exports

Built with wasm-bindgen for the `nodejs` target. Every function takes and returns JSON strings, except `sim_version`.

| Export | Argument | Returns (inside the envelope) |
| --- | --- | --- |
| `sim_version()` | none | plain string, semver, e.g. `0.1.0` |
| `validate_design(design_json, ruleset_json)` | any JSON, a Ruleset | `ValidationResult` |
| `track_geometry(track_json)` | a Track | `TrackGeometry` |
| `generate_track(seed)` | u32 | `Track` with `kind: "generated"` |
| `theoretical_lap(request_json)` | `TheoreticalLapRequest` | `{ "lap_time_s": number }` |
| `run_time_trial(request_json)` | `TimeTrialRequest` | `{ "telemetry": Telemetry, "replay"?: Replay }` |
| `run_race(request_json)` | `RaceRequest` | `{ "result": RaceResult, "replay"?: Replay }` |
| `run_scripted(request_json)` | `ScriptedRequest` | `ScriptedResponse` |

`run_scripted` is a test and debugging export: one car, no driver, inputs played from a script. It is never exposed to agents. Gate tests and the exploit hunter use it to check physics and determinism through the canonical WASM build.

### Envelope

Every JSON-returning export returns one of:

```json
{ "ok": true, "value": ... }
{ "ok": false, "error": { "code": "invalid_request", "message": "..." } }
```

Error codes: `invalid_request` (any argument that fails to parse into its type, including a ruleset or track nested in a request; the message names the argument and the field path), `invalid_design` (the design fails validation; the message is the first validation error), `invalid_track` and `invalid_ruleset` (the document parses but is wrong in meaning, such as a self-intersecting track), `not_implemented`, `internal`. Exports never throw and never panic across the boundary.

`validate_design` is the exception to `invalid_design`: an invalid design is a successful call that returns a `ValidationResult` with `valid: false`. It accepts any JSON value as the design and reports structural problems as errors with a JSON pointer in `field`.

### Requests

```ts
interface TheoreticalLapRequest {
  design: Design;
  ruleset: Ruleset;
  track: Track;
}

interface TimeTrialRequest {
  design: Design;
  ruleset: Ruleset;
  track: Track;
  laps: number;            // 1..=50
  seed: number;            // u32
  record_replay?: boolean; // default true
  car_id?: string;         // default "car"
  name?: string;           // default design.cosmetic.name or "Car"
}

interface RaceRequest {
  cars: RaceCar[];         // 2..=12, in grid order, pole first
  ruleset: Ruleset;
  track: Track;
  laps: number;            // 1..=50
  seed: number;            // u32
  contact?: boolean;       // default true. false means ghost cars
  record_replay?: boolean; // default true
}

interface ScriptedRequest {
  design: Design;
  ruleset: Ruleset;
  track: Track;              // the car starts on the start line, on the centerline, facing along it
  seed: number;              // u32
  duration_s: number;        // 0 < duration_s <= 600
  initial_speed_ms?: number; // default 0
  inputs: ScriptedInput[];   // sorted by t_s; each holds until the next one. Before the first, all inputs are 0
  record_replay?: boolean;   // default true
}

interface ScriptedInput {
  t_s: number;
  throttle: number;          // 0..1
  brake: number;             // 0..1
  steer: number;             // -1..1, fraction of full lock, positive steers right (clockwise)
}

interface ScriptedResponse {
  replay_hash: string;
  replay?: Replay;           // kind "time_trial"
  final_state: { t_s: number; x: number; y: number; heading_rad: number; speed_ms: number; yaw_rate_rads: number };
  max_speed_ms: number;
  distance_m: number;        // path length driven
}

interface RaceCar {
  car_id: string;          // unique within the race
  name: string;
  design: Design;
  model?: string;          // copied into the replay for badges
  harness?: string;
}
```

`run_time_trial` and `run_race` validate every design first and return `invalid_design` if any fails.

## Semantics every implementation must follow

- **Units and axes.** SI. x right, y down. Heading 0 points along +x and grows clockwise on screen. Percent fields are 0-100.
- **Determinism.** Same request JSON gives the same response bytes for a given `sim_version`. The seed is the only source of randomness.
- **Time trial.** One car, no contact, standing start on the start line. Lap 1 includes the launch. `best_lap_s` is the fastest of any completed lap. `total_time_s` runs from the start signal to the end of the last completed lap.
- **Race.** Standing start from a staggered two-wide grid behind the start line, in `cars` order. The race ends for each car when it completes `laps` laps after the leader finishes, or is classified by laps completed then by time.
- **DNF.** A car that makes no forward progress for 20 simulated seconds, or exceeds a time limit of 300 simulated seconds per lap requested, is stopped and marked `dnf`. The call still succeeds.
- **Lap timing.** Line crossings are interpolated inside the timestep, so times do not snap to the step size.
- **Hashes.** `replay_hash` and `result_hash` are SHA-256, lowercase hex, computed inside the simulator. `replay_hash` is computed whether or not the replay is returned.
- **Seeds.** Integers 0 to 4294967295. `generate_track` rejects anything else with `invalid_request`.
- **Lap channel.** In a replay, `lap` counts full laps completed since the car first crossed the start line. A grid car that has not reached the line yet has `lap` -1. Time-trial and scripted cars start on the line with `lap` 0. Race lap 1 is timed from the start signal to the first full-lap crossing, so it includes the run from the grid slot.
- **Scripted runs** have no laps target. Their replay reports `laps: 1`.
- **Corners.** `TrackGeometry.corners` ids are 1-based in driving order and are the ids used in `Telemetry.corners`.

## TypeScript side

`packages/shared` exports:

- generated types for every schema
- `validate.<name>(value)` validators compiled from the schemas
- `SimEngine`, the typed interface over the exports above (camelCase methods including `runScripted`, parsed objects, throws `SimError` with the envelope's code)
- `loadWasmSim()`, which loads `crates/sim-wasm/pkg`
- `createStubSim()`, a deterministic fake that follows this contract with toy kinematics, used by the server and web tracks until the real simulator lands, and for fast unit tests afterwards
