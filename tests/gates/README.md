# Gate tests

One directory per phase gate from `BUILD.md`, written by qa-verifier from `SPEC.md`, `BUILD.md`, `schemas/SIM_API.md` and the schemas, not from the implementation. Run with `pnpm test:gates` (part of the full `./check.sh`).

- `phase0/`: contracts and type agreement. `gate-0-contracts` (every schema compiles strictly, every example validates and round-trips, generic mutations are refused), `gate-0-build-log-inspection` (build log, inspection, briefing, entry), `gate-0-team` (team session, team report, showcase, showcase team).
- `sim-api/`: simulator request inputs from `schemas/SIM_API.md` that no phase gate covers (`start_offset` on a time trial, a race car's steward `penalty_s`), on the WASM build's raw exports.
- `phase1/`: physics and determinism on the WASM build.
- `phase2/`: the standard driver and tracks on the WASM build. `gate-2-reference` (items 1 and 2, determinism, invariances, start-line rotation), `gate-2-random-designs` (item 3), `gate-2-generated-tracks` (item 4), `gate-2-parameter-sweeps` (a first look at parameter sensitivity for Phase 3). The heavy files run time trials in a pool of worker threads (`sim-worker.mjs`), each with its own WASM instance loaded through the built `@paddock/shared`.
- `phase3/`: rules and balance on the WASM build. `gate-3-balance` checks the balance engineer's data as a claim (every candidate car re-scored to the millisecond, each winner the best of the re-scored pool, the random sample regenerated from its seed), then measures the gate items with QA's own rules (`support.mjs`: what "differs", "at a bound" and "alive" mean) and QA's own design generator (`support/designs.mjs`). The optimizer search is not repeated. Items 2 and 3 are red on the frozen ruleset.
- `phase4/`: multi-car racing on the WASM build. `gate-4-racing` runs the four gate items: 200 seeds on each public track, a car 2.00% faster on solo pace starting last (built four ways on each track, `scenarios.mjs`), result hashes, and race speed (`speed-bench.mjs` in its own process). A fifth pair, two unrelated legal cars 2% apart on the stopwatch whose theoretical laps nearly agree, is kept apart as a finding and is red on simulator 0.6.0.
- `support/`: a pool of worker threads over the raw WASM exports and QA's seeded generator of valid designs, shared by the phase 3 and 4 suites and the measurement scripts.

Measurement scripts (not tests; they write every run to `artifacts/gates/` so the report's tables can be recomputed):

```sh
node tests/gates/phase3/measure.mjs pool|sweep|random|local|extras
node tests/gates/phase3/tight-oval.mjs                  # the known exception to the lap-time bound
node tests/gates/phase4/measure.mjs faster|controls|finish|plan [--seeds 200] [--tracks long-reach] [--only name]
node tests/gates/phase4/tables.mjs                      # the tables, from what measure.mjs wrote
node tests/gates/phase4/speed-bench.mjs [--reps 5]      # run it alone, and note the load
```

`PADDOCK_QA_WORKERS` sets the worker count of the pool (default half the cores, 2 to 6).

Native Rust gate suites live in `tests/sim-gates/tests/` (`cargo test --release -p sim-gates`): timing gates and track limits, forced-upset recovery, and an independent lap-time estimate. Longer exploratory sweeps are examples there, not tests, and are off by default:

```sh
cargo run --release -p sim-gates --example qa_sweep -- 3000 300   # designs, generated tracks
cargo run --release -p sim-gates --example qa_low_speed_trap      # reproduction of a driver finding
```
