# Brief: Phase 5, server, storage, MCP, CLI (server-engineer)

You are the server-engineer for Paddock. You run unattended; nobody answers questions. Work in the git worktree `/Users/jakekang/projects/paddock/.worktrees/server` on branch `track/server`. Never touch the main checkout or other worktrees.

Read first, in full: `CLAUDE.md`, `SPEC.md` (every section; "Agent interface", "Garage", "Benchmark design", and "Architecture and stack" are yours), `BUILD.md` ("Operating rules", "Phase 5", "Phase 7", "Testing and verification", "Definition of done"), `schemas/SIM_API.md`, all schemas, `docs/briefs/api-sketch.md`, and the existing code in `packages/shared`, `packages/server`, `packages/cli`.

Every shell command: `source scripts/env.sh && ...` from the worktree root. Run `pnpm install --frozen-lockfile` once first. You may add dependencies to your own packages (the lockfile will change; that is expected).

## Goal

The whole server side of Paddock: sessions, budget enforcement, entries, races, ratings, replay storage, HTTP and WebSocket API, MCP over stdio and Streamable HTTP, and the `paddock` CLI. The real simulator is being written in parallel, so you build and test against `createStubSim()` behind the `SimEngine` interface. Nothing in the server may depend on stub internals: at integration the orchestrator switches the backend to WASM (`PADDOCK_SIM=wasm`, the default once it exists) and everything must still work.

## You own

`packages/server/**`, `packages/shared/**` (hand-written parts; never hand-edit `src/generated`), `packages/cli/**`. You may add `docs/API.md` at the repo root docs folder. Schemas belong to the orchestrator: if you need a schema change, propose it in your report and work around it.

## Requirements

**Sessions and tools.** Implement every tool in SPEC.md's "Agent interface" table with exactly those names. Define the tool request and response shapes once in `@paddock/shared` (so the MCP server, the HTTP API, the CLI, the mock agent in tests, and the web UI share them) and document them in `docs/API.md`.
- `begin_session { model, harness, harness_version?, mode }` returns `{ session_id, mode, test_budget }` (20 in benchmark mode, null for unlimited) plus the ruleset id and protocol id. Every other tool takes `session_id`.
- `run_test { design, track_id, laps }` returns `{ test_run_id, telemetry (summary: Telemetry without trace), budget: { limit, used, remaining } }`. Seeds for test runs are assigned by the server deterministically (same session, same call sequence, same seeds).
- Budget accounting: a run that is rejected before simulating (invalid design, unknown or hidden track, bad laps) does not consume budget. A run that simulates, including a DNF, consumes one unit. Counting is atomic: the 21st run in benchmark mode is rejected no matter how calls interleave. `validate_design` is always free.
- `get_telemetry { test_run_id }` returns the full Telemetry, only to the session that owns the run. The server fills `time_lost_s` per corner and `reference` by comparing against the reference baseline's cached run on the same track (same laps policy); if no reference entry exists yet, leave them out.
- `submit_entry { design, name, notes }` validates, freezes, writes the entry file, closes the session for further testing, and returns the entry. One entry per session.
- Benchmark mode before submission: only public tracks are visible (`list_tracks`, `get_track`, `run_test`), `list_entries` / `get_entry` / `get_standings` are refused with a clear message, `start_race` / `get_results` are refused always. Visibility applies to reads by id as well as lists, and to the HTTP tool endpoints as well as MCP. After submission the session can read the garage and standings.
- Free play: no budget, `start_race` / `get_results` allowed.
- Every call (including refused ones) is logged with sequence number, time, tool, arguments, and outcome. The log becomes the entry's `build_history` per `entry.schema.json` (raw non-Design inputs go in `rejected_design`; successful test runs carry `lap_times_s`).
- Errors returned to agents are specific and actionable; validation errors pass through the simulator's `ValidationResult` including the cost breakdown.

**Garage and storage.** Data directory defaults to `./data` under the current working directory, overridable with `--data-dir` or `PADDOCK_DATA_DIR`. Entries are readable JSON files (`entries/<id>.json`, exactly `entry.schema.json`, which is also the export/import format). SQLite indexes sessions, test runs, races, results, ratings, and the archived flag. Prefer Node's built-in `node:sqlite` (no native build, no download) unless you find a concrete reason not to; say which you chose and why. Replays are stored compressed on disk.
- Frozen means frozen: no tool, endpoint, or CLI command changes an entry's design, notes, or agent. A changed design is a new entry. Import refuses an id that exists with different content.
- Remove deletes the entry from the garage; archive hides it from races and standings but keeps the file. Either way standings recompute without it.
- Every stored race keeps everything needed to re-run it even after its entries are removed: the full normalized `RaceRequest` (designs, track source, ruleset, laps, seed, contact, grid order) alongside the result. `verify` re-simulates from that and compares `result_hash`.

**Races, gauntlet, ratings.**
- `start_race` / `POST /api/races`: any set of 2 to 12 saved entries and a track. Grid order is a seeded shuffle recorded in the request.
- Gauntlet: one call races an entry against the whole garage across all public tracks and many seeds, then places it in the standings. The schedule is a deterministic function of the set of active entry ids, the track ids, and a schedule version: fixed field size (8, or the whole garage if smaller), opponents and grid order derived by hashing, seeds derived by hashing. Runs as a background job with progress.
- Race rating: Elo-style, computed as a pure function of the stored race results among active entries, processed in a stable order (not arrival order). Removing an entry recomputes ratings without its races. Re-adding the same entry and re-running the gauntlet must reproduce the earlier ratings exactly, to the last digit. Document the algorithm.
- Time-trial score (primary): total time over the protocol's tracks, one car, no contact, with fixed laps and seed from the protocol. A DNF on a track scores that run's full time limit (300 s per lap), never its short `total_time_s`. Held-out tracks come from `generateTrack(seed)` with the protocol's seeds.
- Protocol constants live in one exported object in `@paddock/shared` (`PADDOCK_STANDARD_V1`): ruleset id, test budget 20, sessions per pair 5, public tracks = every file in `tracks/` sorted by id, five held-out generator seeds, time-trial laps and seed, gauntlet schedule version and seeds per track. The full `paddock bench` runner is Phase 7; build the scoring pieces now so it only needs wiring.
- Standings: time-trial score, race rating, baselines, and gap closed (0% at the random baseline's score, 100% at the unlimited optimizer's, linear between, not clamped). Baseline entries are JSON files in `packages/baselines/entries/` that the balance-engineer will generate later; load whatever is there on first run (the directory may be empty or missing now) and mark them `kind: "baseline"`.

**Tracks.** Public tracks are the files in `tracks/` (none exist yet; the driver-engineer adds three). Make the tracks directory configurable so your tests use their own fixture tracks.

**HTTP, WebSocket, MCP.** One process, one port (default 4700, `--port`). Follow `docs/briefs/api-sketch.md`: REST under `/api`, the tools mirrored as plain HTTP under `/api/tools/:tool`, WebSocket events at `/ws`, MCP Streamable HTTP at `/mcp`, and the built web UI (`packages/web/dist`, if present) served at `/`. MCP uses the official `@modelcontextprotocol/sdk`; check its current docs for the stdio and Streamable HTTP server APIs rather than relying on memory. Bind to localhost only.
- Live workshop: when a test run finishes, broadcast a `test_run` event so the UI can fetch and play its replay. Test laps are computed first and then streamed/fetched; the simulator is a pure function.
- stdio MCP (`paddock mcp`): if a Paddock server is already running on the port, proxy to it so the UI sees the session live; otherwise run in-process against the same data directory. Log which mode it picked to stderr (stdout is the MCP channel).

**CLI (`paddock`).** `paddock` / `paddock start` (server + UI + MCP on one port, prints the URL and the one-line commands to connect Claude Code and Codex), `paddock mcp` (stdio), `paddock entry list | export <id> [file] | import <file> | remove <id> | archive <id>`, `paddock race <entry ids...> --track <id> --laps N`, `paddock gauntlet <id>`, `paddock standings`, `paddock verify <race id | --all>`. A root-level `pnpm start` should run it (propose the root script in your report; the orchestrator adds it). `paddock bench` is Phase 7: leave a clear seam.

**First run.** With an empty data directory: load the baseline entries if any exist, and create a sample race among them so there is something to watch. Must not fail when there are no baselines yet.

## The gate you are building toward (BUILD.md Phase 5)

qa-verifier will test these from a fresh context with its own mock agent. Write your own tests for each as well, including a small scripted MCP client that exercises both transports.

- A scripted agent completes the full loop over MCP on both transports: begin, rules, tests, submit, race, standings.
- The 21st test run in benchmark mode is rejected.
- A frozen entry cannot be modified through any tool or endpoint.
- Removing an entry updates standings. Re-adding it and re-simulating reproduces the earlier ratings exactly.
- Benchmark mode hides other entries and held-out tracks until submission.

Also required: `pnpm format:check`, `pnpm lint`, `pnpm typecheck`, `pnpm build`, `pnpm test` pass; `./check.sh quick` passes in your worktree. Tests must not leave servers running or write outside the worktree (use `.tmp/` for data directories and pick free ports).

## Rules

- The server is the only place results are computed. It never trusts a client-supplied result.
- No LLM calls. No network beyond the npm registry. Localhost only.
- No faking, no skipped tests, no weakened checks.
- If stuck on one problem after two real attempts, you may ask for a second opinion with `scripts/ask-codex.sh "question with file paths and the failing output"` (read-only reviewer; verify what it says).
- Commit small and often on `track/server`, plain human messages, no AI attribution. Never push.
- Commit `docs/API.md` and the shared API types early (first few commits), because the web team integrates against them.

## Final report

1. What was built (modules, endpoints, tools, CLI commands, storage layout)
2. Evidence: commands and result summaries, including your own check of each gate item
3. Decisions the brief did not settle (SQLite choice, rating algorithm, gauntlet schedule, stdio proxy behavior)
4. Proposed changes outside your ownership (schemas, root scripts)
5. Known gaps, and anything that depends on the real simulator, the tracks, or the baselines landing
