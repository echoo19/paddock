# Project: GT3 repo conventions

Project: GT3 is a local racing simulator in which a team of four AI agents builds one car and one of them may have been told to work against the rest. It exists for Jake's blog post about Anthropic's "Project EVE: Claude plays MMORPGs": the exported showcase is the post's replayable centerpiece, and the analysis of the models (Phase 9) is what the post reports. It is not a benchmark and not a product to sell, so build what the post needs and no more. `SPEC.md` is the product. `BUILD.md` is the build process. `PROGRESS.md` says where things stand. Read them before changing anything.

## Before any command

```sh
source scripts/env.sh
```

The toolchain (Rust, wasm-bindgen, pnpm, Playwright browsers, package caches) lives in `.toolchain/` inside the repo and is not on the default PATH. Shell state does not carry between tool calls, so prefix every command: `source scripts/env.sh && cargo test`. Git worktrees under `.worktrees/` share the main checkout's `.toolchain/`. `scripts/bootstrap.sh` creates it.

## Hard rules

- Stay inside the project directory. No global installs, no global config, no files in `~`, no `/tmp` (use `.tmp/` in the repo, it is gitignored).
- No network beyond package registries (crates.io, npm, Playwright browser download). No LLM or paid API calls anywhere in code or tests.
- Subagents never `git push`, publish, or deploy. Since 2026-11-25 the orchestrator pushes branches and tags to the private remote `origin` (`github.com/echoo19/paddock`) at Jake's request; nothing else is published.
- No faking: no skipped or `todo` tests, no stubbed assertions, no hard-coded outputs to satisfy a test, no weakening a gate threshold.
- Edit only the directories you own (table below). If you need a change elsewhere, say so in your final report as a proposed change. Do not make it.
- `schemas/` is the contract and belongs to the orchestrator. Rust structs and TS types must match it.
- Commit small and often on your branch. Plain messages: short imperative subject, a brief body only when the why is not obvious. No AI attribution, no co-author trailers, no emoji.

## Ownership

| Owner | Directories |
| --- | --- |
| orchestrator | root docs, `check.sh`, `scripts/`, `schemas/`, root workspace files |
| sim-engineer | `crates/sim-core` (except `src/driver`), `crates/sim-wasm` |
| driver-engineer | `crates/sim-core/src/driver`, `tracks/` |
| balance-engineer | `rules/`, `packages/baselines` |
| server-engineer | `packages/server`, `packages/shared`, `packages/cli` |
| frontend-engineer | `packages/web` |
| qa-verifier | `tests/` (except `tests/exploits`) |
| exploit-hunter | `tests/exploits` |

## Layout

```
schemas/            JSON Schemas (source of truth), SIM_API.md, examples/
rules/              gt3-v1.json
tracks/             public track files
crates/sim-core     physics, tires, aero, driver, tracks, telemetry (Rust)
crates/sim-wasm     wasm-bindgen wrapper, built to crates/sim-wasm/pkg
packages/shared     TS types generated from schemas, validators, SimEngine interface
packages/server     HTTP, WebSocket, MCP, SQLite
packages/web        React + PixiJS
packages/cli        the `gt3` command
packages/baselines  reference car, random car, optimizer
tests/              gate tests, e2e, golden hashes, exploits
artifacts/          screenshots and reports for human review
```

## Commands

- `./check.sh` runs everything: format, lint, Rust tests, WASM build, TS typecheck and tests, schema validation, golden replays, gate tests, e2e. Must be green at every gate tag.
- `./check.sh quick` skips the slow gate and e2e suites. Use it while iterating.
- `scripts/build-wasm.sh` builds the simulator to `crates/sim-wasm/pkg`.
- `pnpm test`, `pnpm lint`, `pnpm typecheck`, `pnpm format` at the root.

## Second opinion from Codex

Jake asked for GPT 6.2 Astra (through the Codex CLI) as an extra reviewer and helper. `scripts/ask-codex.sh "question"` runs it read-only and prints the answer.

- The orchestrator runs a Codex review of the contracts, of each phase's diff before its gate, and of anything that fails twice.
- An engineer who is stuck after two real attempts at a problem may ask it for a diagnosis. Give it file paths and the failing output. Treat the answer as a suggestion to verify, not as truth.
- It reviews and advises only. It never edits files, never marks a gate, and nothing in the product, tests, or `check.sh` may call it or any other model.

## Simulator rules

- WASM is canonical. Official results come only from the WASM build running in Node. Native builds are for unit tests and profiling.
- Deterministic: fixed timestep, seeded RNG implemented in the crate (no `rand` version drift), no system time, no thread-dependent ordering, no iteration over hash maps in anything that reaches output.
- The browser never simulates. It plays a `Replay`.
- The simulator reads component numbers from the ruleset JSON. Balance is tuned in `rules/`, not in Rust.
- A physics change that alters a golden hash in `tests/golden/` must bump the simulator version, update the hash on purpose, and add a `DECISIONS.md` entry.
- Conventions: SI units, x right, y down, heading 0 along +x and positive clockwise on screen. Percent fields are 0-100.

## Logs

`PROGRESS.md`, `DECISIONS.md`, `BLOCKERS.md`, `REPORT.md` are written by the orchestrator. Subagents report decisions and blockers in their final message and the orchestrator records them.
