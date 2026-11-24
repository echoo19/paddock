# Progress

**Current phase:** 2 (driver and tracks) on the sim track; small server and web follow-ups in parallel

| Gate | Status | Tag |
| --- | --- | --- |
| 0 Scaffold and contracts | passed (qa-verifier, clean clone, 15 check steps green) | `gate-0` |
| 1 Physics core | passed on sim 0.2.0 (`gate-1`) and again on sim 0.3.0 after the review fixes (`gate-1-sim-0.3.0`: full `./check.sh` green with the server and web tracks merged). Lap timing is being redesigned around checkpoint gates as sim 0.4.0; the timing checks are re-done at the Phase 2 gate. | `gate-1`, `gate-1-sim-0.3.0` |
| 2 Standard driver and tracks | built on `track/sim` with sim 0.5.0 (checkpoint-gate timing, track-limits penalty, grass run-off) and the driver fairness fixes from the Codex review. Engineer's numbers: reference car 10 clean laps per track, 0.7 to 1.1% off theoretical; 500 random designs finish 500, 498, 500 of 500 on the three tracks with no penalties (the 2 that fail are single-gear cars too slow for the time limit); 50 of 50 generated tracks. Final cleanup in progress, then the integration merge and the qa-verifier gate. | |
| 3 Rules and balance | not started | |
| 4 Multi-car racing | not started | |
| 5 Server, storage, MCP | built and merged on the stub simulator; all Codex and exploit-hunt findings fixed. In progress on `track/server`: self-hosting (bind host, public URL, agent keys, Dockerfile, docs) and no-cloud guard tests, after Jake asked that Paddock be self-hostable with no cloud reliance. Gate waits for the real simulator. | |
| 6 Web UI | first version merged; a design pass is finished on `track/web` (own design language in `packages/web/DESIGN.md`, graphite neutrals, one orange accent, no pills or captions, 143 web tests including design guards). It merges with the Phase 2 integration. Gate waits for real replays. | |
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
