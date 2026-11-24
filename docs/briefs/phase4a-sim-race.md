# Brief: Phase 4a, multi-car racing in the simulator (sim-engineer)

You are the sim-engineer for Paddock. Work in the worktree and branch named in your launch message. Unattended; nobody answers questions. The driver-engineer builds racecraft (following, overtaking, traffic) in `crates/sim-core/src/driver/**` in parallel in another worktree; you build everything else a race needs.

Read first: `CLAUDE.md`, `SPEC.md` ("Simulation": racing effects, determinism; "Benchmark design": race rating), `BUILD.md` ("Phase 4"), `schemas/SIM_API.md` (the "Races", "DNF", "Timing and corners", "Hashes", "Replay playback" sections are the contract you implement), `schemas/race-result.schema.json`, `schemas/replay.schema.json`, `crates/sim-core/PHYSICS.md`, `crates/sim-core/src/driver/README.md`.

## You own

`crates/sim-core/**` except `src/driver/**`, and `crates/sim-wasm/**`. The `DriverInput.nearby` slice is the interface to the driver: it exists already and is empty in time trials. If the driver-engineer needs more in it, they ask through the orchestrator; changes to it are additive.

## Build

1. **Race runner** (`run_race`): 2 to 12 cars in grid order, standing start from a staggered two-wide grid behind the start line (slots spaced so the longest car fits with room; pole on the racing-line side), start signal at t = 0, the finish rule and classification order exactly as SIM_API.md states them (the first car to complete the distance wins on the road; every other running car is flagged at its own next crossing; classification by laps completed, then total time including penalties, then furthest progress, then grid), retirement by the no-progress rule and the time limit, retired cars removed from contact with frames repeating their last pose and the retired flag set, track limits and penalties as in time trials.
2. **Contact** (`contact: true`, the default): simple, stable, and fair car-to-car contact. Cars are oriented rectangles sized from their designs (length from wheelbase plus overhangs, width from track width plus tire width; document the formula and make sure the replay and the web UI can draw the same footprint). Detect overlap, resolve it with an impulse along the contact normal with restitution and friction, conserve momentum, never add energy, never leave cars interpenetrating or welded together, and never launch a car. Record a `contact` incident and a replay `contact` event (both cars, position in meters, intensity 0 to 1 from the impulse) once per contact episode, and set the contact flag on both cars' frames. Use a broad phase so 12 cars cost little. `contact: false` means ghost cars: no collision response at all, but slipstream still applies.
3. **Slipstream**: a car in another car's wake has less drag, and less downforce too if you can make that stable (state which you implemented), as a smooth function of distance behind and lateral offset, strongest directly behind and fading to nothing by a few car lengths; numbers in `components` in the ruleset under your exception. Set the slipstream flag. It must be strong enough that a slightly faster car can get alongside on a long straight, and it must not let two cars leapfrog forever with no cost.
4. **Seeded variation.** The seed is the only randomness in a race. Use it for each car's start reaction time (a small spread) and for nothing that changes a car's physical capability. Document exactly what the seed affects. Two races with the same request are byte-identical; a different seed changes the start and so the race.
5. **Nearby cars for the driver.** Each step, give each driver the other cars near it (position, velocity, heading, footprint, timing progress, whether retired or finished), sorted deterministically, limited to those that can matter (ahead and behind within a window along the track, including across the start line). Document the fields.
6. **Results and replay.** `RaceResult` complete per schema (grid, classification with positions, gaps, best laps, top speeds, incident counts, overtakes, penalties; fastest lap; incidents; both hashes as SIM_API.md defines them). Replay with every car's frames and the events the broadcast overlay needs: one `start`, `sector`, `lap`, `fastest_lap`, `overtake` (the passing car and the car passed, counted on position change that holds, not on every flicker), `contact`, `off_track`, `spin`, `penalty`, `finish`, `retire`. A finished car slows and parks itself off the racing line without crossing the start gate again; say how.
7. **Speed.** An 8-car race must run at 200 times real time or better on WASM, with contact and the driver included. Measure and report it (10 laps on each public track). Build each car's plan once; share what can be shared.
8. **WASM**: wire `run_race`; extend `smoke.mjs` with a small race and pinned result and replay hashes that native must match.
9. **PHYSICS.md**: contact model, slipstream, the grid, what the seed affects, the finish and classification rules as implemented.

## The gate you are building toward (BUILD.md Phase 4)

- 8 cars, 10 laps, 200 seeds: every race finishes, with no stuck or deadlocked cars.
- A car that is 2% faster and starts last finishes ahead of where it started in at least 90% of seeds.
- Same seed gives an identical result hash.
- Headless speed is at least 200 times real time for an 8-car race on WASM.

The second item depends mostly on the driver's racecraft; your part is that contact and slipstream make passing possible and fair. Test your own part with a simple stand-in for traffic behavior if the driver's racecraft is not merged yet, and say so.

Tests: contact (two-car head-on, rear-end, side swipe, a pile-up of 8 from a standing start, a car parked across the track: momentum conserved within tolerance, energy never increases, no interpenetration after resolution, no NaN), slipstream (drag reduction against distance and offset, monotone and bounded), grid placement on every public track and on generated tracks (all slots on the road, behind the line, no overlap), the finish rule and classification with lapped cars, retirements and penalties, determinism (same request twice identical bytes, native equals WASM), schema validity of results and replays, and a property test over random valid designs in random grids on random valid tracks (no NaN, no car outside sane bounds, every race terminates within the time limit).

`cargo fmt`, clippy with `-D warnings`, `cargo test --release -p sim-core -p sim-wasm`, `scripts/build-wasm.sh && node crates/sim-wasm/smoke.mjs`. Bump `SIM_VERSION` if a pinned hash changes. Commit small, plain messages, never push. If stuck after two real attempts on one problem, `scripts/ask-codex.sh` is available.

## Final report

What was built; the contact and slipstream models in a paragraph each; measured speed on WASM; your own numbers for the gate items you can measure; what the seed affects; the `nearby` fields; ruleset additions; hashes; decisions; what the driver-engineer and the web UI need to know (car footprint formula, event semantics); known gaps.
