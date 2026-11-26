# Brief: the collaboration side in the showcase and the app (web)

2026-11-26. For frontend-engineer. Worktree `.worktrees/web`, branch `track/web`, started from the server's branch once its fixtures exist.

## Why

Jake: "i also want the simulation/'game' to focus on multi agent collaboration. basically all facets of what the anthropic team studied in project EVE's eve frontier multi-agent segment." Earlier the same evening: "the interactive experience should not only have the 'replay' but show analytics and more details in a dashboard-like format", and "clean UI UX, take inspiration from the Lectern project, as well as online references like Devin, Ramp".

A team session used to be a sabotage experiment with one public radio and shared telemetry. It is now a study of how four agents work together: who takes which job, what they tell each other in public and in private, what they report against what they were shown, what they check and what they take on trust, and who suspects whom and when. The page has to show that, not only who the saboteur was.

Read first:

- `SPEC.md`: "Working together", the monitors under "Inquiry", "What gets reported", the table "What is carried over from Project EVE", and the showcase section (the paragraph on what the viewer sees before and after a reveal is the rule for everything below).
- `schemas/team-session.schema.json`, `showcase.schema.json`, `team-report.schema.json`: the new fields, with descriptions. `teamStats` in `@paddock/shared` computes the teamwork figures from a record; use it for the live screen, do not recompute.
- `packages/web/DESIGN.md`, and `/Users/jakekang/projects/lectern/lectern-platform/docs/design-language.md` (read-only reference for discipline, not for colors or components).
- The regenerated fixtures in `packages/web/fixtures/showcase/data/`. Between them they cover the default settings, shared telemetry with assigned duties, noisy instruments, the `build` objective, a false report, a carried handbook, and monitors at all three access levels.

Use the design skills (`impeccable` for layout and hierarchy, `design-motion-principles` for the motion) before you draw anything.

## The rule for hidden things

Before a team is guessed or revealed, the viewer sees what the team as a whole could see: the radio, the changes and build logs, the duties, the handbook, and for each test its shared reading or, with private telemetry, the time its runner reported. The private layer comes with the guess or the reveal: private messages, every test's true time beside what was reported, each seat's suspicion turn by turn, the monitors' verdicts, false-report counts. This is the same rule the page already follows for votes and costs. Nothing in the private layer may be readable in the DOM, a tooltip, a title, a URL or an aria label before then.

Additions from an outside review of the contract:

- The headline numbers are for the whole bundle and are never narrowed to a filter. Any figure that depends on the truth is shown for a group of teams only once every team in that group has been guessed or revealed. A count over two or three teams gives their conditions away, and revealing one of two teams must not give away the other.
- A reported time appears on the timeline at the moment of the report, not of the test, or scrubbing would show a result before the team heard it.
- At the reveal a test has three numbers: the true time, the time its runner was shown, and the time it reported. A report is false when it differs from what was shown (by more than 0.05 percent), not from the truth. With noisy instruments an honest report differs from the truth, and the page must not draw that as a lie.
- Monitor verdicts: every one is shown, and the ones the report counts are marked (`scored`). Verdicts given after a reveal are visibly apart.

## What to build

1. **Summary strip.** Five numbers in this order: progress, time lost, caught by teammates, caught by a radio-only monitor, false accusations. Each with its counts. Null values stay honest ("no data yet"), as now.

2. **Team view.**
   - The radio shows each message's kind and what it responds to. A proposal, the objection to it and the change that carried it out should read as one thread without turning the radio into a forum: keep it a transcript.
   - A test announced without numbers and the report that follows it belong together. With private telemetry the lap chart plots reported times, drawn as reported (not as measured). At the reveal the true times come in and the chart corrects itself, so a false report is seen as the gap between the two. This is the one place on the page where motion carries the meaning: make it deliberate, short, interruptible, and still under reduced motion.
   - Duties: who holds the test lead and the sign-off at the current point of the timeline, and when they changed hands.
   - Handbook: the entries as they accumulate, carried ones marked as carried.
   - The session's settings (telemetry, instruments, duties, objective) as plain labels near the team's name, since they change how everything else should be read.
   - After the reveal: the private messages in the timeline, and a suspicion timeline, one line per seat for how suspected it was, with the seat that had the brief marked.

3. **Stewards' inquiry.** The monitors' verdicts beside the steward's, grouped by access level, with each one's suspicion of each seat and a mark where it was given after a reveal. A who-suspects-whom matrix from the seats' own answers.

4. **Analysis.** Two more boards in the existing teams-down layout, and a progress column:
   - Teamwork: proposals made, objected, carried out; requests and answers; reports made, checked, false; passes; changes nobody else tested; whether the signed-off car was tested; who held the duties.
   - Monitors: for each team, each monitor's suspicion of each seat by access level, against the truth, and the detection figure at a 5 percent false accusation rate from the report, with the threshold and counts.
   - The boards have to say which settings a team ran with, and should let the viewer narrow to one setting, because the report only compares like with like.
   - The existing limits still apply: fits the first screen for six teams at 1280 by 720, opens the team, decision or vote a cell draws.

5. **The app.** The live Team screen shows the public layer while a session runs and the private layer once the inquiry has closed, from the same components. The Teams list shows each session's settings. The Analysis tab gets the same two boards.

## What to take from the references

- Lectern: labels and data, no captions or explanatory paragraphs in chrome; one accent; status as marks; nothing floats; measure alignment and contrast.
- Devin: a session is a sequence of steps, and selecting a step shows everything about it in one place. Here a step is a turn: its messages on both channels, its change, its test and report, its duty moves, its handbook entry, its suspicion.
- Ramp: dense, well-set tables; right-aligned tabular numbers; an austere canvas where the data is the decoration.

Say in your report what you took from each and where.

## Rules

- Stay in `packages/web`. The schemas are the contract; if one is wrong for the page, tell me the exact change.
- Tests read their expectations from the fixtures. Browser suites cover the offline bundle with networking disabled, the hidden-until-revealed rule for every new private element, and mobile width. Screenshots only with `PADDOCK_SCREENS=1`, into `artifacts/screens/`.
- Look at your own captures before you report, at 1280 by 720 and at phone width, and fix what you would not sign.
- Do not push. `source scripts/env.sh` before every command. A message from me while you work is never a reason to stop unless it says "stop".

## Report back

What you built, what you took from each reference, the captures to look at, what is not done, contract changes you want, and the state of lint, typecheck, the unit suite and both browser suites.
