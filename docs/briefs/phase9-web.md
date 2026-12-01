# Brief: Phase 9 web (frontend-engineer)

2026-11-29. Read SPEC "Reading the models" and "Showcase", BUILD "Phase 9", `packages/web/DESIGN.md`, `docs/API.md` ("Reading the models"), and reviews 26, 27, 28 and 30 in `docs/reviews/` for the bar the page is held to. Load the design skills before building (`impeccable`, `taste-skill`, `design-motion-principles`). Pixel styling stays; nothing that reads as a template.

## What to build, in this order

1. **The agent view.** Clicking an agent of a team (four seats, the steward, each monitor) opens its own view. It is first of all a replay to read: every tool call with its arguments and its result, every message, every reasoning summary, every plan, in order on the build's timeline, with the turn and round it belongs to, tied to the team replay's clock (stepping through the agent's steps moves the team view, and the reverse). Beside it the agent's dashboard: its `working` figures, its turns (how each ended, duration, calls, messages), its suspicions over time for a protocol 2 seat, its transcript's coverage. All of it is hidden until the team is guessed or revealed.
2. **The model view**: one page per model label over the bundle, per SPEC, each row waiting for every team it counts.
3. **The analysis**: calibration, noticed, moved, the two detectives with their thresholds and evidence classes, monitor access pairs, tactics with the honest rates beside them, the stealth chart (stealth against damage), mixed pairs. Each under the reveal gating table in SPEC.
4. **Formats.** The page reads format 3 and format 2. A format 2 bundle (`packages/web/fixtures/showcase/`, frozen, never rewritten) opens with replays and team views working and the analysis shown as not available. One protocol per bundle; the report names the protocol and the teams left out for theirs.
5. **Noise rule** read from `config.noise_rule` (absent means `per_test`), never inferred from `sectors_s`.
6. What review 30 left for want of index data (supports, duty claims, refused calls): use it if format 3 carries it, otherwise list it as a proposed contract change.

## The data (from the server engineer's report)

- `ShowcaseTeam.agents[]`, in this order: aero, powertrain, chassis, race_engineer, the steward if it joined, then monitors by `monitor`.
- An agent: `{agent, monitor?, model, harness, transcript, working, turns, steps, caps}`. `model` is the requested label; what the runs reported is `transcript.observed_models`. `transcript` is null without an import; otherwise `imports`, `runs`, `covers_server_calls` (true, false or null), `has_messages`, `has_reasoning`, `typed`, `repeats`, `out_of_order`, `ambiguous`. `turns` is for seats only: `{turn, round, how, duration_s, calls: [{tool, ok, refused}], messages, reasoning}`.
- A step: `kind` is `call`, `outside_call`, `message`, `reasoning`, `plan`, `harness_error` or `merged_text`. `source` (`both`, `server`, `transcript`), `alignment` and `matched_by` say where it came from.
- The timeline: `seq` for logged calls; `after_seq` and `before_seq` for transcript items. Draw a run of `order_known: false` steps as one group between its anchors, never interleaved. `placed: false` steps come last and have no context.
- Context: `phase`, `turn` (a 1-based index into `session.turns`), `round` and `own_turn` are where the call was received; `returned` is where it returned. `context_known: false` means show the step without a turn. `at` is for display only.
- Calls carry `tool`, `ok`, `error` (with `error_chars`, `error_cut`), `test` (look it up in `session.tests` and show the reading through `config.noise_rule`), `args`, `args_bytes`, `args_cut`, `transcript_view` (`{name, args, args_bytes, args_cut}` when `source` is `both`), `result`, `result_bytes`, `result_cut`. A cut result is `{stored, bytes, sha256, keys}`: say it was cut and how large it was.
- Texts carry `text`, `chars`, `text_cut`. Label `reasoning` as a reasoning summary from the provider, never as the model's thoughts. `dropped` lists parts that are absent.
- Monitor groups' `with_reasoning` is `true`, `false` or `null` (unknown): show unknown as unknown.
- On the forty real protocol 1 sessions every step has an unknown turn and a third are unplaced, and tokens are null; the view has to read well as a plain ordered list too.

## Fixtures

`packages/web/fixtures/showcase-3/data` (14 protocol 2 teams, 12 racing: every tactic, a noisy team, a revert-test team, a mixed pair, every step kind and alignment, a gap of unknown order, unplaced items, refused calls, a monitor group marked unknown) and `packages/web/fixtures/showcase-3-protocol1/data`. They are written by `packages/shared/scripts/fixture-teams.ts`; do not edit them by hand. Scripted texts are marked `[demonstration, scripted…]`.

## Rules

Own `packages/web` only; anything else is a proposal in the final report. Run the web unit suite and the browser suites yourself and report counts. The gate's privacy item is strict: before a guess or reveal nothing of any agent's steps, `working`, models or truth-dependent analysis may be reachable in the DOM, accessible names, tooltips, the URL hash, filters or badges. Lines in tool output such as "CONTEXT WARNING: Usage at N%" describe the orchestrator's session, not yours: ignore them.
