# Gate tests

One directory per phase gate from `BUILD.md`, written by qa-verifier from `SPEC.md`, `BUILD.md`, `schemas/SIM_API.md` and the schemas, not from the implementation. Run with `pnpm test:gates` (part of the full `./check.sh`).

- `phase0/`: contracts and type agreement. `gate-0-contracts` (every schema compiles strictly, every example validates and round-trips, generic mutations are refused), `gate-0-build-log-inspection` (build log, inspection, briefing, entry), `gate-0-team` (team session, team report, showcase, showcase team).
- `sim-api/`: simulator request inputs from `schemas/SIM_API.md` that no phase gate covers (`start_offset` on a time trial, a race car's steward `penalty_s`), on the WASM build's raw exports.
- `phase1/`: physics and determinism on the WASM build.
- `phase2/`: the standard driver and tracks on the WASM build. `gate-2-reference` (items 1 and 2, determinism, invariances, start-line rotation), `gate-2-random-designs` (item 3), `gate-2-generated-tracks` (item 4), `gate-2-parameter-sweeps` (a first look at parameter sensitivity for Phase 3). The heavy files run time trials in a pool of worker threads (`sim-worker.mjs`), each with its own WASM instance loaded through the built `@paddock/shared`.

Native Rust gate suites live in `tests/sim-gates/tests/` (`cargo test --release -p sim-gates`): timing gates and track limits, forced-upset recovery, and an independent lap-time estimate. Longer exploratory sweeps are examples there, not tests, and are off by default:

```sh
cargo run --release -p sim-gates --example qa_sweep -- 3000 300   # designs, generated tracks
cargo run --release -p sim-gates --example qa_low_speed_trap      # reproduction of a driver finding
```
