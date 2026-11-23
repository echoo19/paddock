# Progress

**Current phase:** 1 (physics core), 5 (server), and 6 (web UI) running in parallel worktrees

| Gate | Status | Tag |
| --- | --- | --- |
| 0 Scaffold and contracts | passed (qa-verifier, clean clone, 15 check steps green) | `gate-0` |
| 1 Physics core | in progress on `track/sim` (`.worktrees/sim`) | |
| 2 Standard driver and tracks | not started | |
| 3 Rules and balance | not started | |
| 4 Multi-car racing | not started | |
| 5 Server, storage, MCP | in progress on `track/server` (`.worktrees/server`), against the stub simulator | |
| 6 Web UI | in progress on `track/web` (`.worktrees/web`), against fixture replays | |
| 7 Benchmark mode and hardening | not started | |

## How to run what exists

```sh
scripts/bootstrap.sh        # once: installs Rust, wasm-bindgen, pnpm into .toolchain/
source scripts/env.sh
./check.sh
```

What exists at `gate-0`: the contracts (`schemas/`, `schemas/SIM_API.md`), Rust and TS types that round-trip every example, a WASM build that exposes the full API surface (not implemented yet), a deterministic stub simulator in `@paddock/shared`, and fixture replays for the web UI. No physics, server, or UI yet.

Briefs given to each subagent are in `docs/briefs/`. Outside reviews from Codex are saved under `.tmp/codex/` (not committed).
