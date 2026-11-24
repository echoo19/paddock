# Progress

**Current phase:** 2 (driver and tracks) on the sim track; small server and web follow-ups in parallel

| Gate | Status | Tag |
| --- | --- | --- |
| 0 Scaffold and contracts | passed (qa-verifier, clean clone, 15 check steps green) | `gate-0` |
| 1 Physics core | passed on sim 0.2.0 (`gate-1`) and again on sim 0.3.0 after the review fixes (`gate-1-sim-0.3.0`: full `./check.sh` green with the server and web tracks merged). Lap timing is being redesigned around checkpoint gates as sim 0.4.0; the timing checks are re-done at the Phase 2 gate. | `gate-1`, `gate-1-sim-0.3.0` |
| 2 Standard driver and tracks | in progress on `track/sim` (not yet merged, so `build/v1` stays green): sim 0.4.0 with checkpoint-gate lap timing, the time-trial runner, full telemetry, and the driver interface are done; the driver engineer is building the driver, three public tracks, and the generator. Codex is reviewing the gate timing and runner. | |
| 3 Rules and balance | not started | |
| 4 Multi-car racing | not started | |
| 5 Server, storage, MCP | built and merged on the stub simulator. All 15 Codex findings and all 8 exploit-hunt findings are fixed; 26 exploit tests pass. A small follow-up round (ruleset content hash, shared connect instructions, a flaky test hunt) is in progress. Gate waits for the real simulator. | |
| 6 Web UI | built and merged (first version). A design pass is in progress on `track/web` after Jake asked for a less generated look, with Lectern's design language as the reference for discipline and Paddock's own palette. Also waiting on `track/web`: camera and tower fixes, the server connect lines, `entry_updated`. Gate waits for real replays from the simulator. | |
| 7 Benchmark mode and hardening | not started | |

**Machine note (2026-11-23 evening):** the Mac was on battery with the lid closed, so macOS kept sleeping it. One agent was killed mid-task and resumed; test runs took far longer than their real cost. Plug in and leave the lid open for unattended runs.

## How to run what exists

```sh
scripts/bootstrap.sh        # once: installs Rust, wasm-bindgen, pnpm into .toolchain/
source scripts/env.sh
./check.sh
pnpm start -- --sim stub    # server, UI shell, and MCP on http://localhost:4700 (stub simulator for now)
```

What exists at `gate-0`: the contracts (`schemas/`, `schemas/SIM_API.md`), Rust and TS types that round-trip every example, a WASM build that exposes the full API surface (not implemented yet), a deterministic stub simulator in `@paddock/shared`, and fixture replays for the web UI. No physics, server, or UI yet.

Briefs given to each subagent are in `docs/briefs/`. Outside reviews from Codex are saved under `.tmp/codex/` (not committed).
