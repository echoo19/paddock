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

Limits: a track has at most 500 control points, coordinates within 20,000 m, and a lap of at most 20 km; anything else is `invalid_track`.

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
  initial_speed_ms?: number; // default 0, 0..=150
  inputs: ScriptedInput[];   // t_s non-decreasing; each holds until the next one (on a tie the later one wins). Before the first, all inputs are 0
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

**Basics**

- **Units and axes.** SI. x right, y down. Heading 0 points along +x and grows clockwise on screen. Percent fields are 0-100.
- **Determinism.** Same request JSON gives the same response bytes for a given `sim_version`. The seed is the only source of randomness.
- **Seeds.** Integers 0 to 4294967295. `generate_track` rejects anything else with `invalid_request`.
- **Rulesets are immutable.** A ruleset `id` names one exact document. Any change to costs, limits, or components ships under a new id.

**Time trials**

- One car, no contact, standing start on the start line, on the centerline. Lap 1 includes the launch.
- `best_lap_s` is the fastest completed lap. `total_time_s` runs from the start signal to the end of the last completed lap.
- A time-trial score is only meaningful when `status` is `finished`. Anything that ranks cars by `total_time_s` must treat `dnf` as worse than every finisher (the benchmark scores a DNF as the full time limit, see below), never as a short time.

**Races**

- Standing start from a staggered two-wide grid behind the start line, in `cars` order.
- Race lap 1 is timed from the start signal to the car's first full-lap crossing, so it includes the run from the grid slot.
- **Finish rule.** The race distance is `laps` laps. When the first car completes it, that car has won. Every other car still running is flagged at its own next crossing of the start line, whatever lap it is on. Lapped cars are therefore classified with fewer laps and are not made to drive the full distance. A car that has not yet reached the line for the first time when the winner finishes is stopped at that first crossing with 0 laps and no `finish` event.
- **Classification order.** Sort by `laps_completed` descending, then `total_time_s` ascending (the time of the car's last counted crossing; 0 if it never completed a lap), then furthest progress reached descending, then grid position ascending. Status does not enter the sort. `gap_s` is present only for cars with the winner's lap count.

**DNF**

- Progress is the furthest unwrapped distance the car has reached along the centerline since the start (laps times length plus distance into the lap). A car whose furthest progress has not grown by at least 1 m over 20 simulated seconds is stopped and marked `dnf`.
- A run also stops after a time limit of 300 simulated seconds per lap requested, measured from the start signal. Cars still running are marked `dnf`.
- The call still succeeds. In a race a retired car is removed from contact and its replay frames repeat its last pose with the retired flag set.

**Timing and corners**

- **Lap timing.** Line and sector crossings are interpolated inside the timestep, so times do not snap to the step size.
- **Checkpoint gates.** Lap and sector timing uses checkpoint gates: finite lines across the track about every 10 m, including the start line and both sector lines, reaching 2 m past the inside edge and 10 m into the run-off. A car passes a gate only when its center crosses that gate's segment forwards, and only its next gate counts, so gates are passed in order. Lap and sector times are the interpolated moments the center crosses the start and sector gates, and a lap completes only when every gate of the lap has been passed. A car that goes around a gate makes no timing progress until it comes back and crosses it. Reverse crossings never count. Timing progress (the last gate passed plus the distance beyond it, up to the next gate) never decreases, and is what the replay's `lap` and `s_cm` channels show.
- **Off track.** A wheel outside the track edge has less grip and extra drag (`components.environment` in the ruleset).
- **Lap channel.** In a replay, `lap` counts full laps completed since the car first crossed the start line. A grid car that has not reached the line yet has `lap` -1. Time-trial and scripted cars start on the line with `lap` 0.
- **Corner ids** in `TrackGeometry.corners` are 1-based in driving order by apex and are the ids used in `Telemetry.corners`.
- **Corner ownership.** A corner traversal belongs to the lap that contains its apex. `Telemetry.corners` lists the complete traversals that belong to the best lap. A traversal is complete when the car drove the whole stretch from `start_m` to `end_m` in one go, which for a corner spanning the start line means the entry came from the previous lap. Incomplete traversals (the launch, the end of the run) are left out rather than reported with partial numbers.
- Public and generated tracks put the start line on a straight, at least 30 m from any corner's start or end, so no corner spans it in practice.

**Hashes**

Only the simulator computes hashes. Everything else stores and compares them as opaque strings.

- `replay_hash` is the SHA-256, lowercase hex, of these bytes in order: the UTF-8 text `paddock-replay-1`, a newline, `sim_version`, a newline, the request serialized by the simulator with every default filled in and `record_replay` removed, a newline, then for each car in order every frame integer as a little-endian i32, then the events array serialized as JSON.
- `result_hash` is the SHA-256 of: `paddock-result-1`, a newline, `sim_version`, a newline, the same normalized request, a newline, then the classification array serialized as JSON, then the fastest lap serialized as JSON (`null` when no lap was completed).
- "Serialized by the simulator" means the simulator's own serde output: struct field order, its number formatting, and derived defaults such as the time-trial `name` resolved and written in. No other code recomputes a hash, so this only has to be stable for a given `sim_version`.
- Neither hash depends on `record_replay`, and neither covers itself. The replay hash is computed whether or not the replay is returned.

**Replay playback**

- Frame flags for lockup, wheelspin, off track, contact, slipstream, sliding, and the four tire-mark bits are set if the condition held at any simulation step since the previous frame.
- The browser interpolates between frames: positions and analog channels linearly, heading along the shortest arc, progress (`lap * length + s_cm`) linearly and then wrapped. Gear and flags come from the earlier frame. The displayed lap is derived from the interpolated progress, so lap and position never disagree just after the line.
- Event `x` and `y` are in meters. Frame positions are in centimeters.
- The gap between two cars is the time between them passing the same progress point: the time since the car ahead was where the car behind is now. It is undefined until the car ahead has a recorded frame at that progress. A car one or more full laps behind shows the lap deficit instead.
- Scripted runs have no laps target. Their replay reports `laps: 1`.

## TypeScript side

`packages/shared` exports:

- generated types for every schema
- `validate.<name>(value)` validators compiled from the schemas
- `SimEngine`, the typed interface over the exports above (camelCase methods including `runScripted`, parsed objects, throws `SimError` with the envelope's code)
- `loadWasmSim()`, which loads `crates/sim-wasm/pkg`
- `createStubSim()`, a deterministic fake that follows this contract with toy kinematics, used by the server and web tracks until the real simulator lands, and for fast unit tests afterwards
