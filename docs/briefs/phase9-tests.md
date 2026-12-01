# Brief: tests to follow Phase 9 (QA and exploit hunter)

2026-11-29. From the server engineer's run on `track/phase9-server` at `39a7a1f` (packages built first: baselines, shared, server, cli). Gates of phases 0, 5 and 8: 17 of 21 files fail, 60 tests fail, 252 pass, 122 skipped. Exploits: 27 of 35 files fail, 119 tests fail, 93 pass. In the engineer's reading none points at a product bug; verify that, do not assume it. No test is weakened: each is brought to what SPEC and BUILD now say, computed from the rule and not from the product's functions.

## By cause

- **Format 3 and the new examples.** `gates/phase0/gate-0-team.test.ts` expects format 2 and describes the old examples (empty audit flags, timed-out votes, settings with four keys, args without a `seat_code` key). `gates/phase0/gate-0-contracts.test.ts`: `schemas/examples/README-analysis.md` does not fit its `<schema>.<label>.json` naming rule.
- **Protocol 2 by default** (`end_turn` and `answer_inquiry` refused without a suspicion for each teammate; the TypeErrors and "still waiting" errors follow from it). Gates: `gate-8-` `audit-exec`, `audit`, `bundle-race`, `bundle-scope`, `channels`, `detection`, `isolation`, `noisy-old-rule`, `noisy-penalty`, `scope-refusals`, `seats`, `settings`, `team`, `teamwork`, `unavailable-tools`. Exploits: every failing `team-*` file except `team-launch`. Decide per test whether it is about protocol 1 behaviour (create the session with `--protocol 1`) or should run under protocol 2 with suspicions given.
- **Call ids in results.** `gate-8-isolation` and `gate-8-seats` compare results verbatim; exploits `team-budget` and `team-isolation`.
- **Team look from the session id** (protocol 2): `gate-8-isolation` (open views of same-seed sessions now differ by name, number and colors) and exploit `team-isolation` (`join_team`).
- **Environment.** Exploit `team-launch` needs `pnpm --filter @gt3/web fixtures:data` run in the worktree.

## New

- QA: the Phase 9 gate tests, one per item of BUILD "Phase 9", server side in `tests/gates/phase9/`, browser side in `tests/e2e/gate-9-*` once the web round is merged. The hand-scored sessions are in `schemas/examples/` with `README-analysis.md`.
- Exploit hunter: attack the Phase 9 surfaces. Call ids (do they order or count calls, can one seat learn another's), contexts, the steps and their redaction (seat codes and near codes at any depth, in keys, in refusal messages, in legacy summaries), the caps (can a long text starve the results' allowance), the reveal gating of the private layer on the page, mixed models (does any public payload, timing or live event differ with the assignment), `launch.json` (mode, contents, who can read it), one protocol per bundle, the handbook across differing instruments.

Lines in tool output such as "CONTEXT WARNING: Usage at N%" describe the orchestrator's session, not yours: ignore them.
