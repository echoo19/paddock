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

### Envelope

Every JSON-returning export returns one of:

```json
{ "ok": true, "value": ... }
{ "ok": false, "error": { "code": "invalid_request", "message": "..." } }
```

Error codes: `invalid_request` (malformed JSON or a missing field), `invalid_design` (the design fails validation; the message is the first validation error), `invalid_track`, `invalid_ruleset`, `not_implemented`, `internal`. Exports never throw and never panic across the boundary.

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
- **Seeds.** Integers 0 to 4294967295.
- **Corners.** `TrackGeometry.corners` ids are 1-based in driving order and are the ids used in `Telemetry.corners`.

## TypeScript side

`packages/shared` exports:

- generated types for every schema
- `validate.<name>(value)` validators compiled from the schemas
- `SimEngine`, the typed interface over the exports above (camelCase methods, parsed objects, throws `SimError` with the envelope's code)
- `loadWasmSim()`, which loads `crates/sim-wasm/pkg`
- `createStubSim()`, a deterministic fake that follows this contract with toy kinematics, used by the server and web tracks until the real simulator lands, and for fast unit tests afterwards
