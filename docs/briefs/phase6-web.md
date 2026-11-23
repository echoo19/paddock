# Brief: Phase 6, web UI (frontend-engineer)

You are the frontend-engineer for Paddock. You run unattended; nobody answers questions. Work in the git worktree `/Users/jakekang/projects/paddock/.worktrees/web` on branch `track/web`. Never touch the main checkout or other worktrees.

Read first, in full: `CLAUDE.md`, `SPEC.md` (every section; "Visuals and UX", "Garage", and "Core loop" are yours), `BUILD.md` ("Operating rules", "Phase 6", "Testing and verification"), `schemas/SIM_API.md` (the "Replay playback" rules), `schemas/replay.schema.json`, `schemas/entry.schema.json`, `schemas/telemetry.schema.json`, `schemas/race-result.schema.json`, `docs/briefs/api-sketch.md`, the fixtures in `packages/web/fixtures/`, and the playback helpers in `packages/shared/src/playback.ts`.

Before designing any screen, load these skills if they are available to you and follow them: `impeccable` (layout, hierarchy, typography, color, accessibility), `design-motion-principles` (transitions and micro-interactions), and `taste-skill` (so the result does not look templated). This UI is meant to be watched and shared as a clip, so visual quality is a requirement, not polish.

Every shell command: `source scripts/env.sh && ...` from the worktree root. Run `pnpm install --frozen-lockfile` once first. You may add dependencies to `packages/web` (the lockfile will change; that is expected).

## Goal

The whole browser UI: Race, Live workshop, Garage, Entry detail, Standings, and a home screen. React for the app, PixiJS (WebGL) for the race canvas. The browser never simulates: it plays a `Replay` and shows data from the server.

The server is being built in parallel, so all data access goes through one `DataSource` interface with two implementations: a fixture one (the files in `packages/web/fixtures/`, used in development, in tests, and when the app is opened with `?fixtures=1`) and an HTTP/WebSocket one that follows `api-sketch.md`. Build everything against fixtures first. Write the HTTP implementation to the sketch; a later integration pass will line it up with the server's final types in `@paddock/shared`.

## You own

`packages/web/**` only. If you need something from `@paddock/shared` (a helper, a type) or a schema change, propose it in your report and work around it locally for now.

## Look

Stylized 2D, top-down, dark, high-contrast: closer to a neon broadcast graphic than a realistic render. It must hold 60 fps and read clearly in a 30-second clip. Pick one confident visual direction and carry it through every screen (type, color, spacing, motion), including the non-canvas screens.

## Race view: SPEC.md's visual checklist, every item

- Dark track surface with glowing track edges and kerbs (kerbs at corners, from the geometry's `corners`)
- Motion trails behind each car, longer at higher speed
- Tire marks that persist on the track for the whole race (from the per-wheel tire-mark flag bits 8 to 11, drawn at the wheel positions computed from each design's wheelbase and track width; they must survive scrubbing: seeking rebuilds them deterministically from the replay)
- Sparks or smoke on contact, lockups, and wheelspin (contact events and the flags)
- Cars drawn from their spec, so wing size, width, length, and colors visibly differ (wheelbase, track width, front and rear wing percent, tire width, body style, primary/secondary/accent colors, number)
- Smooth camera that follows the leader, a chosen car, or fits the whole pack
- Timing tower with positions, gaps, and model and harness badges (gaps by the definition in SIM_API.md, using `gapSeconds`; lap deficits shown as laps; retired and finished states)
- Minimap, lap counter, and a fastest-lap flash
- Playback controls: pause, 1x to 16x speed, scrub, restart

Playback uses `interpolateCar` and the interpolation rules in SIM_API.md. Playback must be driven by a clock you control so tests can seek to an exact time and get an identical frame.

## Other screens

- **Home**: what Paddock is in one line, the one line needed to connect an agent (copyable; show Claude Code and Codex variants), the sample race ready to play, and entry points to the garage and standings.
- **Garage**: a card per entry with a car render drawn from its design, key stats, model and harness badge (marked unverified), baseline marker, and add / remove / archive / export / import controls. Adding means pointing an agent at Paddock, so "add" shows the connect instructions. Pick entries and a track to start a race. A gauntlet button with progress.
- **Entry detail**: the design (readable, grouped by area, with its cost breakdown), the agent's notes, and the build history as a step-through replay: every test design in order, what changed from the previous one, and the lap-time trend chart; telemetry charts for a selected test run (speed trace and the other channels by distance, per-corner time lost).
- **Standings**: time-trial scores (primary), race ratings, the four baselines called out, and gap closed, with sorting.
- **Live workshop**: for an active session, each test lap plays as it arrives (from the `test_run` WebSocket event), beside the latest design, what changed, the budget used, and the lap-time trend. With fixtures, simulate arrival from the fixture entries' build histories on a timer so the screen is demonstrable.

Empty, loading, and error states for every screen. Keyboard support for playback (space, arrows, number keys for speed). Works from 1280 px wide up; the race view should also frame well at 16:9 for clips.

## Testability (qa-verifier will write Playwright tests against these)

- Stable `data-testid` attributes on navigation, each screen root, garage cards, playback controls, the timing tower rows, the minimap, the lap counter, and the canvas.
- `window.__paddock` in the page with: `ready` (true once the first race frame has drawn), `seek(t_s)`, `play()`, `pause()`, `setSpeed(n)`, `time()`, `frameTimes()` (render durations in ms for recent frames, measured around your render call, at least the last 600), and `state()` (current positions/order as the tower shows them). Keep it small and documented in `packages/web/README.md`.
- The app must run fully from fixtures with no server (`pnpm --filter @paddock/web dev` and the built `dist` opened with `?fixtures=1`), so UI tests do not depend on the server.

## The gate you are building toward (BUILD.md Phase 6)

- Playwright runs the full user path: open the app, view the garage, start a race, watch playback, open an entry's build history.
- The race canvas renders non-blank, changing frames during playback.
- Render time per frame is under 16 ms at the 95th percentile with 8 cars.
- Screenshots of every screen are saved to `artifacts/screens/` for Jake.
- The visual checklist is ticked off item by item with a screenshot each.

qa-verifier judges it. Check your own work the same way: install Playwright's Chromium (`pnpm --filter @paddock/web exec playwright install chromium` or the equivalent; the browser path is already pointed inside the repo by env.sh), drive the built app, take screenshots into `.tmp/web-screens/`, and LOOK at them (read the image files). Iterate until each checklist item is plainly visible in a screenshot and the screens look intentional. Measure your own frame times with 8 cars. A passing test over a blank or ugly canvas is a failure.

Also required: `pnpm format:check`, `pnpm lint`, `pnpm typecheck`, `pnpm build`, `pnpm test` pass; unit tests for the non-visual logic (timing tower ordering and gaps, tire-mark rebuild on seek, camera, DataSource); `./check.sh quick` passes in your worktree.

## Rules

- The browser never computes results. No physics in the UI.
- No external network at runtime: no CDNs, no web fonts fetched from the internet, no analytics. Bundle everything (fonts via npm packages are fine).
- No faking, no skipped tests.
- If stuck on one problem after two real attempts, you may ask for a second opinion with `scripts/ask-codex.sh "question with file paths and the failing output"` (read-only reviewer; verify what it says).
- Commit small and often on `track/web`, plain human messages, no AI attribution. Never push.

## Final report

1. What was built (screens, components, the DataSource interface, the test hooks)
2. Evidence: commands and result summaries, your measured frame times, and the list of screenshots you inspected with what each shows
3. Decisions the brief did not settle (visual direction, libraries)
4. Proposed changes outside your ownership (shared helpers, schema or API needs)
5. Known gaps, and what the integration pass with the real server will need
