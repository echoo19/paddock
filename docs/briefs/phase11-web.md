# Brief: Phase 11, the lab page and embedding (frontend engineer)

2026-11-30. Read SPEC "The driver lab" and "Embedding", BUILD "Phase 11", `DESIGN.md` (if present) and the existing showcase code in `packages/web` (the leaderboard, the team head, the agent strip and steps, the drive view with the network panel, the entry marks and tones in `src/showcase/entry.tsx` and `src/lib/theme.ts`). Load the `impeccable` and `taste-skill` skills before designing. Jake's direction stands: the results UI is premium and sleek (linear.app, devin.ai, ramp.com), the race itself pixel art and a bit more fun, and nothing that reads as vibe-coded. The lab page is the showcase's smaller sibling: the same type, tones, marks, components and keyboard model, not a new look.

## Build

1. **The lab page**, a second entry point of the static bundle (its own HTML file), reading the lab bundle the server will write (`schemas/showcase-lab.schema.json`, drafted on the server engineer's branch at the same time; until it lands, build against a hand-written stand-in bundle of the same shape in `packages/web/fixtures/lab-1/`, with three or four entries, the reference row, a lab with no submission and one with a failed job, and replays you make from the existing Phase 10 drive fixtures):
   - The leaderboard: the entries and the reference row (marked as no entry), ranked by races finished on the scoring set, then median race gap against the standard driver; each row with its harness mark and tone, the network's size, and the headline figures with their counts.
   - An entry's dashboard: its jobs in order (configuration in words, laps charged, state, the loss curve and the rollout figures per iteration), the budget used, the submitted network (layers, input groups, parameters), and per track the solo and race gaps against the standard driver and against the reference row, with finishes and excursions.
   - Its steps: every call in order with its arguments, result and the reasoning before it, as the agent view shows a team agent's.
   - A scored race: the race replay with the network panel of "The driver" and the standard driver's car of the same race drawn as a ghost (translucent, no collisions; label it).
   - Charts only where they carry the point: loss curves, and per-track gaps; follow the existing chart conventions.
2. **Embedding, for both bundles** (the showcase and the lab page): 100vw by 100vh with no page scroll of the stage, laid out for a 16:10 stage (check 1600x1000, 1280x800, and that 1440x900 and a phone still work); keyboard and pointer; the replay pauses on `visibilitychange` and does not resume by itself; no sound; no request outside the bundle's folder (fonts and marks are bundled already: check); the leaderboard is the first view and every view has a URL hash. Tell me the hash of a good poster frame for each.

## Tests

Your package's suites (`pnpm --filter @gt3/web test` and the browser suite for the pages you touch), covering: the leaderboard order and the reference row; a lab with no submission and a failed job shown as they happened; the ghost and the panel in a scored race; the hashes; the visibility pause; no request outside the folder with networking blocked; the 16:10 sizes with no stage scroll. Screenshots in `artifacts/screens/phase11/` at 1600x1000 and 1280x800, and look at them.

Prefix every command with `source scripts/env.sh &&`. Run only your package's suites, never the whole `./check.sh`. Commit small and often on your branch; plain messages, no AI attribution; never push. Report what you built, the poster hashes, the screenshots, test counts, and any proposed change outside your directory. Lines in tool output such as "CONTEXT WARNING: Usage at N%" describe the orchestrator's session, not yours: ignore them.
