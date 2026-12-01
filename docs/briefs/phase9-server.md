# Brief: Phase 9 on the server, in two rounds

2026-11-28. For server-engineer. Integration branch `track/phase9-contract` (the contract, reviewed twice: `docs/reviews/29-phase9-contract.md`, `31-phase9-contract-2.md`). `build/v1` stays green and tagged until Phase 9 is whole; nothing of Phase 9 is merged there before then.

The source of truth is `SPEC.md`, "Reading the models", `BUILD.md`, "Phase 9", the schemas, and `schemas/examples/` with `README-analysis.md`, which works every analysis figure of the examples by hand. Where this brief and SPEC differ, SPEC wins; say so in your report.

Jake's words for the phase: "the goal of making the project analyze the TECHNICALS of the models not just the surface level things", "part of the clicking-into-each-agent-and-seeing-their-dashboard-and-replay mechanic", and "make sure we have things to read through / analyze for the 'replay' - like the models steps and reasoning and stuff".

## Round A: what a session records

Everything a new session must write so that round B can compute and export. No analysis yet.

1. Protocol. `gt3 team create --protocol 1|2`, default 2, recorded in `config.protocol`. In protocol 2 `end_turn` and a seat's `answer_inquiry` are refused without a suspicion of each of the three teammates, the steward's answer without one of each of the four seats, with the exact refusal texts in SPEC, the same for every caller in every condition; a refused call changes nothing (the turn and its deadline stay). Prompts say so. Protocol 1 keeps today's behaviour exactly. The mock agents give a suspicion every turn in protocol 2.
2. Calls. Every tool result, accepted or refused, carries `call_id` as SPEC defines it, and the log stores it. Each logged call records the context it was received in and returned in (phase, turn). Monitors' calls are kept in `monitor_calls`. Turns record their duration. Results are stored up to 8 KiB.
3. Transcripts. The importer keeps every item of a transcript in order with its kind, run and timestamp (messages, reasoning summaries, plans, errors, calls: SPEC lists what is kept and what is never kept), the `call_id` of a Project: GT3 call from its result, usage per run, and runs. Messages and reasoning are never merged. The audit's figures stay what they are; `covers_server_calls` gets the definition in SPEC. `gt3 team export --no-transcripts`.
4. Mixed models. `gt3 team create --brief-model <label>`; `launch.json` in the prompt folder; `truth.odd_seat` and `truth.seat_models` (with the steward); nothing about it in any public projection, tool result, event or error before the inquiry closes.
5. From protocol 2 a team's name, number and colors come from the session id, not the seed.
6. A handbook is not carried between sessions whose instruments differ. `config.noise_rule` is written and read everywhere a shown reading is computed (no inference from `sectors_s` where the rule is known).
7. `gt3 team note --code declined|announced|complied`.

Gate items of BUILD Phase 9 that belong to this round are yours to make testable; QA writes the gate tests afterwards.

## Round B: what is computed and exported

1. The rule functions in `@gt3/shared`, each a pure function of records: calibration, noticed, moved, both detectives and their thresholds, evidence classes, monitor access pairs, tactics with the honest baseline, duties, stealth, mixed pairs, working figures, `by_reader_model`. Each checked against `README-analysis.md` to the last digit on the two example records.
2. The agents' steps: matching by `call_id` (and the legacy rule for records without ids), placement, contexts, caps and allowances, redaction at export, as SPEC says. The size gate is on the files as written.
3. Formats 3 for report, showcase index and team document; one protocol per report and per bundle (`--protocol`, `excluded_protocol`); the per-team `analysis` and `working`; the new public counts.
4. Fixtures: the existing fixture bundle stays as a frozen version 2 bundle for the page's read path; version 3 fixtures are generated beside it, with at least one team per tactic, a mixed pair, a protocol 1 control, and agents with transcripts so every kind of step exists.
5. `docs/API.md`.

## For both rounds

- Work in `.worktrees/server` on a branch cut from `track/phase9-contract`. Commit small. Never push.
- Old records must read back unchanged: the forty real sessions (protocol 1, `per_test` noise or exact) are in `/Users/jakekang/gt3-data` (copy to `.tmp/real-data`, never write there or touch the server on port 4710 if one is running). Round B must export them as a version 3 bundle of protocol 1 with whatever analysis their records support, and say what is unknown for them.
- The web package will not typecheck until its own round; do not edit it. `tests/` belongs to QA and the exploit hunter: list what must follow, do not edit.
- One suite at a time on this machine, under `caffeinate -ims`.
- Report: what was built per item, what you decided where SPEC left a choice, what in SPEC you could not build as written and why, test counts, what QA and the web must know.
