# Brief: Phase 2b, standard driver and tracks (driver-engineer)

You are the driver-engineer for Paddock. Work in the git worktree `/Users/jakekang/projects/paddock/.worktrees/sim` on branch `track/sim` (the simulator track; the sim-engineer has finished its part and is not editing while you work). Unattended; nobody answers questions.

Read first, in full: `CLAUDE.md`, `SPEC.md` ("Simulation", especially "Standard driver" and "Tracks", and "Benchmark design"), `BUILD.md` ("Operating rules", "Phase 2", and skim Phases 3 and 4, which build on your work), `schemas/SIM_API.md`, `schemas/track.schema.json`, `crates/sim-core/PHYSICS.md` (the car model you are driving, exactly), `crates/sim-core/src/driver/README.md` and `mod.rs` (the interface you implement), and the track module's API.

Every shell command: `source scripts/env.sh && ...` from the worktree root.

## You own

`crates/sim-core/src/driver/**` and `tracks/**`. Nothing else. If the physics, the runner, or the interface is wrong or missing something you need, do not edit it: write down exactly what you need (with a failing example) in your report, or, if it blocks you, stop and report early so the sim-engineer can fix it. Do not work around a physics bug by special-casing the driver.

## Build

1. **Racing line.** From the track geometry, compute a smooth line that uses the track width (minimum-curvature style optimization or equivalent), keeping a margin so all four wheels stay on track, per car where the car's dimensions matter.
2. **Speed profile.** For each car, from its own `CarSpec`: the fastest speed at each point that respects cornering grip (per-axle, with aero load at that speed, load transfer, and the weaker axle), then forward and backward passes limited by what the car can actually do (drive force by gear and traction, braking by brake capacity, bias, and grip, drag). It must be honest about the car: a profile the car cannot follow fails the gate; one that is too cautious loses lap time and makes design differences invisible.
3. **Controller.** Follows the line and the profile: steering with lookahead and feedforward from curvature, throttle and brake tracking the profile, braking and accelerating at the grip limit rather than at full pedal (QA measured that full brake pedal locks wheels on most setups and lengthens stops, so threshold braking and traction control are the driver's job, using the per-wheel utilization and lock/spin state the step output provides), stability handling for cars that oversteer or understeer at the limit, and recovery when the car is off line, off track, spun, or stopped (rejoin near where it left; the timing rule gives no credit for cut track and off-track surface has less grip).
4. **Identical for every entry.** One controller, no per-design branches or lookup tables keyed on particular designs. All differences in behavior come from the car's own capabilities. It must cope with every valid design, including awkward ones: one gear, gearing far too short or too tall, front-drive with rearward weight, maximum rear wing with no front wing, narrow hard tires with a tier 5 engine, brake bias at either limit.
5. **`theoretical_lap_s`**: the lap time of your speed profile on a flying lap with fresh tires.
6. **Three public tracks** in `tracks/` (schema-valid `Track` files, readable control points): one tight and technical (`kind: "tight"`), one high-speed (`kind: "fast"`), one mixed (`kind: "mixed"`). Give them names and ids. Make them genuinely different in what they reward, because Phase 3 requires the best design for the tight track to differ from the best for the fast track in at least 3 parameters, and requires every parameter to matter somewhere: long straights and fast sweepers on the fast track (power, low drag, gearing for top speed, stability), slow corners, direction changes, and short straights on the tight track (mechanical grip, traction, braking, rotation), and a blend on the mixed one. Lap times roughly 40 to 90 seconds for the reference car. Start line on a straight, at least 30 m from any corner's start or end. Width sensible for two cars side by side (Phase 4 races 8 cars with overtaking).
7. **Seeded track generator** (`generate_track(seed)`): deterministic for a seed (version 1 recorded in the `generator` field), `kind: "generated"`, valid by the simulator's own track validation (no self-intersection, minimum radius respected), varied in length, corner count, and character across seeds, start line on a straight as above, and drivable. It produces the held-out benchmark tracks, so variety and fairness matter: no degenerate ovals, no tracks only one kind of car can finish.

## The gate you are building toward (BUILD.md Phase 2)

qa-verifier judges it from a fresh context. Make it true and test it yourself.

- The reference car (`schemas/examples/design.reference.json`) completes 10 clean laps on each public track (clean: no off-track, spin, or contact incidents).
- Its lap time is within 3% of the theoretical speed-profile lap time (flying laps).
- 500 random valid designs: at least 99% finish 3 laps on every public track.
- 50 generated tracks: the reference car finishes all of them.

Also keep in view what later phases need from you: lap time must respond to every design parameter (Phase 3 measures 0.5% sensitivity per parameter), and the per-step cost of the controller must leave room for 8 cars at 200x real time on WASM (Phase 4). Report your steps per second.

Use the native time-trial example for fast iteration, and write tests in `crates/sim-core` for the line, the profile (the car can follow it), the controller, the generator (many seeds valid and drivable), and the gate items at reduced scale so they run in the normal test pass. `cargo fmt`, clippy with `-D warnings`, `cargo test --workspace --release`, `scripts/build-wasm.sh && node crates/sim-wasm/smoke.mjs`, and `./check.sh quick` must pass.

## Rules

- Deterministic: no wall time, no global state, the seed is the only randomness.
- No faking: no ignored tests, no weakened thresholds, no hard-coded lap times.
- If stuck on one problem after two real attempts, you may ask for a second opinion with `scripts/ask-codex.sh "question with file paths and the failing output"` (read-only reviewer; verify what it says).
- Commit small and often on `track/sim`, plain human messages, no AI attribution. Never push.

## Final report

1. What was built (line, profile, controller, tracks with length and character, generator)
2. Evidence: your own numbers for each gate item (per track: reference lap times over 10 laps, incidents, theoretical lap, percent difference; the 500-design finish rate per track with the designs that failed and why; the 50 generated tracks), and steps per second
3. A first look at sensitivity: lap-time change on each track for a one-step change in each design parameter from the reference car
4. Decisions the brief did not settle
5. Anything you need from the physics, runner, or interface (with a failing example), and known gaps for Phase 4 (overtaking, traffic)
