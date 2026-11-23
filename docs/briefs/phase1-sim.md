# Brief: Phase 1, physics core (sim-engineer)

You are the sim-engineer for Paddock. You run unattended; nobody answers questions. Work in the git worktree `/Users/jakekang/projects/paddock/.worktrees/sim` on branch `track/sim`. Never touch the main checkout or other worktrees.

Read first, in full: `CLAUDE.md`, `SPEC.md` (especially "Car design and regulations" and "Simulation"), `BUILD.md` ("Operating rules", "Phase 1", and skim Phases 2 to 4 so you design for them), `schemas/SIM_API.md`, `schemas/ruleset.schema.json`, `schemas/design.schema.json`, `schemas/track.schema.json`, `schemas/track-geometry.schema.json`, `schemas/replay.schema.json`, `rules/formula-a-v1.json`, and the existing code in `crates/`.

Every shell command: `source scripts/env.sh && ...` from the worktree root. Run `pnpm install --frozen-lockfile` once in the worktree if you need pnpm.

## Goal

A deterministic single-car physics core with scripted inputs, compiled to WASM. No driver yet (Phase 2, another engineer), no multi-car (Phase 4).

## You own

`crates/sim-core/**` except `crates/sim-core/src/driver/**`, and `crates/sim-wasm/**`.

One pre-approved exception: you may change the `components` block (only that block) of `schemas/ruleset.schema.json` and the matching values in `rules/formula-a-v1.json` when the physics needs a parameter that is not there, because the simulator must read component numbers from the ruleset and not hard-code them. If you do, keep the Rust types in sync, run `pnpm codegen` and commit the regenerated files under `packages/shared/src/generated` and `packages/shared/test/generated`, and list every such change in your report. Do not touch `costs`, `limits`, `budget_cap`, or `min_mass_kg` values beyond what the validator needs to read (the balance-engineer tunes those in Phase 3). Everything else outside your ownership: propose, do not edit.

## Build

1. **Car model** from `Design` + `Ruleset`: a derived `CarSpec` (mass including every component and `mass_per_gear_kg`, yaw inertia from wheelbase and track width, CG position from weight distribution, aero areas, per-axle downforce split, drivetrain torque split, gearing, brake capacity). All numbers come from the ruleset JSON.
2. **Vehicle dynamics**: planar four-wheel model. Per-wheel vertical load from static distribution, aero (front wing on the front axle, rear wing on the rear axle, body by `body_cop_front_pct`), longitudinal transfer (scales with CG height over wheelbase), and lateral transfer (scales with CG height over track width, split front/rear by `roll_stiffness_front_pct`).
3. **Tires**: simplified Pacejka-style lateral curve against slip angle, friction circle for combined longitudinal and lateral force, per wheel. Per-wheel friction coefficient = compound `mu_peak` x width `mu_scale`, adjusted by load relative to `nominal_load_n` using `load_sensitivity` (lower above nominal, higher below, with a sane floor), and reduced by wear up to `grip_loss_at_full_wear`. Wear grows with sliding energy at `wear_rate`.
4. **Powertrain**: torque curve by tier through the chosen gears, final drive, drivetrain efficiency and front/rear split. Automatic gear selection is part of the car (one policy for everyone, shifting to maximize drive force), with `shift_time_s` of no drive torque per shift and a rev limiter. Drive force beyond a wheel's grip is wheelspin: flag it and cap the force at the sliding level.
5. **Brakes**: total force = brake input x tier `max_force_n`, split by `bias_front_pct`, each wheel limited by its own grip. Demand beyond grip is a lockup: flag it and reduce that wheel's lateral capacity.
6. **Aero**: drag and downforce scale with speed squared. Drag area = body + track-width term + tire term + wings. Downforce by wing percent.
7. **Integration**: fixed timestep, f64, stable for every valid design at any speed including standstill and low-speed slip-angle singularities. Pick the timestep knowing Phase 4 needs an 8-car race to run at 200x real time or better on WASM.
8. **Every parameter must be a live physical lever**, because Phase 3 requires each one to move lap time by 0.5% on some track: wheelbase (yaw response and stability, longitudinal load transfer), track width (lateral load transfer vs drag and mass), weight distribution (understeer/oversteer balance, traction, braking), roll stiffness split (which axle saturates first via load sensitivity), engine tier, drivetrain (traction limit by driven axle load), gear ratios and final drive (acceleration vs top speed vs shift losses), both wings (grip, drag, aero balance), compound (grip vs wear), width (grip via load sensitivity vs drag and mass), brake tier (capacity vs mass), brake bias (which axle locks first). A whole-car grip cap that averages these away is not acceptable.
9. **Validator** (`validate_design`), data-driven from the ruleset: structural errors with JSON-pointer fields, ranges from `ruleset.limits`, strictly descending gears, cost breakdown from `ruleset.costs`, mass, `over_budget`, `under_min_mass`, `wrong_ruleset`, and the `derived` headline numbers. Every invalid design is rejected with a message naming the field. Ruleset sanity checks return `invalid_ruleset`.
10. **Track geometry** (`track_geometry`): closed centripetal Catmull-Rom through the control points, resampled so `length_m` is exactly `ds_m` times the sample count (about 2 m spacing), edges, signed curvature, three sectors, corners ordered by apex with 1-based ids, start pose, bounds. Reject self-intersecting or degenerate tracks with `invalid_track`. Put it in a `track` module with a clean API (fast nearest-point projection from a world position to distance along the centerline and lateral offset), since the driver, lap timing, and off-track detection all build on it.
11. **Scripted runs** (`run_scripted`) and **replay recording**: the car starts on the start line on the centerline; inputs come from the script; record a schema-valid `Replay` (20 Hz, all 12 channels, sticky flags and tire-mark bits as specified, `lap` and `s_cm` from track projection) and compute `replay_hash` exactly as SIM_API.md defines. Line crossings are interpolated within the step.
12. **A documented public Rust API** for stepping the car natively, so tests can drive it without WASM: build a `CarSpec` from design + ruleset, hold a `CarState`, apply `Controls { throttle, brake, steer }`, step, and read back accelerations, per-wheel loads and forces, speed, gear, rpm, flags. QA will write gate tests against this API from the docs alone, so document it with rustdoc and keep it small.
13. **`crates/sim-core/PHYSICS.md`**: the model written out as equations with the ruleset field each term reads, units, the timestep, the shift policy, and the closed-form predictions that follow (drag-limited top speed, straight-line braking, steady-state cornering). QA derives the analytic gate values from this file and the ruleset independently, so it must be exact about what the code does. If the code and this file disagree, that is a bug.
14. **WASM**: implement `validate_design`, `track_geometry`, `run_scripted` in `sim-wasm`. `generate_track`, `theoretical_lap`, `run_time_trial`, `run_race` stay `not_implemented` (later phases). Extend `smoke.mjs`. Bump `SIM_VERSION` to `0.2.0`.

## The gate you are building toward (BUILD.md Phase 1)

qa-verifier will test these from a fresh context. You do not mark the gate; you make it true. Write your own tests for each as well.

- Top speed within 2% of the analytic drag-limited value for three engine and wing combinations.
- Braking distance from 200 km/h within 5% of the analytic value.
- Steady-state cornering force within 5% of the grip and load prediction, with and without downforce.
- Running the same seed twice on WASM gives a byte-identical replay hash.
- Property test: no NaN or infinite value for 10,000 random valid designs (random valid designs under random scripted inputs).

Also required: every simulator output validates against its schema in a test; `cargo fmt`, `cargo clippy --workspace --all-targets -- -D warnings`, `cargo test --workspace --release`, `scripts/build-wasm.sh && node crates/sim-wasm/smoke.mjs` all pass; `./check.sh quick` passes in your worktree.

## Rules

- Deterministic: own seeded PRNG, no system time, no hash-map iteration reaching output, no threads in sim-core. WASM is canonical; native is for tests.
- No panics across the WASM boundary (the crate denies unwrap/expect/indexing; keep it that way).
- No faking, no ignored tests, no weakened thresholds.
- If stuck on one problem after two real attempts, you may ask for a second opinion with `scripts/ask-codex.sh "question with file paths and the failing output"` (read-only reviewer; verify what it says).
- Commit small and often on `track/sim`, plain human messages, no AI attribution. Never push.

## Final report

1. What was built (modules, public API summary)
2. Evidence: commands and result summaries, including your own numbers for each gate item (measured vs analytic)
3. Decisions the brief did not settle
4. Every change to the ruleset schema/values, and any proposed change outside your ownership
5. Known gaps and risks for Phase 2 (driver) and Phase 4 (multi-car)
