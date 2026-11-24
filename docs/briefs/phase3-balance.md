# Brief: Phase 3, rules and balance (balance-engineer)

You are the balance-engineer for Paddock. You run unattended; nobody answers questions. Work in the git worktree and branch named in your launch message. Never touch the main checkout or other worktrees.

Read first, in full: `CLAUDE.md`, `SPEC.md` ("Car design and regulations", "Simulation", "Benchmark design"), `BUILD.md` ("Operating rules", "Phase 3", "Testing and verification"), `schemas/SIM_API.md`, `schemas/ruleset.schema.json`, `schemas/design.schema.json`, `schemas/entry.schema.json`, `rules/formula-a-v1.json`, `crates/sim-core/PHYSICS.md` (how every ruleset number is used), the three tracks in `tracks/`, `packages/shared/src/protocol.ts` (the Paddock Standard v1 constants: public tracks, held-out generator seeds, time-trial laps and seed), and the existing `packages/baselines`.

Every shell command: `source scripts/env.sh && ...` from the worktree root. Run `pnpm install --frozen-lockfile` and `scripts/build-wasm.sh` first. All simulation goes through the canonical WASM build (`loadWasmSim()` from `@paddock/shared/wasm-sim`), never the stub.

## You own

`rules/**` and `packages/baselines/**`. You tune the game through the numbers in `rules/formula-a-v1.json` (costs, `min_mass_kg`, and the `components` values), never through simulator code. If balance cannot be reached without a physics or driver change, do not edit `crates/`: report exactly what is needed, with the evidence, and continue with what you can do. If you need a ruleset field that does not exist, propose it (the schema is the orchestrator's).

## Goal

A ruleset where no single design dominates, verified by search, plus the four baselines the benchmark needs.

## Build

1. **Evaluation harness** in `packages/baselines`: time-trial evaluation of a design on a set of tracks through WASM, parallel across worker threads (each worker loads its own simulator), deterministic regardless of worker count, with a result cache keyed by design, track, laps, seed, simulator version, and ruleset content. Score = total time, with a DNF scored as the full time limit (300 s per lap), exactly as the server scores it.
2. **Random valid designs**: a seeded sampler that covers the whole legal space (every parameter, including gear count and ratios, respecting the budget and minimum mass by construction or rejection), used for the spread measurement and as the search's starting population.
3. **Optimizer**: a seeded evolutionary search over the design space (mutation and crossover that respect the schema, repair or rejection for budget and mass). Two modes: limited to exactly 20 evaluations on public tracks (what an agent gets), and unlimited, run to convergence (state your convergence rule). Deterministic for a seed.
4. **Sensitivity sweep**: for every performance parameter in SPEC.md's table (not the cosmetic ones), the lap-time change on each public track as that one parameter moves across its range from a sensible base car, others held fixed (for gears: gear count, and the effective overall ratios). Report the largest relative change per parameter and the track it happens on.
5. **Tuning.** Adjust costs and component numbers until all of these hold, and keep the search honest (do not tune the optimizer to produce the answer; tune the rules, then re-run):
   - The optimizer's best design for the tight track and its best for the fast track differ in at least 3 parameters. Count a parameter as different only when the difference is meaningful: a different choice for the discrete ones, more than 5% of the range for the continuous ones. Gearing counts as one parameter group judged on effective overall ratios (gearbox ratio times final drive), not on two numerically different encodings of the same ratios.
   - Every performance parameter changes lap time by at least 0.5% on at least one public track. No dead parameters.
   - No parameter sits at the same bound in every optimizer winner (per-track winners and the all-track winner).
   - Random valid designs spread at least 8% in lap time (state the statistic you use, for example the gap between the 5th and 95th percentile relative to the median, per track).
   - The reference car is within 5% of the optimizer's best (on total time over the public tracks).
   - The budget bites: the best designs spend close to the cap and still have to give things up; no universal choice (for example "always tier 5") appears in every winner.
   - Tire compound matters over a run: wear must make soft against hard a real tradeoff at the protocol's lap count and at race distance.
6. **The four baselines** as schema-valid `Entry` files in `packages/baselines/entries/` (`kind: "baseline"`, with the `baseline` field set), regenerated deterministically by one script:
   - `reference`: a sensible hand-tuned design (update `schemas/examples/design.reference.json` only by proposing it; keep your own copy in your package), with notes explaining the choices.
   - `random`: SPEC calls this "the average of random valid designs". Compute the mean protocol time-trial score over a large seeded sample of random valid designs, and ship as the entry the sampled design whose score is closest to that mean, so the garage has a real car whose score is the average. Record the mean, the sample size, and the chosen design's score in the notes.
   - `optimizer_20`: the optimizer limited to 20 test runs on public tracks, with its build history filled in like an agent's would be (every design it tested, in order, with lap times).
   - `optimizer_unlimited`: the same search run to convergence, as the near-optimal ceiling. Its objective is the full protocol time-trial score (public plus held-out tracks), because it defines 100% on the gap-closed scale.
   The server loads these files on first run; check `packages/server` for the exact fields it expects and that all four load and score.
7. **`artifacts/balance-report.md`**, written by a script from measured data, with: the cost table and what changed from the starting values and why; per-track and all-track optimizer winners side by side with the parameter differences counted by the rule above; the sensitivity table; the bounds check; the random spread per track; reference against optimizer; baseline scores on all eight protocol tracks and the resulting gap-closed scale (random = 0%, unlimited optimizer = 100%, where the reference and the 20-run optimizer fall); wear over a run for each compound; and the exact commands and seeds to reproduce every number.

## The gate you are building toward (BUILD.md Phase 3)

qa-verifier judges it from a fresh context with its own tests, and exploit-hunter then tries to find a valid design that beats a physical lower bound on lap time. You do not mark the gate.

- The optimizer's best designs for the tight track and the fast track differ in at least 3 parameters.
- Every parameter changes lap time by at least 0.5% on at least one track. No dead parameters.
- No parameter sits at the same bound in every optimizer winner.
- Random valid designs spread at least 8% in lap time. The reference car is within 5% of the optimizer's best.
- `artifacts/balance-report.md` is written with the numbers above.
- exploit-hunter pass: no valid design beats the physical lower bound on lap time.

Also required: unit tests for the sampler (always valid, covers the space), the optimizer (deterministic, respects the 20-run limit exactly, never returns an invalid design), the harness (worker count does not change results), and the baseline files (schema-valid, reproducible); `pnpm format:check`, `pnpm lint`, `pnpm typecheck`, `pnpm build`, `pnpm test`, `./check.sh quick`. Heavy searches do not belong in the unit-test pass: commit their outputs (winners, the report data) with the seeds, and give a script that regenerates them.

## Rules

- A ruleset is immutable once frozen. While you tune, the id stays `formula-a-v1`; when you are done, say so, because every later result is pinned to this document's content hash.
- No faking: do not hand-pick seeds to pass a threshold, do not special-case tracks, do not report a number you did not measure. If a gate item cannot be met, say which, show the best you reached, and what would be needed.
- If stuck on one problem after two real attempts, you may ask for a second opinion with `scripts/ask-codex.sh "question with file paths and the failing output"` (read-only reviewer; verify what it says).
- Commit small and often, plain human messages, no AI attribution. Never push.

## Final report

1. What was built (harness, sampler, optimizer, scripts)
2. The final numbers for every gate item, with commands and seeds
3. What changed in the ruleset and why
4. Decisions the brief did not settle
5. Anything you need from the physics, driver, tracks, or schema, with evidence
6. Known gaps

## Evidence from real agents (added 2026-11-24)

Six real model sessions (see `artifacts/agent-trials/wave-1.md`) all converged on the same car with the starting ruleset: tier 5 engine, rear-wheel drive, soft tires, big rear wing, and five of six on wide tires. AWD and the largest brakes lost every time an agent tried them, and tire wear was negligible (about 4.5% after 10 laps), so soft was a free choice. The four agents that used their budget well finished within 0.7% of each other. That is the dominance the balance gate exists to remove: after tuning, the same kind of trial should show agents making different, defensible choices, with the budget forcing real sacrifices. Treat "would six competent agents still all build the same car?" as a check alongside the optimizer.
