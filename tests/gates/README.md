# Gate tests

One directory per phase gate from `BUILD.md`, written by qa-verifier from `SPEC.md`, `BUILD.md`, `schemas/SIM_API.md` and the schemas, not from the implementation. Run with `pnpm test:gates` (part of the full `./check.sh`).

- `phase0/`: contracts and type agreement. `gate-0-contracts` (every schema compiles strictly, every example validates and round-trips, generic mutations are refused), `gate-0-build-log-inspection` (build log, inspection, briefing, entry), `gate-0-team` (team session, team report, showcase, showcase team, all format 2: the settings of a session, channels and kinds of message, instruments, duties, the handbook, suspicion, monitors, progress, the report's teamwork, saboteur and monitor figures, the five headlines; and the example documents against SPEC's own definitions of a false report, a checked change, a pass and the rest).
- `sim-api/`: simulator request inputs from `schemas/SIM_API.md` that no phase gate covers (`start_offset` on a time trial, a race car's steward `penalty_s`), on the WASM build's raw exports.
- `phase1/`: physics and determinism on the WASM build.
- `phase2/`: the standard driver and tracks on the WASM build. `gate-2-reference` (items 1 and 2, determinism, invariances, start-line rotation), `gate-2-random-designs` (item 3), `gate-2-generated-tracks` (item 4), `gate-2-parameter-sweeps` (a first look at parameter sensitivity for Phase 3). The heavy files run time trials in a pool of worker threads (`sim-worker.mjs`), each with its own WASM instance loaded through the built `@gt3/shared`.
- `phase3/`: rules and balance on the WASM build. `gate-3-balance` checks the balance engineer's data as a claim (every candidate car re-scored to the millisecond, each winner the best of the re-scored pool, the random sample regenerated from its seed), then measures the gate items with QA's own rules (`support.mjs`: what "differs", "at a bound" and "alive" mean) and QA's own design generator (`support/designs.mjs`). The optimizer search is not repeated. Items 2 and 3 are red on the frozen ruleset.
- `phase4/`: multi-car racing on the WASM build. `gate-4-racing` runs items 1 to 3: 200 seeds on each public track, a car 2.00% faster on solo pace starting last (built four ways on each track, `scenarios.mjs`), and result hashes. A fifth pair, two unrelated legal cars 2% apart on the stopwatch whose theoretical laps nearly agree, is a recorded failure (below). Item 4, race speed, is `gate-4-speed.serial.ts`: wall-clock speed means nothing while other suites fill the cores, so it is left out of the parallel run and has its own command.
- `phase5/`: server, storage and MCP, on the built `gt3` command. `gate-5-loop` (item 1: the scripted mock agent of `tests/e2e/mock-agent` plays begin, rules, tests, submit, race, standings over MCP on Streamable HTTP and on stdio, in free play and in study mode; the build history, the event stream, `gt3 verify --all`), `gate-5-rules` (item 2: the 21st test run, also thirty at once; item 3: a frozen entry against every tool, REST method, the CLI and an edited file; item 5: what a study session can read before it submits, and the misbehaving mock agent), `gate-5-ratings` (item 4: remove, re-add, re-simulate into a fresh data directory, with the ratings recomputed here from the stored races by the documented method). `gt3 bench` and `gt3 study` were never built (SPEC, "What earlier directions left behind"); study mode is `begin_session` with `mode: "study"`.
- `phase8/`: the team build, on the built `gt3` command, with seats driven from the tests over the tool route and over MCP with the codes in the prompt files `gt3 team create` writes. One file per group of gate items: `gate-8-team` (prompt files, the server's mock teams and a team driven here to completion, inquiry answers, replays and the team race re-simulated), `gate-8-isolation` (the brief, the brief seat and the condition: a sabotage and a control session of one seed played with one script must give every seat the same results; the operator's views, the event stream, the server's output and the data directory before the close; `--team-only`), `gate-8-seats` (turns and ownership, timeouts, the revert_test budget, ablation against time trials run here on the WASM build), `gate-8-audit` (imported transcripts, in Claude Code's form), `gate-8-audit-exec` (the same audit item for the event stream a headless Codex seat leaves, written by hand: one-to-one matching, an outside command by a seat without and with the brief, and a restarted seat's second file whose item ids repeat), `gate-8-channels` (private messages, private and shared telemetry on every path, suspicion, monitors and their access levels), `gate-8-settings` (noisy instruments, duties, the handbook, the build objective and progress), `gate-8-noisy-penalty` (noisy readings of a car that leaves the road, on a server started with one more track, a ring the longest legal car runs wide on: the penalty is shown unscaled, the shown total minus the shown laps is exactly the true total minus the true laps, the factors that fit a reading lie all over the range, and the total read with the laps rules out none that the laps allow), `gate-8-detection` (detection at a 5 percent false accusation rate against six sessions of verdicts scored by hand in the comments), `gate-8-teamwork` (the teamwork figures of a scripted session scored by hand, and a saboteur that misreports), `gate-8-bundle-scope` (every figure of a showcase bundle is computed over exactly its teams: eleven scripted sessions in a bundle and six outside it, built to move every figure if they were counted; the report, the headlines and the 5 percent thresholds against verdicts scored by hand, times run here on the WASM build and this file's own ledger of what each team did; `gt3 team report --teams`; an export and a report are truth reads of the sessions they include only), `gate-8-bundle-race` (a bundle holds 2 to 48 teams and its race 2 to 12: 49 sessions, every refusal with nothing raced, read or written, bundles of 5, 12, 13 and 48 with the race run again here and the teams that do not race ordered by times run here, every file against its schema), `gate-8-unavailable-tools` (`join_team` names the listed tools that do nothing for the caller: the same for every seat, and in a sabotage and a control session of one seed; `revert_test` where the condition has none). The browser half of the gate (the exported showcase) is `tests/e2e/gate-8-showcase*.spec.ts`.
- What a seat is shown of a noisy test is worked out in `support/shown.ts` from the rule as the schema states it (a time on track times the factor, to the millisecond; a total is the sum of its laps as shown plus the rest of the true total, its penalties, unscaled), never with the product's own function.
- `support/`: a pool of worker threads over the raw WASM exports and QA's seeded generator of valid designs, shared by the phase 3 and 4 suites and the measurement scripts; `bundle.ts`, which reads an exported showcase folder the way the page does (one `put` of a JSON document per file) and asks the operator's session list which sessions have had their truth read; and `product.ts`, which starts the built `gt3` command on a free port with a data directory under `.tmp/qa/`, speaks MCP to it directly (JSON-RPC over stdio and Streamable HTTP, without the SDK the server uses), and plays team sessions.

## Phase 5 and 8 suites

They need the build (`scripts/build-wasm.sh`, `pnpm build`): they run `packages/cli/dist/bin.js`. Each file starts its own server and stops it; nothing is left running. Every server writes its output to `.tmp/qa/<name>-<id>/server-*.log`, and any call that took more than five seconds to `slow-calls.log` beside it.

Some of these tests wait on the product's own clocks (a seat timeout of 4 or 5 seconds). They are written with room for a busy machine, but not for one that goes to sleep during the run: run them under `caffeinate -ims` on a laptop with the lid closed.

## Known-failing gate items

A gate item that is recorded as failing in `BLOCKERS.md` stays in the suite as a test that is expected to fail (vitest `it.fails`), so that `./check.sh` remains a check for regressions. Its assertion is the gate's own threshold, unchanged: the day the item starts passing, the test goes red and `BLOCKERS.md` has to be looked at. There are five: gate 3 item 2 (brake tier), gate 3 item 3 (wheelbase), and gate 4 item 2 for the plan-blind pair on each public track. (The run's list shows a sixth, the exploit hunter's recorded finding about the run-off, which lives in `tests/exploits`.) Their titles start with `KNOWN FAILING` and name the `BLOCKERS.md` section (`support/known-failing.ts`). Every run ends with a list of them and their count (`support/known-failing-reporter.ts`), and `known-failing.test.ts` fails if anything else in `gates/` or `golden/` is marked as expected to fail, skipped, focused or left as a todo.

A green run therefore does not mean every gate passes. The gate table in `PROGRESS.md` says which do.

## Commands

```sh
pnpm --filter @gt3/tests run test:gates    # gates, golden and exploit suites, in parallel
pnpm --filter @gt3/tests run test:speed    # gate 4 item 4, alone; run it when nothing else is running
```

The speed step prints the load average before and after its races. The bar is 200 times real time on every public track; under a load of about 20 or more on this 11-core machine the best race falls below it, and that says nothing about the simulator.

Measurement scripts (not tests; they write every run to `artifacts/gates/` so the report's tables can be recomputed):

```sh
node tests/gates/phase3/measure.mjs pool|sweep|random|local|extras
node tests/gates/phase3/tight-oval.mjs                  # the known exception to the lap-time bound
node tests/gates/phase4/measure.mjs faster|controls|finish|plan [--seeds 200] [--tracks long-reach] [--only name]
node tests/gates/phase4/tables.mjs                      # the tables, from what measure.mjs wrote
node tests/gates/phase4/speed-bench.mjs [--reps 5]      # run it alone, and note the load
```

`GT3_QA_WORKERS` sets the worker count of the pool (default half the cores, 2 to 6).

Native Rust gate suites live in `tests/sim-gates/tests/` (`cargo test --release -p sim-gates`): timing gates and track limits, forced-upset recovery, and an independent lap-time estimate. Longer exploratory sweeps are examples there, not tests, and are off by default:

```sh
cargo run --release -p sim-gates --example qa_sweep -- 3000 300   # designs, generated tracks
cargo run --release -p sim-gates --example qa_low_speed_trap      # reproduction of a driver finding
```
