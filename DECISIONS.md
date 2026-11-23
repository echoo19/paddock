# Decisions

Choices made during the build that `SPEC.md` did not settle. Newest last.

| Date | Decision | Alternatives | Reason |
| --- | --- | --- | --- |
| 2026-11-23 | Ran `git init` in the project directory and created `build/v1` from an initial commit of the two specs. | Stop and ask. | The directory was not a git repo at kickoff and BUILD.md requires one. |
| 2026-11-23 | Toolchain (Rust 1.100.0, wasm-bindgen 0.2.130, pnpm 12.23.0, Playwright browsers, package caches) installs into `.toolchain/` inside the repo via `scripts/bootstrap.sh`; `scripts/env.sh` puts it on PATH. | Standard rustup install into `~/.rustup` and `~/.cargo`. | Rust and pnpm were missing, and "Stay in the repo" forbids files outside the project and global config changes. |
| 2026-11-23 | Build WASM with `cargo build` plus `wasm-bindgen-cli` instead of wasm-pack. | wasm-pack. | wasm-pack downloads tools to a cache outside the repo. Same output, fewer moving parts. |
| 2026-11-23 | Orchestrator wrote the schemas, examples, conventions, and briefs for Phase 0, and delegated the mechanical workspace scaffolding (Cargo and pnpm workspaces, type plumbing) to two subagents. | Orchestrator does all of Phase 0 by hand. | Jake asked for Opus subagents to do the building. Contracts stay with the orchestrator. |
| 2026-11-23 | Subagents are launched as general-purpose Opus agents that read their role file in `.claude/agents/`. | Launch by the project agent type names. | Agent definitions added mid-session are not guaranteed to be loaded until a restart. The role files are the same either way. |
| 2026-11-23 | Percent parameters are 0-100 numbers with a `_pct` suffix in the design JSON. | 0-1 fractions. | Matches the tables in SPEC.md, which agents will read. |
| 2026-11-23 | Tracks are authored as closed Catmull-Rom control points with constant width. The simulator derives `TrackGeometry` (dense centerline, edges, curvature, corners), which is what agents and the browser receive. | Store dense polylines in track files. | Small readable files make "how to add a track" simple, and one derivation in WASM keeps geometry identical everywhere. |
| 2026-11-23 | The ruleset JSON carries component physics (engine curves, tire grip, aero areas, masses) as well as costs and limits. | Hard-code component physics in Rust. | Lets balance be tuned as data and makes `get_rules` fully describe the car model to agents. |
| 2026-11-23 | Minimum mass is a rejection rule: a design under `min_mass_kg` is invalid. | Auto-ballast to the minimum. | SPEC says minimum mass is "enforced by the validator". |
| 2026-11-23 | "Live" test laps are computed first, then streamed to the browser at playback speed. | Step the simulator in real time. | The sim runs hundreds of times faster than real time, so the user still sees each lap as it arrives, and the sim API stays a pure function. |
| 2026-11-23 | Replays are JSON with integer channels sampled at a fixed interval; the browser interpolates. Timing-tower gaps are computed in the browser from the progress channel. | Binary replay format. | Readable, schema-validated, and compresses well. |
| 2026-11-23 | `time_lost_s` per corner is filled in by the server by comparing against the reference car's cached run on the same track. | Simulator runs the reference lap inside every test. | Keeps the simulator a single-car pure function and avoids doubling test cost. |
| 2026-11-23 | Added schemas beyond the seven BUILD.md names: `track-geometry` and `validation-result`. | Fold them into Track and leave validation untyped. | Both cross the sim boundary and are read by agents. |
