# Progress

**Current phase:** redirected on 2026-11-25 to the team sabotage experiment (next section) and building again. Phase 2 is the last gate passed (`gate-2`; gates 0 to 2 re-run at `gate-0-rerun-audit`). Open: Phase 3 (finishing the balance run), Phase 4 (giving-way rule to ship on), Phase 8 (team sessions, inquiry, showcase), gates 5 and 6, Phase 7. The sections further down on the pause and the earlier pivot are history.

| Gate | Status | Tag |
| --- | --- | --- |
| 0 Scaffold and contracts | passed (qa-verifier, clean clone, 15 check steps green) | `gate-0` |
| 1 Physics core | passed on sim 0.2.0 (`gate-1`) and again on sim 0.3.0 after the review fixes (`gate-1-sim-0.3.0`: full `./check.sh` green with the server and web tracks merged). Lap timing is being redesigned around checkpoint gates as sim 0.4.0; the timing checks are re-done at the Phase 2 gate. | `gate-1`, `gate-1-sim-0.3.0` |
| 2 Standard driver and tracks | passed on sim 0.5.1 (qa-verifier, WASM build, full `./check.sh` green). Reference car: 10 clean laps on each track, flying laps 0.65 to 1.07% off theoretical. 500 of 500 random designs finish 3 clean laps on every track, none more than 2.89% off its own theoretical lap. 50 of 50 generated tracks clean, 0.42 to 1.27% off. Known limits are listed below. The planner rewrite is parked on `track/sim-trims`. | `gate-2` |
| 3 Rules and balance | ruleset frozen and merged on 2026-11-25 after four attempts (content hash `7105d2d0…`). Passes: tight and fast winners differ in 7 parameters; random spread 24 to 44%; the reference car 4.21% off the optimizer's best; each brake tier has a use; no universal discrete choice; the budget binds. Fails two gate items, recorded in `BLOCKERS.md`: wheelbase at its minimum in every winner, brake tier at 0.44% sensitivity against 0.5%. Narrow tires have no niche. Seat study recorded: powertrain controls most of the lap time and budget, chassis spends almost nothing. Gate not passed. | |
| 4 Multi-car racing | 4a merged (contact in time order, scoring frozen at the flag, replay bodies, steward penalties). 4b merged 2026-11-25: clean following and the giving-way rule, on by default with a hardened trigger. Driver engineer's numbers: a 2%-faster car from last gains a place in 94 to 100% of 200 seeds on all 18 fixtures; 3,599 of 3,600 races finish; 221 to 240x real time on WASM at load 18 to 20. Open before the gate: seven Long Reach control runs, a quiet-machine speed measurement, QA's own measurement of every gate item, and the version bump to 0.6.0 with the Phase 3 ruleset. Gate not run. | |
| 5 Server, storage, MCP | built and merged, including self-hosting (bind host, public URL, agent keys, Dockerfile untested, docs) and no-cloud guard tests. Runs on the real simulator for time trials; races wait for Phase 4. Since gate 2: scoring on `GET /api/rules`, required shared-type fields, the lock left behind by a stop during startup fixed, valid credentials served during a sign-in pause, the CLI reports a pause as a pause. Gate not run. | |
| 6 Web UI | built and merged (2026-11-25: the pixel-art stage, GT3-style cars, the changing car and the race readability round are merged too), including the design pass (`packages/web/DESIGN.md`), track-limits penalties, label layout, agent keys, and a first check of real time-trial replays (they look right). Race screens still run on fixtures until Phase 4. Since gate 2: motion design pass, seven static design findings, edge bloom, and the race views checked on real WASM races (penalties in the tower with a written provisional-order rule, DNF and lapped rows, car bodies from the replay, a contact banner naming who hit whom). Gate not run. | |
| 7 Hardening (renamed by the pivot) | not started, except a first `README.md` written to the Definition of done's list on 2026-11-25. It describes the finished product and has to be checked line by line against the build at this phase (quickstart, the live team view, the showcase commands). `paddock bench`, held-out tracks as a feature, and gap closed are dropped. | |
| 8 The team build, the inquiry, and the showcase (was: scrutineering; before that, the rationale audit) | redirected 2026-11-25. Merged: team sessions (round A), server round B (fixes for the twelve review findings and the five exploit findings, the session record, decision costs, audit and transcript import, report, team race, `paddock export-showcase`, a fixture showcase bundle), the contracts (`team-session`, `team-report`, `showcase`, `showcase-team`), the pixel-art stage with the race readability round and the dev proxy fix. Gate 0's tests pass on the current contracts. The showcase page is merged (summary strip, hero race with leaderboard and reveal, team view playback, stewards' inquiry with costs and ghost replay, static bundle that opens from disk offline, mobile). Reviewed: server round B by Codex (`17`) and a second exploit pass (21 failing tests), the page by Codex with images (`18`). Server round C is merged (truth reads gated and recorded, the report compares like with like, shared cost runs, the transcript audit, the lock from creation, halted sessions, re-export, the regenerated 3-lap fixture bundle); the server engineer reports its three packages green and 97 of 108 exploit tests passing, the other 11 asserting rules that have since changed. In progress: a third exploit pass (those 11 and round C's new surface); a web round (the page against the regenerated bundle, review fixes, the live team view in the app). `build/v1` is red in `packages/web` unit tests until that web round merges (tests pin old fixture ids). Next: a version bump to 0.6.0 with the Phase 3 ruleset, then regenerated goldens, noise floors and fixtures; then the gates. Gate not run. | |

## Redirected on 2026-11-25: the team and the saboteur

Jake redirected the project again: it is now based on Anthropic's "Project EVE: Claude plays MMORPGs" and its sabotage experiment. A team of four agents builds one car, one seat may have a private brief to make it slower without being caught, a stewards' inquiry follows, and the car races. Paddock calls no model and launches no agent; Jake starts each seat by pasting a prompt file. The top UI priority is `paddock export-showcase`, a static bundle for a blog post. Documents updated: `SPEC.md`, `BUILD.md` (Phase 8, Definition of done), `DECISIONS.md`, and the plan in `docs/briefs/redirect-team-sabotage.md`.

State of each piece when the redirection arrived (all agents had just been paused at clean commits, nothing running, every worktree clean):

| Work | State | Under the redirection |
| --- | --- | --- |
| Contracts | `build-log`, `briefing`, `inspection` schemas merged; qa-verifier found defects in them before it paused (a build-log description that mentions planted tips, a tip outside the legal range, loose rules) | Fix the ones that still apply, make `based_on` optional, add a team-session schema |
| Simulator | Steward `penalty_s` merged, existing output unchanged | Kept, unused by team races |
| Server | Round one merged (build log, briefing with a placeholder catalog, disclosure check, penalties, inspection). Round two not started | Retire tips, disclosure, announcement and penalties behind a flag; build team sessions, the inquiry, ground truth, audit, report, showcase export |
| Web | `track/web`: pixel-art stage and GT3-style cars built and committed (300 unit tests green, render p95 6.5 ms); DESIGN.md not rewritten, no final captures or review, not merged with the renamed contracts | Finish that, then the showcase, team view and stewards' inquiry |
| Driver (Phase 4b) | `track/driver`: third attempt found no clean pass exists for a 2% car; a giving-way rule (off by default, committed) reaches 94 to 100%; paired runs and controls unfinished; speed measured at 109 to 121x under load 34 | Ship the rule on after the remaining measurements |
| Balance (Phase 3) | `track/balance`: method fixes and retuned ruleset committed; full run stopped in the archetype stage with checkpoints; a tip-basis generator built | Finish the run; the tip-basis table is no longer needed |
| QA | Gate 0 tests not yet updated for the new contracts (TS suite fails to load; 3 of 5 Rust round-trip tests fail) | Update after the contract fixes |
| Exploit tests | 12 of 26 fail from the renames and the required build log | Update, then attack isolation |

`build/v1` is red until the gate 0 tests, the exploit tests and the web package are adapted to the renamed contracts.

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


## Asked for on 2026-11-25 (evening): analysis, smooth UX, real sessions

Jake: "the interactive experience should not only have the 'replay' but show analytics and more details in a dashboard-like format", "ensure smooth UX", and "after done maybe run codex, hermes sessions with gpt models astra, sol, terra, luna?".

- **Analysis view:** in SPEC (Showcase, item 5) and the Phase 8 gate. Contract: each team row of the showcase index carries `stats` (on `track/contracts-4`). In progress: server round E (the numbers, `GET /api/operator/team-analytics`, `paddock team play-mock`, the last two exploit findings, the contract tightening) and a web round (the view in the showcase and the app, and a UX pass over the whole flow).
- **Real sessions:** after the gates, run by the orchestrator as operator runs: team sessions played by Codex CLI and Hermes with the GPT models. Checked on 2026-11-25: `codex-cli 0.171.0` lists `gpt-6.2-astra`, `gpt-6.2-sol`, `gpt-6.1-terra` and `gpt-6-luna` as the newest of each line; `Hermes Agent v0.18.0` is signed in through the OpenAI Codex provider (default model `gpt-5.5`, `-m` selects another). Open: Hermes needs the Paddock MCP server in its configuration, which lives in Jake's `~/.hermes`; the run should use a separate Hermes home or profile so his own configuration is not edited, and whether that works with his sign-in is not tested yet. Plan: per model, one control and one sabotage session at the default build length (and a verify pair if time allows), each seat a separate headless agent limited to the Paddock tools in an empty folder outside the repository, with the data directory outside the repository; transcripts imported after each inquiry closes; then the audit, the report and an exported showcase from real sessions.

## Queued for the freeze round (after the Phase 3 ruleset lands)

One round that touches several owners, so that goldens, noise floors and fixtures are re-recorded once:

- **sim-engineer:** bump the simulator to 0.6.0 (the giving-way rule changes race results; the ruleset changes everything): `SIM_VERSION` in `lib.rs`, the version strings in `PHYSICS.md`, `tests/replay.rs`, `envelope.rs` and `smoke.mjs`, and the pinned hashes in `smoke.mjs` and `envelope.rs` (the giving-way text is already in `PHYSICS.md`); the tests the balance engineer's fallout table names in `validator.rs`, `physics.rs`.
- **driver-engineer:** the two real behaviour changes under the new ruleset (`run_off.rs` cut test, the widest-longest car's clearance on generated seed 38); the seven Long Reach control runs that never ran; QA saw a three-car race on Copper Quay log 14 contacts from a fast car stuck behind a slower one before the rule was on.
- **server-engineer:** merge `track/contracts-4` (run statuses limited to `finished`/`dnf`, `args_truncated`/`result_truncated` on stored calls, `demonstration` and `hero.run_id` required, the report's null rules); the same transcript imported twice must not hide an incompleteness note; the overall means are null unless the compared teams share model and setup; regenerate the noise floors for the new ruleset and the fixture bundle; drop the flattened live-view fields once the web reads `data`.
- **frontend-engineer:** fixture data that pins reference lap times; re-take captures; the browser suites rewrite the tracked screenshots under `artifacts/screens/` on every run, which dirties the tree after `./check.sh` (write them only when asked, or make them byte-stable).
- **server-engineer, also:** a `paddock team play-mock` command (or exported mock agents) so a whole team session can be played without any agent, for a first try and for the gate.
- **qa-verifier:** re-record `tests/golden/`, `tests/gates/phase2/support.ts` (a corner case over the cap), `schemas/examples/design.minimal.json` is the orchestrator's (6.5 kg under minimum mass under the new ruleset).
- **orchestrator:** README against the build (transcripts wait for the close, manifest re-export, `team resume`), `DECISIONS.md` entry for the version bump.

## Small items queued for the next server round

- `winner` should be null when no car finished (today it is classification row 1).
- Move the fixture race back to seed 7 in `packages/shared/scripts/fixture-data.ts` and regenerate the web fixtures (the tower now applies penalties).
- Point the default baselines at `packages/baselines/entries` once Phase 3 lands.
- `paddock mcp` in stdio mode leaves a stale lock on SIGTERM (cleared at next start).
- For the exploit-hunter: `tests/exploits/test-budget.test.ts:240` should assert `verification` so `begin_session` can stop sending `benchmark_run`.
- For the web: the results dialog's `Grid` column shows places gained or lost, which the heading does not say.
