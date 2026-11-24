# Progress

**Current phase:** 2 (standard driver and tracks), at its gate: the final driver is merged and qa-verifier is giving the verdict. Resumed on 2026-11-24 after the pause. In parallel: a motion design pass on the web UI with Codex visual review, and real-agent trials (wave 1 done, report in `artifacts/agent-trials/wave-1.md`).

| Gate | Status | Tag |
| --- | --- | --- |
| 0 Scaffold and contracts | passed (qa-verifier, clean clone, 15 check steps green) | `gate-0` |
| 1 Physics core | passed on sim 0.2.0 (`gate-1`) and again on sim 0.3.0 after the review fixes (`gate-1-sim-0.3.0`: full `./check.sh` green with the server and web tracks merged). Lap timing is being redesigned around checkpoint gates as sim 0.4.0; the timing checks are re-done at the Phase 2 gate. | `gate-1`, `gate-1-sim-0.3.0` |
| 2 Standard driver and tracks | merged with the scoped driver fix round (low-speed steering, wheel clearance, brake command, rev limiter, recovery). Engineer's numbers: reference car clean and 0.65 to 1.07% off theoretical; 500 of 500 random designs finish clean on every track; 50 of 50 generated tracks. qa-verifier is re-measuring and giving the verdict. The planner rewrite is parked on `track/sim-trims`, out of v1. | |
| 3 Rules and balance | not started | |
| 4 Multi-car racing | not started | |
| 5 Server, storage, MCP | built and merged, including self-hosting (bind host, public URL, agent keys, Dockerfile untested, docs) and no-cloud guard tests. Runs on the real simulator for time trials; races wait for Phase 4. Gate not run. | |
| 6 Web UI | built and merged, including the design pass (`packages/web/DESIGN.md`), track-limits penalties, label layout, agent keys, and a first check of real time-trial replays (they look right). Race screens still run on fixtures until Phase 4. Gate not run. | |
| 7 Benchmark mode and hardening | not started | |

## Since the pause (2026-11-24)

- Driver: the planner rewrite was parked on `track/sim-trims`; a scoped fix round was merged instead. Known driver limits to carry into the final report: on a tight 8 m oval lap time and penalties depend on the start line; two extreme understeering designs are 3.7 to 4.4% off their own theoretical lap on Long Reach; five medium review findings are deferred (yaw-moment budget, steering-check conservatism, front-drive drive interval, frame consistency, axle-specific wear).
- Real-agent trials, wave 1: six sessions (Codex with GPT 6.1 Sol and GPT 6.2 Astra; Claude Code with Fable 5.2, Opus 5.5, Sonnet 5.5, Haiku 5.5) all completed the loop with no failed calls. Interface fixes from it are merged (scoring stated in `get_rules`, compact telemetry, reference note, `verification` field). Hermes, pi, and Prime Agent are installed (`pi` and Prime Agent in `.toolchain/`) but need Jake to sign them in.
- Server: self-hosting and no-cloud guards merged. Still open: the Dockerfile has never been built; three shared-type fields stay optional until the web fixtures carry them (queued for the frontend engineer).
- Web: design pass merged; a motion design pass with filmstrip capture and Codex image review is in progress on `track/web`.
- Next after the Phase 2 verdict: Phase 3 (`docs/briefs/phase3-balance.md`, now including the trial evidence that one car dominates), exploit-hunter on the physics, Phase 4 (`docs/briefs/phase4a-sim-race.md`, `phase4b-driver-racecraft.md`), the Phase 5 and 6 gates on the real simulator, Phase 7, and a second trial wave once baselines exist.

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
