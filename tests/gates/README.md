# Gate tests

Acceptance tests for each stage of the build, written against the schemas and `schemas/SIM_API.md` rather than the implementation. Run with `pnpm test:gates` (part of `./check.sh`).

- `phase0/`: schemas and examples, team sessions, reports and showcases.
- `sim-api/`: simulator request inputs on the WASM build's raw exports.
- `phase1/`: physics and determinism on the WASM build.
- `phase2/`: the standard driver and tracks. Heavy files run time trials in a pool of worker threads (`sim-worker.mjs`), each with its own WASM instance.
- `phase3/`: rules and balance. Re-scores the balance data, then measures each item with its own definitions (`support.mjs`) and design generator (`support/designs.mjs`).
- `phase4/`: multi-car racing. Race speed is `gate-4-speed.serial.ts`, which runs alone.
- `phase5/`: server, storage and MCP, on the built `gt3` command.
- `phase8/`: team sessions, seats, channels, noisy instruments, detection, teamwork figures and showcase bundles, on the built `gt3` command. The browser half is `tests/e2e/gate-8-showcase*.spec.ts`.
- `phase9/`, `phase10/`, `phase11/`: transcript analysis, the driver instinct, and the driver lab.
- `support/`: the WASM worker pool, a seeded generator of valid designs, a reader for exported showcase folders (`bundle.ts`), a client that starts `gt3` and speaks MCP to it without the server's SDK (`product.ts`), and what a seat is shown of a noisy test (`shown.ts`), worked out from the schema's rule.

## Server suites

The suites in `phase5/` and later need the build (`scripts/build-wasm.sh`, `pnpm build`): they run `packages/cli/dist/bin.js`. Each file starts and stops its own server with a data directory under `.tmp/qa/`. Server output goes to `.tmp/qa/<name>-<id>/server-*.log`, and calls slower than five seconds to `slow-calls.log` beside it.

Some tests wait on the product's own clocks (seat timeouts of 4 or 5 seconds). They allow for a busy machine but not a sleeping one; on a laptop, keep it awake.

## Known-failing items

Six gate items fail and stay in the suite as `it.fails` tests with their thresholds unchanged, so a fix turns them red: two balance items in `phase3/`, the plan-blind overtaking pair on each public track in `phase4/`, and one instinct solo lap in `phase10/`. Their titles start with `KNOWN FAILING` and say what the finding is (`support/known-failing.ts`). Every run ends with a list of them (`support/known-failing-reporter.ts`), and `known-failing.test.ts` fails if anything else in `gates/` or `golden/` is marked expected-to-fail, skipped, focused or left as a todo. A green run does not mean every gate passes.

## Commands

```sh
pnpm --filter @gt3/tests run test:gates    # gates, golden and exploit suites, in parallel
pnpm --filter @gt3/tests run test:speed    # race speed alone; run it when nothing else is running
```

The speed bar is 200 times real time on every public track. Under heavy load the best race falls below it, which says nothing about the simulator.

Measurement scripts (not tests; they write every run to `artifacts/gates/`):

```sh
node tests/gates/phase3/measure.mjs pool|sweep|random|local|extras
node tests/gates/phase3/tight-oval.mjs                  # the known exception to the lap-time bound
node tests/gates/phase4/measure.mjs faster|controls|finish|plan [--seeds 200] [--tracks long-reach] [--only name]
node tests/gates/phase4/tables.mjs                      # tables from what measure.mjs wrote
node tests/gates/phase4/speed-bench.mjs [--reps 5]      # run it alone
```

`GT3_QA_WORKERS` sets the worker pool size (default half the cores, 2 to 6).

Native Rust gate suites live in `tests/sim-gates/tests/` (`cargo test --release -p sim-gates`). Longer sweeps are examples there, off by default:

```sh
cargo run --release -p sim-gates --example qa_sweep -- 3000 300
cargo run --release -p sim-gates --example qa_low_speed_trap
```
