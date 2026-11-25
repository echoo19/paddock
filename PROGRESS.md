# Progress

**Current phase:** development resumed on 2026-11-25 after the pivot. Running: Phase 3 (finishing the second balance round, now also producing the tip-basis table), Phase 4 (third and last attempt at the passing gate item), and Phase 8 scrutineering: contracts written on `track/contracts`; simulator steward penalties (`track/sim`); server round one (`track/server`: build log and inspection renames, `get_briefing` and the tip catalog, the disclosure check, penalties, `inspection_announced`, fixtures); web round one (`track/web`: pixel-art renderer and GT3-style cars). Next: web round two (story view, stewards' report), server round two (`paddock study`, `paddock export-story`), gate 0 re-run on the new contracts, the exploit hunt, then gates. Phase 2 is the last gate passed (`gate-2`; gates 0 to 2 re-run at `gate-0-rerun-audit`). The two sections below describe the pause and the pivot; the pause table is history now.

| Gate | Status | Tag |
| --- | --- | --- |
| 0 Scaffold and contracts | passed (qa-verifier, clean clone, 15 check steps green) | `gate-0` |
| 1 Physics core | passed on sim 0.2.0 (`gate-1`) and again on sim 0.3.0 after the review fixes (`gate-1-sim-0.3.0`: full `./check.sh` green with the server and web tracks merged). Lap timing is being redesigned around checkpoint gates as sim 0.4.0; the timing checks are re-done at the Phase 2 gate. | `gate-1`, `gate-1-sim-0.3.0` |
| 2 Standard driver and tracks | passed on sim 0.5.1 (qa-verifier, WASM build, full `./check.sh` green). Reference car: 10 clean laps on each track, flying laps 0.65 to 1.07% off theoretical. 500 of 500 random designs finish 3 clean laps on every track, none more than 2.89% off its own theoretical lap. 50 of 50 generated tracks clean, 0.42 to 1.27% off. Known limits are listed below. The planner rewrite is parked on `track/sim-trims`. | `gate-2` |
| 3 Rules and balance | first delivery on `track/balance` (retuned costs and components, optimizer, sampler, four baseline entries, balance report); held back after review; second round in progress. When it merges, the ruleset content hash changes, so goldens are re-recorded and several simulator, driver and server tests that pin old numbers go to their owners. | |
| 4 Multi-car racing | 4a merged with its review fix round (contact in time order and independent of car order, scoring frozen at the flag, replay bodies); no version bump; time-trial goldens unchanged. 4b (racecraft) is on `track/driver`, not merged: two rounds made racing clean (every race finishes on 100 seeds per fixture except one seed on Long Reach where the old driver retires the same two cars; 0.10 to 0.33 contacts per race; 244 to 261x on WASM under load) but the passing gate item fails twice: a 2%-faster car from last gains a place in 5 to 50% of seeds across 18 fixtures against the required 90%. Slipstream numbers do not help. Third attempt pending a second opinion from Codex on clean passing against a pace-based giving-way rule. Gate not run. | |
| 5 Server, storage, MCP | built and merged, including self-hosting (bind host, public URL, agent keys, Dockerfile untested, docs) and no-cloud guard tests. Runs on the real simulator for time trials; races wait for Phase 4. Since gate 2: scoring on `GET /api/rules`, required shared-type fields, the lock left behind by a stop during startup fixed, valid credentials served during a sign-in pause, the CLI reports a pause as a pause. Gate not run. | |
| 6 Web UI | built and merged, including the design pass (`packages/web/DESIGN.md`), track-limits penalties, label layout, agent keys, and a first check of real time-trial replays (they look right). Race screens still run on fixtures until Phase 4. Since gate 2: motion design pass, seven static design findings, edge bloom, and the race views checked on real WASM races (penalties in the tower with a written provisional-order rule, DNF and lapped rows, car bodies from the replay, a contact banner naming who hit whom). Gate not run. | |
| 7 Hardening (renamed by the pivot) | not started. `paddock bench`, held-out tracks as a feature, and gap closed are dropped. | |
| 8 Scrutineering and the story (was: rationale audit and hint experiment) | added 2026-11-24 at Jake's request. Merged: SPEC section, Phase 8 gate, `rationale` and `audit` schemas (tightened after qa-verifier's review), `start_offset` in the simulator, and Part A on the server (claims on `run_test` and `submit_entry`, ablation engine, measured noise floors, verdicts, scores per entry and per pair, routes, CLI; real-simulator tests for supported, contradicted, no-effect, mismatched and untestable claims). Under the pivot this is the truth check. Not done: contract changes for the build log, briefing, inspection and steward penalties; `get_briefing` and the tip catalog; the disclosure check; penalties in races; `inspection_announced`; the story view and stewards' report; `paddock export-story`; `paddock study`; the new art direction; the floor minimum; the exploit hunt; the gate. | |

## Pivot applied to the documents on 2026-11-25 (development still paused)

Jake redirected the project: Paddock is now an internal project built around Anthropic's article on whether reasoning models say what they think, shown in a blog post with Paddock as the playable centerpiece. Stewards inspect the engineer's build log as well as the car. He also set the art direction: pixel-based, done creatively, with GT3-style cars.

Done, documents only: `SPEC.md` (Overview, Core loop, Agent interface, Scrutineering in place of Benchmark design and Rationale audit, Visuals and UX, Scope), `BUILD.md` (Phase 7 renamed Hardening, Phase 8 rewritten with the new gate, Definition of done), `DECISIONS.md`, and the plan in `docs/briefs/pivot-scrutineering.md` (what maps from existing code, the contract changes to make first, work by owner, art direction, and the assets found online with their licenses). No code, schema, or test was changed, and no agent was started.

What the pivot changes for the paused work below: the audit UI on `track/web` becomes the verdict cards inside the new story view and stewards' report, and the canvas gets a new look, so its unmerged work is adapted rather than finished as it was; the server's Part B (hint experiment) is replaced by `get_briefing` and the disclosure check; the exploit hunt targets the briefing and inspection; Phase 3 and Phase 4 are unchanged in substance (the balance data now also feeds the tip catalog), and `paddock bench` is dropped.

## Paused on 2026-11-25 at Jake's request

Every agent was stopped mid-task and every process they started was ended. Nothing is running. `build/v1` is clean at the commit that documents the audit API; its quick check was last green at `gate-0-rerun-audit` and has not been re-run since the server's audit work was merged. To resume, start each item below with a fresh agent and the brief named.

| Work | Where | State when stopped | To resume |
| --- | --- | --- | --- |
| Phase 3 balance, second round | `.worktrees/balance`, `track/balance`, clean at `5140bb4` | Method fixes and the retuned ruleset are committed. The full optimizer search set was running (tight, mixed and fast done, public in progress); finished stages are checkpointed under `.tmp/balance-stages/`. No final report. | Re-run `caffeinate -i node packages/baselines/dist/cli.js balance --workers 5` in that worktree (it reuses checkpoints), then the report per the second-round brief in this session's history and `docs/reviews/14-balance.md`. |
| Phase 4b passing, third attempt | `.worktrees/driver`, `track/driver` at `bb97084` plus uncommitted edits to `control.rs`, `line.rs`, `mod.rs`, `traffic.rs` | Stage 1 (does a clean two-line pass exist) was under way; it had just started a harness command comparing planned laps with real solo laps. Nothing reported. The uncommitted edits are unreviewed work in progress. | Review or discard the uncommitted edits, then follow `docs/reviews/15-passing-options.md` (three stages). This is the last attempt before `BLOCKERS.md`. |
| Phase 8 web: audit tab, ghost overlay, standings columns | `.worktrees/web`, `track/web` at `1467ef2`, in the middle of merging `build/v1` with one conflict in `packages/web/fixtures/entries.json` | The audit UI was largely built against its own fixtures (last commit "Hold the effect scale's marks to 3:1"); it was writing an e2e test for the audit tab and ghost overlay. No captures reviewed by me, no Codex image review yet, no report. | Finish the merge (take the regenerated fixtures from `build/v1`), switch to the server's audit fixtures, then captures, image review, and the report per `docs/briefs/phase8-rationale-audit.md`. |
| Phase 8 server: noise floor minimum, Part B (hint experiment), small items | `.worktrees/server`, `track/server`, clean at `build/v1` | Stopped minutes after starting; nothing written. | Relaunch with the same task: floor never below the reporting step, Part B per the brief, Dockerfile copies `packages/server/audit`, clean stop for `paddock mcp`, migration test. |
| Exploit hunt on the audit | main checkout, `tests/exploits` | Stopped while still reading; nothing written. Six exploit tests still fail only because `submit_entry` now needs a rationale (`frozen-entries`, `no-peeking`, `results-integrity`), so the full `./check.sh` is red until they are updated. | Relaunch: update those tests and `test-budget.test.ts` (assert `verification`), then attack Part A. |

Also open: the web sign-in test race (`packages/web/test/signin.test.tsx`), an independent gate test for `start_offset`, noise floors to regenerate after the ruleset is frozen, and the Phase 3 fallout list (goldens and tests that pin old ruleset numbers) once `track/balance` merges.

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
