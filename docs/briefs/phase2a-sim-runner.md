# Brief: Phase 2a, time-trial runner and driver interface (sim-engineer)

You are the sim-engineer for Paddock, continuing in `/Users/jakekang/projects/paddock/.worktrees/sim` on branch `track/sim`. Start with `git merge build/v1`. Unattended; nobody answers questions.

Phase 2 is "standard driver and tracks". The driver itself, the three public tracks, and the track generator belong to the driver-engineer, who starts as soon as you finish this. Your part is everything around the driver that is simulator, so the driver-engineer only has to write driving.

## You own

`crates/sim-core/**` except `src/driver/**`, and `crates/sim-wasm/**`. One pre-approved exception for this task only: you create the initial skeleton of `crates/sim-core/src/driver/mod.rs` (the interface the runner calls, with placeholder bodies). After this task that directory belongs to the driver-engineer and you do not edit it again.

## Build

1. **Driver interface.** Define, in `src/driver/mod.rs`, the smallest interface the runner needs, documented with rustdoc so the driver-engineer can implement it from the docs:
   - a constructor that takes the car (`CarSpec`), the track (`TrackModel`), and a seed, and may precompute a plan (racing line, speed profile);
   - a per-step control function that receives the car's state, the previous step's output (accelerations, per-wheel load, capacity, demand or utilization, lock and spin state, gear, rpm), the car's track projection (distance along the centerline, lateral offset, heading error, whether each wheel is on track), the simulated time, and a slice of nearby cars (position, velocity, heading, dimensions, progress), which is empty in time trials and is what Phase 4 racing will fill in; it returns `Controls`;
   - `theoretical_lap_s(spec, track)`: the lap time of the driver's own speed profile, flying lap, fresh tires;
   - `generate_track(seed) -> Track`.
   The control function must have no access to wall time or global state, so runs stay deterministic. Placeholder bodies: a trivial controller that follows the centerline slowly (just enough to test the runner end to end), `theoretical_lap_s` returning a clearly-wrong sentinel error, `generate_track` returning `not_implemented`. Mark each placeholder so nobody mistakes it for the real driver.
2. **Time-trial runner** (`run_time_trial`): standing start on the line, steps the car with the driver's controls, applies the timing rule you built in the fix round, ends on laps completed, DNF by the no-progress rule, or the time limit, all exactly as SIM_API.md says. Records the replay and computes `replay_hash`.
3. **Telemetry assembly**, complete and schema-valid per `telemetry.schema.json` and the SIM_API.md "Timing and corners" rules: laps with sector times, top and minimum speed, per-lap tire wear; best lap; `theoretical_lap_s`; peak lateral, braking, and acceleration g; final tire wear; per-corner entry, minimum, and exit speed and time for the complete traversals that belong to the best lap (corner ownership by apex); incidents (off track, spin, lockup, wheelspin, stall) with time, lap, and distance, de-duplicated so one long lockup is one incident; and the `trace` channels on the best lap sampled by distance.
4. **WASM**: wire `run_time_trial`, `theoretical_lap`, and `generate_track` through `api.rs` and `sim-wasm` to the runner and the driver interface, with the usual envelopes. Extend `smoke.mjs` with a time trial on `schemas/examples/track.example.json` using the placeholder driver.
5. **Docs**: add a "Time trials and telemetry" section to PHYSICS.md (how each telemetry number is measured), and a short `crates/sim-core/src/driver/README.md` stating the interface contract, what the driver may and may not do (same code for every car, plans only from the track and the car's own `CarSpec`, no per-design special cases, deterministic), and how to run a time trial natively for fast iteration.
6. A small native example or test helper (`cargo run --release -p sim-core --example time_trial -- <design.json> <track.json> <laps>`) that prints lap times, the theoretical lap, incidents, and steps per second, so the driver-engineer can iterate quickly without WASM.

## Acceptance

Tests for the runner, timing, DNF rules, corner ownership, incident de-duplication, and telemetry schema validity (using the placeholder driver); a determinism test (same request twice gives identical bytes; same hash natively and on WASM); `cargo fmt`, clippy with `-D warnings`, `cargo test --workspace --release`, `scripts/build-wasm.sh && node crates/sim-wasm/smoke.mjs`, `./check.sh quick`. Bump `SIM_VERSION` only if a hash changes. Commit small, plain messages, never push.

## Report

The interface (signatures), what telemetry is measured how, evidence, decisions, proposed changes, and anything the driver-engineer should know (limits of the placeholder, per-step cost budget for Phase 4's 200x real time with 8 cars).
