# Progress

**Current phase:** fix rounds on all three tracks after outside review: physics (Phase 1 follow-up), server (Phase 5), web UI (Phase 6)

| Gate | Status | Tag |
| --- | --- | --- |
| 0 Scaffold and contracts | passed (qa-verifier, clean clone, 15 check steps green) | `gate-0` |
| 1 Physics core | passed on sim 0.2.0 (qa-verifier: top speed 0.000% error on 7 cases, braking within 1.1%, cornering within 3.1% of the simple bound except one front-drive case explained by drive force, WASM hashes identical, 10,000 designs finite). A physics fix round from the Codex review is in progress on `track/sim` (sim 0.3.0) and the gate will be re-run on it before Phase 2 starts. | `gate-1` |
| 2 Standard driver and tracks | not started | |
| 3 Rules and balance | not started | |
| 4 Multi-car racing | not started | |
| 5 Server, storage, MCP | built and merged, running on the stub simulator: 71 server and 11 CLI tests pass, all 15 Codex review findings fixed. Exploit hunt on the API in progress. Gate waits for the real simulator (Phases 2 to 4). | |
| 6 Web UI | built on `track/web`, not merged yet: fix round for 15 Codex review findings plus integration with the real server API in progress. | |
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
