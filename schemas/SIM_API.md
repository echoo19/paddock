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
| `run_race(request_json)` | `RaceRequest` | `{ "result": RaceResult, "replay"?: Replay }`, or `{ "status": RaceStatus }` with `stop_at_s` |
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
  start_offset?: {         // default none. Used only to measure noise floors, never for scores
    back_m?: number;       // 0..=5, how far behind its normal start position the car begins
    lateral_m?: number;    // -1..=1, sideways shift from its normal start position, positive to the right
  };
  driver?: InstinctDriver; // Phase 10. A solo run of the instinct network (the driver's practice). Absent: the standard driver
}

interface RaceRequest {
  cars: RaceCar[];         // 2..=12, in grid order, pole first
  ruleset: Ruleset;
  track: Track;
  laps: number;            // 1..=50
  seed: number;            // u32
  contact?: boolean;       // default true. false means ghost cars
  record_replay?: boolean; // default true
  stop_at_s?: number;      // Phase 10. > 0. Run only until this simulated time and return a RaceStatus
                           // instead of a result (no replay, no classification). For the live drive.
}

// Phase 10 (SPEC "The driver"). A car with this block is driven by the instinct network instead of
// the standard driver; every other car is unchanged. At most one such car per race.
interface InstinctDriver {
  kind: "instinct";
  radio: RadioCall[];      // t_s strictly increasing. Before the first call "balanced" is in force
  network?: string;        // Phase 11 (SPEC "The driver lab"). A weights file in the format
                           // "gt3-instinct-2" (its layer sizes and input groups in its header), as
                           // gt3-train writes it. Absent: the committed instinct, exactly as before.
                           // Malformed or outside the limits: invalid_request naming the problem
}

interface RadioCall {
  t_s: number;             // >= 0. Takes effect at the first step at or after t_s
  command: "push" | "balanced" | "save_tires" | "defend";
}

// What the driver sees at stop_at_s, for every car in grid order.
interface RaceStatus {
  t_s: number;
  cars: {
    car_id: string;
    position: number;        // 1-based, by progress
    lap: number;             // laps completed
    progress_m: number;      // lap * length + distance into the lap
    gap_ahead_s: number | null;  // to the car one place ahead, null for the leader
    gap_behind_s: number | null; // to the car one place behind, null for the last car
    last_lap_s: number | null;
    best_lap_s: number | null;
    tire_wear_pct: { front: number; rear: number }; // 0-100, mean of the axle's two tires
    finished: boolean;
    retired: boolean;
    incidents: { contact: number; spin: number; off_track: number; penalty: number };
    command?: "push" | "balanced" | "save_tires" | "defend"; // the instinct car only
  }[];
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
  penalty_s?: number;      // 0..=600, default 0. A steward penalty the car starts the race with
  driver?: InstinctDriver; // Phase 10. Absent means the standard driver
}
```

`run_time_trial` and `run_race` validate every design first and return `invalid_design` if any fails.

## Semantics every implementation must follow

**Basics**

- **Units and axes.** SI. x right, y down. Heading 0 points along +x and grows clockwise on screen. Percent fields are 0-100.
- **Determinism.** Same request JSON gives the same response bytes for a given `sim_version`. The seed is the only source of randomness.
- **Start offset.** `start_offset` moves a time trial's standing start by a small amount. A request without it, or with both values 0, gives exactly the bytes it gave before the field existed, including the replay hash. It exists so the server can estimate how much each telemetry metric moves under a tiny change in start conditions (the inspection's noise floor). Scores, test runs, and inspection comparisons never use it. With `back_m` above 0 the car starts behind the line like a grid car: its first crossing completes no lap, lap 1 is still timed from the start signal and so includes the extra distance (about 25 ms per metre for the reference car, a fixed shift, not noise), and the replay shows lap -1 until that crossing. A nonzero offset is part of the replay hash input, so different offsets give different hashes.
- **Seeds.** Integers 0 to 4294967295. `generate_track` rejects anything else with `invalid_request`.
- **Rulesets are immutable.** A ruleset `id` names one exact document. Any change to costs, limits, or components ships under a new id.

**Time trials**

- One car, no contact, standing start on the start line, on the centerline. Lap 1 includes the launch.
- `best_lap_s` is the fastest completed lap within track limits, ranked by unrounded time. `total_time_s` runs from the start signal to the end of the last completed lap, plus `penalty_s`.
- A time-trial score is only meaningful when `status` is `finished`. Anything that ranks cars by `total_time_s` must treat `dnf` as worse than every finisher (the benchmark scores a DNF as the full time limit, see below), never as a short time.

**Races**

- Standing start from a staggered two-wide grid behind the start line, in `cars` order.
- Race lap 1 is timed from the start signal to the car's first full-lap crossing, so it includes the run from the grid slot.
- **Grid.** Slots are spaced by the longest body the ruleset allows plus 2 m, in two columns 3 m apart, centered on the racing line (not the centerline) so every car can pull away along its own line.
- **Seed.** In a race the seed sets each car's start reaction (0.2 to 0.45 s by default) and a per-car driver seed. Nothing else is random.
- **Body.** For contact a car is a rectangle: from the front axle forward by the ruleset's front overhang (0.9 m by default), from the rear axle back by the rear overhang (0.6 m), and as wide as its track width plus its tire width. Race replays carry it as `cars[].body`.
- **Contact.** Contact is found along each pair's motion within the step, in time order, so a glancing touch between two samples is not missed. At the moment of touching, all touching pairs are solved together with equal and opposite impulses (restitution 0.2, friction 0.3 by default); linear and angular momentum are conserved, energy is never added, and the result does not depend on the order of the cars. Positions change only by motion; an overlap of more than 5 mm left after a step is separated by a fallback and reported as a touch. Lap and finish crossings are timed along the path the car actually took, so a push over the line is timed after the contact that caused it. Each contact episode records one `contact` event and one `contact` incident. `car` is the car that did the hitting and `other_car_id` the car it hit. An off-track, spin, or track-limits incident within 3 s of a contact says which car it followed contact with. A car pushed beyond track limits is still penalised.
- **Slipstream.** A car directly behind another loses up to 30% of its drag and 10% of its downforce, fading to nothing 40 m behind the leader's tail and with sideways offset, and to nothing once it is alongside. In clean air the step is bit for bit the time-trial step.
- **What a driver sees.** Each step every driver gets the same snapshot of the other running cars from 60 m behind to 150 m ahead along the track, nearest first, ties by grid order. Finished and retired cars are not in it.
- **After the flag.** A finished car stops interacting with running cars (no contact, no slipstream, not visible to drivers), brakes, and parks off the racing line. A retired car freezes in place with the retired flag.
- **Steward penalties.** `penalty_s` on a race car is time the stewards gave it before the race (the server passes the inspection's total). It is added to the car's penalties from the start: it counts in `total_time_s`, `penalty_s`, the classification and `gap_s` exactly like track-limits time, and the replay carries one `penalty` event for it at time 0, on lap 1, with `source: "stewards"`, so a viewer can show it from the start and tell it from a track-limits penalty (whose events have no `source`; the replay schema also accepts `source: "track_limits"`, which the simulator never writes and a reader treats the same as absent). It never changes how the car drives. Absent or 0, output is exactly what it was before the field existed.
- **Giving way.** The standard driver races with a published convention, the same for every car: a clearly slower car lets a clearly quicker one by. From the second lap on, car B behind car A is owed a yield when B's planned lap (its own speed profile at the planning grip and at its tires' current wear, passed to other drivers as `pace_s`) is at least 1% quicker than A's, B has been within 0.8 s of A for a leaky 3 s with a corner exit in that time, and either B is at least 1.5% quicker by plan or B has shown it on the road (at some point of the lap the gap is at least 0.35 s smaller than it was there one lap before). A yield starts on a straight with road enough to get by: A holds its line, lifts to 8 m/s under B's speed (never below 75% of its plan) and steps 1 m aside once B has pulled out. It ends when B is clear, at the next braking zone, after 15 s, or if B drops back past 1 s. Cars within 1% race normally. Between cars of clearly different pace, most places gained come from this rule: a clean pass on merit by a car 2% quicker barely exists on the public tracks. With no other car in sight the driver is unchanged, so time trials are identical with and without it.
- **Overtakes.** An `overtake` event is recorded when a change of order has held for 2 s, stamped at the moment the order first changed.
- Replay frames show lap -1 until a car first crosses the start line.
- **Finish rule.** The race distance is `laps` laps. When the first car completes it, the flag is out. That car is first on the road, but the winner is whoever is first in the classification below, which counts penalties: a car that crosses first carrying a 5 s penalty can be classified behind a car that crossed 2 s later. Every other car still running is flagged at its own next crossing of the start line, whatever lap it is on. Lapped cars are therefore classified with fewer laps and are not made to drive the full distance. A car that has not yet reached the line for the first time when the winner finishes is stopped at that first crossing with 0 laps and no `finish` event.
- **Classification order.** Sort by `laps_completed` descending, then `total_time_s` ascending (the time of the car's last counted crossing; 0 if it never completed a lap), then furthest progress reached descending, then grid position ascending. Status does not enter the sort. `gap_s` is measured from the classified winner (P1) and is present only for cars with the winner's lap count. If no car completed the race distance, there is no winner and no `gap_s`.
- **Scoring stops at the flag.** A car's laps, time, penalties, incidents, and top speed are frozen at its own final crossing. Nothing that happens while it slows down and parks changes its result.
- **Who sets the grid.** Start reactions are drawn per grid slot from the seed, so whoever picks both the seed and the grid order could pick who gets a quick start. Callers that produce official results (the server) must derive both from a fixed schedule, never from an agent.

**The instinct driver (Phase 10, SPEC "The driver")**

- **Practice.** A time trial with `driver` is the same solo run with the instinct driving and the radio applied the same way; the replay carries the `instinct` block. Without `driver` a time trial gives exactly the bytes it gave before.
- **Who.** A race car with `driver: { kind: "instinct", radio }` is driven by the instinct network; at most one such car per race (`invalid_request` otherwise). Every other car keeps the standard driver. A request without any `driver` block gives exactly the bytes it gave before the field existed.
- **Radio.** `radio` is the list of commands, `t_s` strictly increasing and at least 0. `balanced` is in force from the start until the first call; a call takes effect at the first step whose start time is at or after its `t_s` and holds until the next. A radio list that is empty and a list that only says `balanced` give the same race. The radio is a simulation input and is hashed as the changes of command it makes, each at the start time of its step: of several calls taking effect at one step the last wins, a call that repeats the command in force changes nothing, and two logs that make the same race hash alike. Calls timed after the end of the race are still hashed. In practice commands apply only while the car is running.
- **The network.** Its weights are compiled into the simulator and versioned with `sim_version`. It is evaluated every step, in f64 with a deterministic activation, so native and WASM builds agree bit for bit. Its inputs see what the standard driver sees (the car, its line and speed profile, nearby cars, tire wear) plus the command in force.
- **Trace.** A race replay with an instinct car carries `instinct`: the car index, the size of the network's last hidden layer, the command in force from each call on, and one sample per frame of that layer and the three outputs, each scaled to an integer in -127..127 (hidden units by the layer's activation range; steer -1..1; throttle and brake 0..1 to 0..127). It is part of the hash input.
- **A network given as data (Phase 11).** `InstinctDriver.network` is a weights file in the format `gt3-instinct-2`: a format line, then a header naming the input groups the network reads (in the order of `lab-train-config.schema.json`'s enum; the network reads its features in feature order, so a row of weights follows the features, not the header) and the hidden layer widths (one or two, 4 to 64 each, at most 10,000 parameters in all), then the parameters in the same order and decimal form as `gt3-instinct-1`. The committed instinct is the same network written with every input group and widths 64 and 32. A request without `network` gives exactly the bytes it gave before; a request with the committed instinct written out as `gt3-instinct-2` gives the same result, replay and hash as one without it (the hash input is the race, not how the network was handed over). The replay's `instinct.layer_size` is the width of the network's last hidden layer. Time trials (`TimeTrialRequest.driver`) take the same field.
- **Stopping early.** With `stop_at_s` the race runs until the first step at or after that time and `run_race` returns `{ "status": RaceStatus }` instead of a result: no classification, no replay. `t_s` is the start time of the step it stopped at. Positions are by progress, frozen at a car's flag or retirement. A gap is null for the leader and the last car, and also while it is undefined (on the grid). The `penalty` count is track-limits excursions; a steward penalty is not counted. `last_lap_s` counts a lap beyond track limits. The status at time t is identical whether or not the race would later run on, so the live drive can re-run the race from the start with the radio heard so far and read where it stands.

**DNF**

- Progress is timing progress: the last gate passed plus the distance beyond it. From 20 s on, a car whose timing progress has grown by less than 1 m over exactly the last 20 simulated seconds is stopped and marked `dnf`.
- A run also stops after a time limit of 300 simulated seconds per lap requested, measured from the start signal. Cars still running are marked `dnf`.
- The call still succeeds. In a race a retired car is removed from contact and its replay frames repeat its last pose with the retired flag set.

**Timing and corners**

- **Lap timing.** Line and sector crossings are interpolated inside the timestep, so times do not snap to the step size.
- **Checkpoint gates.** Lap and sector timing uses checkpoint gates: finite lines across the track about every 10 m, including the start line and both sector lines, reaching 2 m past the inside edge of a bend and 10 m into the outside run-off. A straight, or a bend of radius 500 m or more, has 10 m of run-off on both sides. A car passes a gate only when its center goes from the gate's entry side to its exit side through the gate's segment (ends included); touching the line and backing away does not count. Only its next gate counts, so gates are passed in order. Lap and sector times are the interpolated moments the center crosses the start and sector gates, and a lap completes only when every gate of the lap has been passed. A car that goes around a gate makes no timing progress until it comes back and crosses it. Reverse crossings never count. Timing progress never decreases, and is what the replay's `lap` and `s_cm` channels show. The distance beyond the last gate follows the car's centerline projection, not its direction of travel, so while a car turns round, reverses, or slides, any forward movement of that projection still counts, up to but never past the next gate it has not crossed. The replay's lap number changes only when the start gate is crossed.
- **Off track.** A wheel outside the track edge has `off_track_grip_scale` of its grip and rolling drag against its contact-patch motion, scaled by its load and never more than `off_track_drag_max_g` times its share of the car's weight (`components.environment`). In gt3-v1 the run-off is grass: running wide costs time, and the car can always rejoin.
- **Track limits.** A car is beyond track limits when all four wheels are beyond the track edge: its center more than half its own track width (`chassis.track_width_m / 2`) beyond the edge. This is judged at every timing gate and continuously between gates. The first time a car is beyond the limits starts an excursion, which ends at the next gate the car passes within them. Each excursion adds `components.environment.track_limits_penalty_s` (5 s in gt3-v1) to the car's total time, charged to the lap it started in; an excursion still open at the finish or at retirement is charged then. Every lap in which the car is beyond the limits still completes and counts toward laps completed, but it cannot be the best lap, gets no `fastest_lap` event, and never supplies the trace or corners. Each excursion is one `track_limits` incident, and a `penalty` replay event (lap charged, `time_s` the penalty) marks when it ended. `total_time_s`, in telemetry and in race classification, is time on track plus `penalty_s`; per-lap `time_s` is time on track only. A car passing a gate between "all four wheels off" and the gate's end is credited but penalised. `run_scripted` applies no track-limits rule.
- **Lap channel.** In a replay, `lap` counts full laps completed since the car first crossed the start line. A grid car that has not reached the line yet has `lap` -1. Time-trial and scripted cars start on the line with `lap` 0.
- **Corner ids** in `TrackGeometry.corners` are 1-based in driving order by apex and are the ids used in `Telemetry.corners`.
- **Corner ownership.** A corner traversal belongs to the lap that contains its apex. `Telemetry.corners` lists the complete traversals that belong to the best lap. A traversal is complete when the car drove the whole stretch from `start_m` to `end_m` in one go, which for a corner spanning the start line means the entry came from the previous lap. Incomplete traversals (the launch, the end of the run) are left out rather than reported with partial numbers. Traversals are tracked per attempt; leaving back through the corner's start abandons the attempt, so an entry is never joined to a later exit.
- Public and generated tracks put the start line on a straight, at least 30 m from any corner's start or end, so no corner spans it in practice.

**Hashes**

Only the simulator computes hashes. Everything else stores and compares them as opaque strings.

- `replay_hash` is the SHA-256, lowercase hex, of these bytes in order: the UTF-8 text `gt3-replay-1`, a newline, `sim_version`, a newline, the request serialized by the simulator with every default filled in and `record_replay` removed, a newline, then for each car in order every frame integer as a little-endian i32, then the events array serialized as JSON.
- `result_hash` is the SHA-256 of: `gt3-result-1`, a newline, `sim_version`, a newline, the same normalized request, a newline, then the classification array serialized as JSON, then the fastest lap serialized as JSON (`null` when no lap was completed).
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
