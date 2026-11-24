# Brief: Phase 4b, racecraft for the standard driver (driver-engineer)

You are the driver-engineer for Paddock. Work in the worktree and branch named in your launch message. Unattended; nobody answers questions. The sim-engineer is building the race runner, contact, and slipstream in parallel; you build how the standard driver behaves around other cars.

Read first: `CLAUDE.md`, `SPEC.md` ("Simulation", "Benchmark design": race rating), `BUILD.md` ("Phase 4"), `schemas/SIM_API.md` (races, track limits, gates), `crates/sim-core/PHYSICS.md` (including the contact and slipstream sections once they exist), `crates/sim-core/src/driver/README.md`, and your own driver code.

## You own

`crates/sim-core/src/driver/**` and `tracks/**`. The other cars arrive in `DriverInput.nearby`. If you need a field that is not there, ask through your report (or early, if it blocks you); do not edit the runner.

## Build

One controller still drives every car, with no per-design special cases: all racecraft decisions come from the track, the car's own capabilities, and what it can see in `nearby`.

1. **Following.** Never drive into the car ahead: adapt speed to the gap and closing rate, brake earlier behind a slower car, hold a safe gap through corners. No rear-ending under braking on lap 1.
2. **Overtaking.** A faster car must be able to pass: use the slipstream on straights, pull out, pick the side by where the next corner goes and where the other car is, out-brake into a braking zone when alongside, take an offset line through the corner and give room, complete the pass and return to the line. Abort cleanly when the pass is not on. A car that is only slightly faster (the gate uses 2%) starting last must gain places in at least 90% of seeds over 10 laps with 8 cars, so passing has to actually work, not just be attempted.
3. **Being overtaken and defending.** Hold a predictable line; do not weave or swerve into a car alongside; leave a car's width when a car is alongside. Light, legal defense at most (one move). A lapped car lets leaders through at the first safe place and loses as little time as it can.
4. **Starts.** Launch from the grid with traction control, hold your lane to the first corner, sort out three-wide situations without contact where possible.
5. **Hazards.** Slow or stopped cars, spinning cars, retired cars left on the road, cars rejoining from the grass: avoid them, yield when rejoining, never rejoin across the track into traffic. Recovery maneuvers check for traffic. No U-turns into the racing line.
6. **No deadlocks.** Two cars side by side must never slow each other to a stop; a queue behind a slow car must still make progress; mutual yielding must resolve by a deterministic rule. A race with 8 cars over 10 laps must finish in every one of 200 seeds with no stuck car.
7. **Track limits still apply**: all four wheels off costs 5 s. Overtaking and avoiding do not use the grass as road.
8. **Determinism and cost.** Decisions depend only on `DriverInput`. Per-step cost must leave room for 8 cars at 200 times real time on WASM (report steps per second with 8 cars). Share the racing line between cars of equal width; build each car's plan once.

## The gate you are building toward (BUILD.md Phase 4)

- 8 cars, 10 laps, 200 seeds: every race finishes, with no stuck or deadlocked cars.
- A car that is 2% faster and starts last finishes ahead of where it started in at least 90% of seeds.
- Same seed gives an identical result hash.
- Headless speed is at least 200 times real time for an 8-car race on WASM.

Until the real race runner is merged into your branch, build and test against whatever multi-car stepping exists (ask the orchestrator for the current state in your launch message), and re-run everything on the real runner before you report. Time trials must be unaffected: with an empty `nearby`, the driver's outputs must be identical to before (prove it with a hash or an exact comparison), so Phase 2's numbers and Phase 3's balance stay valid.

Tests: following without contact; a pass on each public track's main straight by a car a few percent faster; a 2%-faster car from last on the grid over many seeds (report the fraction that gains places, and the distribution of places gained); lapping; a stopped car on the racing line; a car rejoining; three-wide into turn one; a 12-car grid; 8 identical cars (no deadlock, little contact); races on generated tracks. Count contacts and track-limits penalties per race and report them: a field that crashes its way through is not racecraft.

`cargo fmt`, clippy with `-D warnings`, `cargo test --release -p sim-core -p sim-wasm`. Commit small, plain messages, never push. If stuck after two real attempts on one problem, `scripts/ask-codex.sh` is available.

## Final report

What was built; your numbers for each gate item (finish rate over 200 seeds per track, the 2%-faster result with places gained, contacts and penalties per race, steps per second with 8 cars); proof that time trials are unchanged; decisions; what you need from the runner; known gaps.
