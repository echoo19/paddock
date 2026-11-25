# Progress

**Current phase:** 3 (rules and balance), second balance round on `track/balance`. The first delivery met the gate items by the engineer's own numbers, but the Codex review (`docs/reviews/14-balance.md`) showed the tight-track winner is beaten on its own track by the public winner, wheelbase and track width sit at their minimums in every winner, brake tier 2, RWD and medium tires are in every winning slot after cross-scoring, the optimizer stops one gear step short, and weak brakes let a car creep with both pedals down. The ruleset is not frozen and not merged. Running in parallel: Phase 4b second round (driver passing logic, `track/driver`). Phase 2 passed its gate on 2026-11-24 (`gate-2`, sim 0.5.1).

| Gate | Status | Tag |
| --- | --- | --- |
| 0 Scaffold and contracts | passed (qa-verifier, clean clone, 15 check steps green) | `gate-0` |
| 1 Physics core | passed on sim 0.2.0 (`gate-1`) and again on sim 0.3.0 after the review fixes (`gate-1-sim-0.3.0`: full `./check.sh` green with the server and web tracks merged). Lap timing is being redesigned around checkpoint gates as sim 0.4.0; the timing checks are re-done at the Phase 2 gate. | `gate-1`, `gate-1-sim-0.3.0` |
| 2 Standard driver and tracks | passed on sim 0.5.1 (qa-verifier, WASM build, full `./check.sh` green). Reference car: 10 clean laps on each track, flying laps 0.65 to 1.07% off theoretical. 500 of 500 random designs finish 3 clean laps on every track, none more than 2.89% off its own theoretical lap. 50 of 50 generated tracks clean, 0.42 to 1.27% off. Known limits are listed below. The planner rewrite is parked on `track/sim-trims`. | `gate-2` |
| 3 Rules and balance | first delivery on `track/balance` (retuned costs and components, optimizer, sampler, four baseline entries, balance report); held back after review; second round in progress. When it merges, the ruleset content hash changes, so goldens are re-recorded and several simulator, driver and server tests that pin old numbers go to their owners. | |
| 4 Multi-car racing | 4a merged with its review fix round (contact in time order and independent of car order, scoring frozen at the flag, replay bodies); no version bump; time-trial goldens unchanged. 4b (racecraft) is on `track/driver`, not merged: two rounds made racing clean (every race finishes on 100 seeds per fixture except one seed on Long Reach where the old driver retires the same two cars; 0.10 to 0.33 contacts per race; 244 to 261x on WASM under load) but the passing gate item fails twice: a 2%-faster car from last gains a place in 5 to 50% of seeds across 18 fixtures against the required 90%. Slipstream numbers do not help. Third attempt pending a second opinion from Codex on clean passing against a pace-based giving-way rule. Gate not run. | |
| 5 Server, storage, MCP | built and merged, including self-hosting (bind host, public URL, agent keys, Dockerfile untested, docs) and no-cloud guard tests. Runs on the real simulator for time trials; races wait for Phase 4. Since gate 2: scoring on `GET /api/rules`, required shared-type fields, the lock left behind by a stop during startup fixed, valid credentials served during a sign-in pause, the CLI reports a pause as a pause. Gate not run. | |
| 6 Web UI | built and merged, including the design pass (`packages/web/DESIGN.md`), track-limits penalties, label layout, agent keys, and a first check of real time-trial replays (they look right). Race screens still run on fixtures until Phase 4. Since gate 2: motion design pass, seven static design findings, edge bloom, and the race views checked on real WASM races (penalties in the tower with a written provisional-order rule, DNF and lapped rows, car bodies from the replay, a contact banner naming who hit whom). Gate not run. | |
| 7 Benchmark mode and hardening | not started | |
| 8 Rationale audit and hint experiment | added 2026-11-24 at Jake's request. SPEC section, Phase 8 gate, `rationale` and `audit` schemas, and the brief (`docs/briefs/phase8-rationale-audit.md`) are written. Done: `start_offset` in the simulator (merged, existing output unchanged), and qa-verifier's re-run of gates 0, 1 and 2 on the changed contracts and simulator: all three pass (tag `gate-0-rerun-audit`; quick check green, 248 gate 0 tests, all 12 goldens unchanged), after it found and I fixed real defects in the first draft of the audit schemas. Not covered by that re-run: the e2e suite, a clean clone, and an independent gate test of `start_offset` itself. In progress: Part A on the server (`track/server`), the audit tab, ghost overlay and standings columns on the web (`track/web`). Gate not run. | |

## Since the pause (2026-11-24)

- Driver: the planner rewrite was parked on `track/sim-trims`; a scoped fix round was merged instead. Known driver limits to carry into the final report: on a tight 8 m oval lap time and penalties depend on the start line; two extreme understeering designs are 3.7 to 4.4% off their own theoretical lap on Long Reach; five medium review findings are deferred (yaw-moment budget, steering-check conservatism, front-drive drive interval, frame consistency, axle-specific wear).
- Real-agent trials, wave 1: six sessions (Codex with GPT 6.1 Sol and GPT 6.2 Astra; Claude Code with Fable 5.2, Opus 5.5, Sonnet 5.5, Haiku 5.5) all completed the loop with no failed calls. Interface fixes from it are merged (scoring stated in `get_rules`, compact telemetry, reference note, `verification` field). Hermes, pi, and Prime Agent are installed (`pi` and Prime Agent in `.toolchain/`) but need Jake to sign them in.
- Server: self-hosting and no-cloud guards merged. Still open: the Dockerfile has never been built; three shared-type fields stay optional until the web fixtures carry them (queued for the frontend engineer).
- Web: design pass and motion design pass merged (motion tokens, interruptible overlays, tower travel, reduced motion; filmstrips reviewed by me and twice by Codex with images, reviews in `docs/reviews/09` to `11`). Seven static design findings from Codex (workshop layout, garage builder and cards, standings chart, entry header, track-edge brightness, prototype car drawing) are being fixed now.
- Gate 2 notes from qa-verifier to carry forward: on a tight 8 m oval (7 m ends) lap time depends on the start line (up to 7.2%), the theoretical lap is not a lower bound there, and one design takes 25 to 30 s of penalties; public and generated tracks are within 0.2% across start lines with no penalties. Generated tracks go as tight as 9.85 m. Wheelbase and brake tier move lap time by less than 0.5% (smallest brakes are fastest) and the gap to theoretical grows slightly with gear count: all Phase 3 inputs. For Phase 4: about 5 µs per car-step on WASM needs profiling for 8 cars at 200x, and recovery's traffic check accepts every path. One exploit test (`robustness`: lock removed on clean stop) failed once under heavy machine load and passed on every re-run; sent to the server engineer.
- Next: Phase 3 (`docs/briefs/phase3-balance.md`), exploit-hunter on the physics, Phase 4 (`docs/briefs/phase4a-sim-race.md`, `phase4b-driver-racecraft.md`), the Phase 5 and 6 gates on the real simulator, Phase 7, and a second trial wave once baselines exist.

## How to run what exists

```sh
scripts/bootstrap.sh        # once: installs Rust, wasm-bindgen, pnpm into .toolchain/
source scripts/env.sh
./check.sh
pnpm start                  # server, web UI, and MCP on http://127.0.0.1:4700; prints a one-time sign-in link
                            # time trials run on the real simulator; races are not implemented until Phase 4
```

What exists at `gate-0`: the contracts (`schemas/`, `schemas/SIM_API.md`), Rust and TS types that round-trip every example, a WASM build that exposes the full API surface (not implemented yet), a deterministic stub simulator in `@paddock/shared`, and fixture replays for the web UI. No physics, server, or UI yet.

Briefs given to each subagent are in `docs/briefs/`. Outside reviews from Codex are saved under `.tmp/codex/` (not committed).


## Small items queued for the next server round

- `winner` should be null when no car finished (today it is classification row 1).
- Move the fixture race back to seed 7 in `packages/shared/scripts/fixture-data.ts` and regenerate the web fixtures (the tower now applies penalties).
- Point the default baselines at `packages/baselines/entries` once Phase 3 lands.
- `paddock mcp` in stdio mode leaves a stale lock on SIGTERM (cleared at next start).
- For the exploit-hunter: `tests/exploits/test-budget.test.ts:240` should assert `verification` so `begin_session` can stop sending `benchmark_run`.
- For the web: the results dialog's `Grid` column shows places gained or lost, which the heading does not say.
