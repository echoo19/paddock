# Progress

**Current phase:** 2 (standard driver and tracks). **Paused on 2026-11-24** at a clean point: every worktree is clean, nothing is running. See "Paused: where things stand" below for exactly how to resume.

| Gate | Status | Tag |
| --- | --- | --- |
| 0 Scaffold and contracts | passed (qa-verifier, clean clone, 15 check steps green) | `gate-0` |
| 1 Physics core | passed on sim 0.2.0 (`gate-1`) and again on sim 0.3.0 after the review fixes (`gate-1-sim-0.3.0`: full `./check.sh` green with the server and web tracks merged). Lap timing is being redesigned around checkpoint gates as sim 0.4.0; the timing checks are re-done at the Phase 2 gate. | `gate-1`, `gate-1-sim-0.3.0` |
| 2 Standard driver and tracks | built and merged (sim 0.5.0, driver, three tracks, generator). qa-verifier measured all four gate items on WASM and they meet their thresholds, but gave no verdict because the driver is mid-way through a second fairness fix round on `track/sim`. Not gated yet. | |
| 3 Rules and balance | not started | |
| 4 Multi-car racing | not started | |
| 5 Server, storage, MCP | built and merged, including self-hosting (bind host, public URL, agent keys, Dockerfile untested, docs) and no-cloud guard tests. Runs on the real simulator for time trials; races wait for Phase 4. Gate not run. | |
| 6 Web UI | built and merged, including the design pass (`packages/web/DESIGN.md`), track-limits penalties, label layout, agent keys, and a first check of real time-trial replays (they look right). Race screens still run on fixtures until Phase 4. Gate not run. | |
| 7 Benchmark mode and hardening | not started | |

## Paused: where things stand (2026-11-24)

**`build/v1` holds everything finished.** Contracts, simulator 0.5.0 (checkpoint-gate lap timing, track-limits penalty, grass run-off), the standard driver as of its first fix round, three public tracks (Copper Quay, Long Reach, Hollow Ridge), the track generator, the server with self-hosting, the CLI, and the web UI with its design pass.

**Check at the pause:** the full `./check.sh` is green on `build/v1` at the merge "Merge track/web: penalties in the UI, label layout, agent keys, real-track fixes" (all 15 steps; run under `caffeinate` because an earlier run lost two server tests to a 15-minute machine sleep, not to a defect). Tagged `pause-2026-11-24`. This is not a gate tag: Phase 2 has no verdict yet.

**Not merged, on purpose:**

| Branch | What it holds | State |
| --- | --- | --- |
| `track/sim` (`.worktrees/sim`) | Second driver fix round (review: `docs/reviews/08-driver-after-fixes.md`). Done and green up to commit `9db567b`: the rev-limiter planner bug, recovery, test cleanup, racing-line fingerprint. The tip `b2f8da3` is a labelled WIP: the planner now finds its limits by running the simulator's own physics step instead of its own car model. It compiles, the reference car laps clean at 0.7% off theoretical, but 3 driver tests and clippy fail and planning is about 3 times slower. | paused mid-round |
| `track/sim-line` | WIP for the same round: racing-line work so the plan does not depend on where the start line sits on tight ovals, and wheel clearance for wide long cars. | paused, unmerged |

**Phase 2 gate numbers so far** (qa-verifier, on WASM, on the driver now in `build/v1`; no verdict given):

- Reference car, 10 laps per track: all clean, no incidents, no penalties.
- Flying laps against the theoretical lap: +0.99 to +1.07% (Copper Quay), +0.95 to +1.03% (Hollow Ridge), +0.66 to +0.70% (Long Reach). An independent estimate found no sign the theoretical lap is padded.
- 500 random valid designs, 3 laps: 499, 499, 496 of 500 finish (threshold 495). No penalties or off-track incidents.
- 50 generated tracks: all finished clean.

**Known driver defects still open** (all in the second fix round's scope):

- Design 298 in qa-verifier's cohort (one tall gear, tier 2, AWD) gets stuck at 7 to 9 km/h on every track because the steering flips sign every step at very low speed. Reproduce: `cargo run --release -p sim-gates --example qa_low_speed_trap`.
- Short-geared cars whose planner coasted above redline (fixed on `track/sim` at `d9dcaea`, not yet in `build/v1`).
- Start-line position changes laps and penalties on a tight oval (WIP on `track/sim-line`).
- Wheelbase and brake tier move lap time by less than 0.5% on every track, and the smallest brakes are fastest. Phase 3 has to make them matter (ruleset numbers first; the planner rewrite may also change this).

**Small open items:**

- Server: during a failed-login lockout the server refuses the UI page and sign-in links too, so a reload shows raw JSON. Exempt non-`/api` requests and answer a locked-out sign-in link with the redirect.
- Server: make `ruleset_hash` and `agent_key_required` required in the shared types (the web fixtures and validators now carry them).
- Docs: `PHYSICS.md` section 8.1 still describes the old fading rev limiter; `PHYSICS.md` and `SIM_API.md` disagree slightly on whether timing progress can creep toward the next gate while driving backwards; `DECISIONS.md` says generated tracks have a tightest bend of 14 m but 21 of 50 sampled tracks go tighter (down to 9.85 m).
- The Dockerfile at `packages/server/docker/` has never been built (the Docker daemon was not running).
- `tests/e2e` is still empty, so the e2e step of `check.sh` passes without testing anything. Phase 5 and 6 gates fill it.

**To resume** (new session: read `BUILD.md`, `SPEC.md`, this file, `DECISIONS.md`, and `CLAUDE.md` first):

1. Driver, in `.worktrees/sim` on `track/sim` (brief context: `docs/briefs/phase2b-driver.md`, `docs/reviews/08-driver-after-fixes.md`): finish the WIP at `b2f8da3` (3 failing tests, dead-code warnings, planning cost), write the missing regression tests for review findings 4, 5, 7, 8, 10, fix the low-speed steering flip (design 298), then finish and merge `track/sim-line`, re-run every Phase 2 gate item, and report the new time-trial hash.
2. Simulator engineer: re-pin the time-trial hash for the new driver; fix the `PHYSICS.md` notes above.
3. Merge `track/sim` into `build/v1`. qa-verifier (fresh context) re-records the time-trial goldens on purpose, runs the full `./check.sh`, re-measures the four gate items, adds the tight-oval start-line check, and gives the Phase 2 verdict. Tag `gate-2`.
4. Phase 3 (balance): brief is `docs/briefs/phase3-balance.md`. Then exploit-hunter on the physics. Phase 4 (races): briefs are `docs/briefs/phase4a-sim-race.md` and `phase4b-driver-racecraft.md`. Then the Phase 5 and 6 gates against the real simulator, and Phase 7.
5. Keep using Codex as the second reviewer on each phase's diff (`scripts/ask-codex.sh`); it has found real defects every round.

**Machine note (2026-11-23 evening):** the Mac was on battery with the lid closed, so macOS kept sleeping it. One agent was killed mid-task and resumed; test runs took far longer than their real cost. Plug in and leave the lid open for unattended runs.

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
