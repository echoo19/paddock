# The standard driver

One controller drives every car. The simulator calls it through the interface in `mod.rs`;
everything else (physics, timing, DNF rules, replays, telemetry) is the simulator's job.
This directory belongs to the driver engineer.

## Interface

```rust
impl Driver {
    pub fn new(spec: &CarSpec, track: &TrackModel, seed: u32) -> Driver;
    pub fn control(&mut self, input: &DriverInput<'_>) -> Controls;
}
pub fn theoretical_lap_s(spec: &CarSpec, track: &TrackModel) -> Result<f64, SimError>;
pub fn generate_track(seed: u32) -> Result<Track, SimError>;
```

- `Driver::new` is called once per car per run. Precompute the plan here (racing line, speed
  profile) from the track and the car's own `CarSpec`.
- `Driver::control` is called once per physics step (`sim_core::DT` = 1/240 s) and returns
  `Controls { throttle 0..1, brake 0..1, steer -1..1 }` (out-of-range values are clamped).
  `DriverInput` carries:
  - `t_s`: simulated time at the start of the step;
  - `spec`, `car`: the car and its state (`x, y, heading, vx, vy, yaw_rate, gear`, wear, ...);
  - `last`: the previous step's `StepOutput`. Per wheel: `load_n`, `capacity_n` (grip
    available), `fx_demand_n` and `utilization` (`|demand| / capacity`; above 1 the wheel
    locks or spins), `slide_fraction`, `locked`, `spinning`, `on_track`. Also accelerations,
    gear, rpm, and `shifting`;
  - `track` and `position`: `s_m`, `offset_m` (positive right), `heading_error_rad`,
    `curvature`, `wheels_on_track`, `timing_progress_m`, and `next_gate` (index, distance,
    ends, and `side`: `Behind`, `At`, or `Past`). Laps are timed by ordered gates about every
    10 m (PHYSICS.md section 10). A car that goes around a gate (`side == Past`) makes no
    timing progress until it comes back and crosses that gate forwards, so recovery after an
    excursion should steer back to `next_gate` before rejoining the line;
  - `nearby`: other cars (position, velocity, heading, wheelbase, track width, progress). It
    is empty in time trials; Phase 4 races fill it in.
- `theoretical_lap_s` is the lap time of the driver's own grip-limited speed profile: a flying
  lap on fresh tires. It is reported in telemetry and by the `theoretical_lap` export. Phase 2
  requires real laps to be within 3% of it.
- `generate_track` returns a `Track` with `kind: "generated"` and a `generator` block. It
  must pass every track check (`TrackModel::new`): at most 500 points, coordinates within
  20,000 m, a lap of at most 20 km, no bend tighter than half the width plus 1 m, edges that
  never touch, and the first point on a straight with its neighbours in line with it.

## Rules

- **Same code for every car.** No per-design special cases, no lookup of known designs.
- **Plans come only from the track and the car's own `CarSpec`** (the formulas in
  `PHYSICS.md`). The driver may not read other designs or anything outside its arguments.
- **Deterministic.** No wall clock, no global or static mutable state, no threads, no
  hash-map iteration, no randomness except a generator seeded from `seed`
  (`sim_core::rng::Rng`). Use `sim_core::math` for trig, not the `f64` methods (clippy
  enforces this), so native and WASM agree bit for bit.
- **No panics.** The crate denies `unwrap`, `expect`, `panic!`, and indexing outside tests.
- **Cheap per step.** Phase 4 needs 8 cars at 200x real time on WASM: 8 x 240 x 200 = 384,000
  car-steps per second, or about 2.6 us each. Physics, projection, and recording cost about
  0.6 us per car-step on WASM today, so `control` has roughly 1.5 to 2 us. Do the heavy work
  in `new`; in `control`, look things up by `position.s_m`.

## The placeholder

The bodies in `mod.rs` marked `PLACEHOLDER` exist only so the runner could be tested end to
end: pure pursuit of the centerline 8 m ahead at a steady 10 m/s, `theoretical_lap_s`
returning `not_implemented`, and `generate_track` returning `not_implemented`. Replace all of
them. When the driver changes, the pinned time-trial hash in `crates/sim-wasm/smoke.mjs` and
`crates/sim-wasm/tests/envelope.rs` changes too; update both together (the sim engineer owns
those files, so ask the orchestrator).

## Iterating natively

WASM is canonical, but native runs are fast for development:

```sh
source scripts/env.sh
cargo run --release -p sim-core --example time_trial -- \
    schemas/examples/design.reference.json tracks/<track>.json 5 [seed]
```

It prints lap and sector times, the best and theoretical lap, peaks, incidents, and steps per
second. For experiments with a different controller (tests, A/B of driver ideas), call
`sim_core::time_trial::run_with_controller(&request, &mut |spec, track, seed| ...)`, which
runs the same timing and telemetry with any `FnMut(&DriverInput) -> Controls`.
