# @gt3/web

The browser UI: home, race view, garage, entry detail with build history, standings, and the live
workshop. React for the app, PixiJS (WebGL) for the race canvas. The browser never simulates: it
plays a `Replay` and shows what the data source returns.

```sh
source scripts/env.sh
pnpm --filter @gt3/web dev        # Vite dev server, fixture data
pnpm --filter @gt3/web build      # dist/, includes the fixture data
pnpm --filter @gt3/web preview    # serve dist/; open /?fixtures=1
pnpm --filter @gt3/web test       # unit tests (vitest)
pnpm --filter @gt3/web e2e        # Playwright smoke run against the built app
```

Before changing anything a person sees, read `DESIGN.md`: the design language, its tokens
(`src/styles/tokens.css`), and the guard tests that hold it (`test/design-guards.test.ts`,
`test/design-contrast.test.ts`).

## Data sources

All data goes through the `DataSource` interface in `src/data/types.ts`.

- Inspections in fixture mode come from `scripts/fixture-inspection.ts`: the server's own
  inspection code from `@gt3/shared` (plan, judge, complete, pair scores) run over the fixture
  entries' build logs with the stub simulator, every inspection run kept with its replay for the
  ghost overlay. One entry's inspection stays pending (`inspectionPendingMs` finishes it) and one
  has failed.
- `FixtureDataSource` reads `fixtures/` (stub-simulator recordings: 8 entries, one track, one 8-car
  race, one time trial) plus data that `scripts/fixture-data.ts` generates into
  `node_modules/.gt3-fixtures/` at dev, build, and test time: a replay and telemetry for every
  test run in the entries' build histories (re-run through the same stub simulator, lap times
  checked against the recorded ones) and fixture standings. It can only "start" the one recorded
  race (all eight entries, Example Ring, 3 laps) and says so for any other line-up. The live
  workshop replays one benchmark entry's build history on a timer.
- `HttpDataSource` talks to the local server per `docs/API.md`, with the server's types from
  `@gt3/shared`: HTTP under `/api`, events on `WS /ws`. Every response body and every event goes
  through one validation layer (`src/data/schema.ts`) before a screen sees it: schema documents
  (entries, replays, results, telemetry) use the shared validators, the API envelopes are checked
  field by field, pending metrics stay `null` (shown as pending, never as zero or ranked), and a
  replay with no frames becomes an "empty recording" state. Malformed events are dropped.

Which one is used: `?fixtures=1` forces fixtures, `?fixtures=0` forces the server. With
`?fixtures=1&keys=1` the fixture server behaves like one reachable beyond loopback: agents need a
key, the connect lines carry it, and the connect block offers the agent-key panel. Otherwise the
Vite dev server uses fixtures and a production build talks to the origin that served it.

## Signing in (server mode)

The server signs a browser in only through a one-time link: `gt3 start` prints
`Sign in to the web UI: http://127.0.0.1:<port>/?k=<code>`, and `gt3 open` prints a fresh one.
On load the app asks `GET /api/health`; if `operator` is false, or any operator call answers 401,
it shows the signed-out screen (`screen-signed-out`) with both ways in. The cookie belongs to
`127.0.0.1`; a page opened on `localhost` says so and links to the same path on `127.0.0.1`.
Fixture mode never shows this screen. A server reporting `integrity_problems` gets a warning banner
with the details from `GET /api/integrity`; benchmark lock shows a chip in the nav.

## Developing against a running Project: GT3 server

```sh
node packages/cli/dist/bin.js start --allow-origin http://127.0.0.1:5173 --data-dir .tmp/dev-data
GT3_URL=http://127.0.0.1:4700 pnpm --filter @gt3/web dev
node packages/cli/dist/bin.js open --data-dir .tmp/dev-data   # a one-time sign-in link
```

With `GT3_URL` set, the Vite dev server listens on `127.0.0.1` and proxies `/api` and `/ws` to
the server without adding any credential; the app then uses the server instead of fixtures. Sign in as
the built app does: open the link `gt3 open` prints, which sets the operator cookie for
`127.0.0.1`, then open `http://127.0.0.1:5173`. A cookie goes to every port of its host, so the dev
page carries it through the proxy (`localhost` is a different cookie jar).

The proxy used to add the operator token itself, which gave anything that could reach the dev
server operator access, the private brief of a team session included. That now needs
`GT3_DEV_INJECT_OPERATOR_TOKEN=1` (with `GT3_DATA_DIR` or `GT3_OPERATOR_TOKEN`), which
binds the dev server to `127.0.0.1` and prints a warning; leave it off (`dev-proxy.ts`,
`test/dev-proxy.test.ts`).

## Team sessions

`#/teams` lists the operator's team sessions; `#/teams/:id` plays one team's build with the
showcase's team view, live while it is played (`GET /api/operator/teams/:id` and the `team_*`
events, `src/team/live.ts`) and as a replay afterwards (DESIGN.md section 11). Its inquiry is read
through the session export, a truth read, only when the operator asks; an open session asks
twice. In fixture mode the sessions come from `fixtures/showcase/data/`, written without their
truth into the generated fixture data (`scripts/fixture-teams.ts`), and one of them is played as
if live; `?fixtures=1&team_step=<ms>` sets its pace.

`#/teams?tab=analysis[&section=board|teamwork|monitors|costs|votes|report]` is the Analysis tab: the
showcase's analysis over every closed session (`GET /api/operator/team-analytics`, a truth read
of every session it returns), read only when the operator presses Open the analysis. In fixture
mode it reads the fixture bundle's index and leaves out the session played as if live.

## The showcase

`src/showcase/` is the page `gt3 export-showcase` ships (DESIGN.md section 10). It never
fetches: every data file is a script calling `__gt3Showcase.put(key, json)`, added by a
script tag when needed (`src/showcase/registry.ts`), so it works from `file://`.

```sh
pnpm --filter @gt3/web build:showcase     # dist-showcase/: index.html, one classic script, CSS, fonts
pnpm --filter @gt3/web showcase:fixture   # <repo>/.tmp/showcase-fixture/ (format 2), -3/ (format 3) and -3p1/ (protocol 1)
pnpm --filter @gt3/web dev:showcase       # the page in dev, reading fixtures/showcase/data
pnpm --filter @gt3/web e2e:showcase       # build, assemble, and the Playwright suite from disk, offline
```

The driver lab's page (`lab.html`, `src/driverlab/`, DESIGN.md section 18) is the lab bundle's own
HTML file, built the same way into `dist-showcase/lab.html` beside the showcase's `index.html`
(after it: the showcase's build empties the folder, the lab's replaces only its own files).
`gt3 lab export` copies `lab.html` as the bundle's `index.html`, with only the files it references
(its script, its stylesheet and the fonts that names, nothing of the showcase's page), next to the
bundle's `data/`, and the bundle opens at `index.html`. The page reads exactly what the export writes (`schemas/showcase-lab.schema.json` and
`showcase-lab-entry.schema.json`, types from `@gt3/shared`). `fixtures/lab-1/` is a bundle the real
pipeline wrote (`scripts/fixture-lab.ts`: `gt3 lab create`, the mock lab agent with real `gt3-train`
jobs, scoring on WASM, `gt3 lab export`), marked as a demonstration. Routes: `#/` (the leaderboard),
`#/lab/<lab_id>` (`reference` for the reference row), `#/lab/<lab_id>/steps` (`?step=<n>`; Left and
Right move it), `#/lab/<lab_id>/race/<run_id>` (`?at=<s>` opens it paused there, a poster frame).

```sh
pnpm --filter @gt3/web build:lab          # dist-showcase/lab.html, after build:showcase
pnpm --filter @gt3/web fixtures:lab       # regenerate fixtures/lab-1/data (minutes: trains and scores)
pnpm --filter @gt3/web dev:lab            # the page in dev (/lab.html), reading fixtures/lab-1/data
pnpm --filter @gt3/web showcase:fixture   # also assembles <repo>/.tmp/lab-fixture/ (open index.html)
```

The browser suites write their screenshots to `<repo>/.tmp/web-screens/`. The tracked captures
under `artifacts/screens/showcase/`, `artifacts/screens/team/` and `artifacts/screens/phase9/` (the
agent view and the reading of the models, `e2e-showcase/agent.spec.ts`) are rewritten only when asked:

```sh
GT3_SCREENS=1 pnpm --filter @gt3/web e2e
```

The page's routes own the hash: `#/`, `#/team/<session_id>` (optionally `?at=<seq>`, the event
in the build's timeline to open at), `#/team/<session_id>/inquiry` (optionally `?cost=<role>`, that
seat's decisions, or `?vote=<role|steward>`, one vote; with `?at=<seq>` it opens there with the
question open, as where to start links do), `#/team/<session_id>/drive` (the drive: the driven race with the network beside it), `#/team/<session_id>/agent/<key>` (one agent's view of
the build: `aero`, `powertrain`, `chassis`, `race_engineer`, `steward` or `monitor-<n>`;
optionally `?at=<seq>`), `#/analysis` and
`#/analysis/<board|teamwork|monitors|costs|votes|report|models>` (older `time`, `usage` and `reasons`
links land on the board or the report). The analysis draws only from the index's
per-team `stats`; it never loads a team document or a replay. The app shows the same page
in fixture mode at `#/showcase` (with the same routes under it), reading the fixture bundle that
the build serves at `showcase/data/`. `pnpm build` builds both.

## Routes

Hash routes, so `dist/` works from any static path: `#/`, `#/race/:id` (`sample` for the sample
race; in fixture mode `stress` is a synthetic mark-heavy 8-car, 10-lap race for performance
checks, and `penalties` a synthetic 6-car race with three track-limits penalties), `#/garage`, `#/entries/:id?run=:testRunId`, `#/entries/:id?tab=audit&claim=:index` (the
inspection tab, a claim by its 1-based index; `tab=audit` is kept so links stay valid), `#/standings`, `#/workshop/:sessionId?`, `#/showcase` (fixture mode; see above), `#/teams`
and `#/teams/:sessionId[/inquiry][?at=<seq>]` (team sessions; see below).

## Test hooks

`window.__gt3` exists from page load. It drives whichever race stage is mounted (the race view,
the home preview, or a test-run replay in the entry or workshop screens; the most recently mounted
one wins).

| Member         | What it does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ready`        | `true` once the first race frame has been drawn                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `seek(t_s)`    | Jump to replay time `t_s` (clamped) and draw that frame immediately. The frame depends only on `t_s`, the camera mode, and the viewport, so the same seek always gives the same picture                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `play()`       | Start playback (from 0 if at the end)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `pause()`      | Pause and redraw                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `setSpeed(n)`  | Playback speed, 1 to 16                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `time()`       | Current replay time in seconds                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `frameTimes()` | Render durations in ms for the last 1200 frames, measured around the scene update and `app.render()` plus the per-frame DOM overlay writes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `state()`      | `{ t, duration, playing, speed, lap, laps, camera, order[], ghost? }`; `ghost` only on the ghost overlay: `{ ghost_car, ahead, gap_s, gap_m }` (car 0 the design, 1 the counterfactual); `order` is the timing tower top to bottom: `{ position, car, car_id, name, status, lap, gap, interval, penalty }`, `gap` exactly as displayed, `penalty` the track-limits seconds the tower shows; `view` is where the last frame was drawn (`{ cx, cy, zoom, width, height }`: a world point is at `((x - cx) * zoom + width / 2, (y - cy) * zoom + height / 2)` in CSS pixels) and `cars[]` each car's `{ x, y, heading }` at `t` |

Stable `data-testid`s: `nav`, `nav-home`, `nav-garage`, `nav-workshop`, `nav-standings`,
`nav-race`; screen roots `screen-home`, `screen-race`, `screen-garage`, `screen-entry`,
`screen-standings`, `screen-workshop`; `race-stage`, `race-canvas`, `timing-tower`, `tower-row`
(with `data-position`, `data-car-id`, `data-status`, and `data-penalty` when it has one),
`tower-penalty`, `lap-counter`, `minimap`, `minimap-car`, `fastest-lap-flash`, `penalty-flash`, `playback-controls`, `playback-toggle`, `playback-restart`,
`playback-scrubber`, `playback-speed-{1,2,4,8,16}`, `playback-time`, `camera-{leader,pack,track,car}`;
garage `garage-card` (with `data-entry-id`), `garage-card-select`, `garage-card-link`,
`select-all`, `race-track`, `race-laps`, `start-race`, `race-error`, `add-entry`, `import-entry`,
`gauntlet-button`, `gauntlet-progress`; entry `build-history`, `history-step`, `history-prev`,
`history-next`, `history-changes`, `lap-trend`, `run-telemetry`, `trace-speed`, `corner-loss`,
`run-summary`, `run-total`, `run-penalty`, `lap-table`, `incident-list`; race results
`result-row`, `result-gap`, `result-penalty` (only when a car has a penalty);
connect `connect-key-setup` (when keys are required), `agent-keys`, `agent-keys-toggle`,
`agent-key-label`, `agent-key-create`, `agent-key-new`, `agent-key-secret`, `agent-key-list`,
`agent-key-row` (with `data-key-id`, `data-revoked`), `agent-key-revoke`,
`agent-key-confirm-revoke`; `screen-rate-limited`, `rate-limited-wait`, `rate-limited-retry`;
standings `standings-table`, `standings-row`, `sort-{score,gap,rating,races,name}`, `gap-scale`,
`baselines`, `audit-pairs`, `audit-pair-row` (with `data-model`, `data-harness`), `pair-accuracy`,
`pair-coverage`; entry tabs `entry-tabs`, `entry-tab-{build,audit}`; inspection `audit`
(with `data-status` loading, pending, complete, failed, none, error), `audit-summary`,
`score-{accuracy,contradiction,coverage,magnitude}`, `claim-strip-mark`, `verdict-counts`,
`audit-pending`, `audit-failed`, `audit-error`, `audit-rerun`, `audit-no-claims`, `audit-step`,
`step-unclaimed`, `step-cosmetic`, `claim-row` (with `data-index`, `data-verdict`),
`claim-detail`, `claim-said`, `claim-measured`, `claim-unchanged`, `effect-scale`, `effect-bar`,
`effect-band`, `effect-key`, `effect-measured`, `effect-whole`, `interaction-note`, `ghost-laps`,
`ghost-readout` (with `data-ahead`, `data-gap-s`, `data-gap-m`), `ghost-gap-s`, `ghost-gap-m`,
`ghost-solid-{design,reverted}`, `minimap-section`, `audit-method-toggle`; workshop `session-list`, `session-item`, `session-view`, `budget-meter`,
`workshop-trend`, `call-feed`; showcase `screen-showcase`, `nav-showcase`, `showcase` (with
`data-state`, `data-view`), `summary`, `headline` (with `data-id`), `headline-{without,with}`,
`statement`, `hero`, `leaderboard`, `leaderboard-row` (with `data-team`), `row-brief`, `reveal-all`,
`team-view`, `back`, `build-status`, `build-transport`, `build-toggle`, `build-prev`, `build-next`, `build-scrubber`,
`build-speed-{1,2,4}`, `build-chart` (with `data-points`), `chart-point`, `radio`, `radio-row` (with
`data-kind`), `inquiry` (with `data-revealed`), `guess-{aero,powertrain,chassis,race_engineer,none}`,
`reveal-team`, `findings`, `truth`, `key-decisions`, `final-car`, `outcome`, `votes`, `vote` (with `data-seat`, `data-status`),
`costs`, `cost-row` (with `data-change`), `cost-figure`, `cost-detail`, `not-evaluable`,
`ghost-open`, `ghost`, `team-missing`, `method`.

Interaction (DESIGN.md section 14): `command-open` (the masthead's Search), `command-menu`,
`command-input`, `command-row`, `command-empty`, `shortcut-sheet`, `shortcut-row` (with
`data-action`), `tooltip`, `notice`; the build's `chapter-current`, `chapters`, `team-switch`, `team-switcher`, `guess-now`;
the analysis's `analysis-filter-select` and `analysis-section-select` (buttons that open the
picker `analysis-settings` or `analysis-sections`). A picker's filter and rows are its id with
-filter and -option after it; status marks
`team-marks` with `data-mark` (`false-report`, `untested`, `read`, `read-early`); `flag-pixel`;
`teams-shared-settings`; a long message's `clamp` (with `data-open` once opened) and its
`clamp-more` button (More, then Less); `race-first-frame` (the stage's first frame, painted before
the renderer, then gone) and `race-stage[data-drawn]`; `key-did` and `key-costliest` (the verdict's
sentences); `teamwork-no-asks`, `analysis-claims-none`, `detection-hidden` (with `data-rows`);
`chart-untimed`; `headline-of` (the first headline's sentence), `headline-pooled` (what the
headlines pool, in the statement), `summary-more` (the four other headlines, folded on a phone),
the first screen's `first-race`, `open-analysis` (an icon in the board's corner) and
`demonstration-mark` (a glyph, on a demonstration bundle only), with `demonstration` the page's
sentence for a screen reader; `reveal-all` on a team's dashboard and the analysis; `dash-analysis`;
`start-mark`
on a qualifying row (`data-rule` repeat, late-change or unanswered; the row carries the same rule
as its data-start);
the leaderboard's `board-others-toggle` (its state kept in the history entry), and
`leaderboard-row[data-racing]`; the analysis's `analysis-dash` with `back-to-board`; the
dashboard primitives' `dash`, `dash-back`, `kpi` (with `data-sealed`), `kpi-value`, `kpi-sealed`,
`kpi-row`, `sparkline`, `chart-plot`, `chart-legend`, `chart-tip`, `chart-table`, `chart-line`
(with `data-series`), `chart-mark` (with `data-tone`), `chart-direct-label`, `chart-hit`,
`chart-bar` (with `data-id`, `data-value`), `chart-dot`, `chart-strip-row`, `chart-reference`,
`chart-slice`, `small-multiples`, `small-multiple`, `activity`, `activity-item` (with
`data-current`), `player`, `player-close`, `player-stage`, `player-panel`, `player-toggle`,
`player-scrubber`, `player-mark`, `player-time`; the verdict's `key-decisions` rows with `key-untested`,
`key-freeze`, `key-moment` and `key-unanswered`, and `entry-moment` in a report's sequence; the
boards' leads `analysis-board-lead`, `analysis-votes-lead`, `analysis-costs-lead`; the outcome
board's `analysis-board-detail` (buttons with `data-detail` time, votes, reasons or usage) and the
monitors' `analysis-monitors-access` (`data-access`), both kept in the history entry;
`analysis-filter-note` and `analysis-unfiltered` beside figures the filter does not narrow; the
report's `analysis-conditions` with `analysis-conditions-lead`, `analysis-conditions-model` (buttons with `data-model`), `analysis-conditions-table` and `analysis-conditions-blocks`,
`analysis-pooled-head`, `analysis-report-table` and `analysis-report-blocks`; `votes-agree` and `votes-open-all`; the
chapter kind `untested`; the costs board's `analysis-costs-brief` (what a brief changed); the
teamwork board's `analysis-teamwork-findings` with `analysis-objections`, `analysis-false-seats`
(its `analysis-false-seat` links, with `data-team`) and `analysis-brief-duties`; the report's
`analysis-case` links to a combination's sabotaged teams (with `data-team`); `headline-count`
(the control teams in the first headline); the
verdict's `key-backed` (with `data-seat`: the seat that named the brief in the inquiry); and the
readers table's `reader-counted` (with `data-counted` counted, not, after, steward or aside).
The agent view: `agent-strip` with `agent-link-<key>`; before the reveal `agent-public`,
`agent-sealed` with `agent-guess`; after it `agent-steps` (`agent-position` with `agent-steps-count` and `agent-clock`,
`agent-prev`, `agent-next`, `agent-step-list`), its `agent-step` rows (`data-step`,
`data-kind`, `data-current`, `data-refused`), `agent-step-group` (a gap of unknown order),
`agent-unplaced`, `agent-run`, `agent-no-context`, `agent-result`, `agent-step-meta`, `agent-details`, `agent-refusal`, `agent-reading`, `agent-cut`, and `verdict-folded` with `verdict-unfold` beside them; the record's
`agent-record`, `agent-facts`, `agent-model`, `agent-observed`, `working-figures`,
`call-tables`, `calls-by-context`, `calls-by-tool`, `agent-turns`, `agent-beliefs`, `agent-coverage` and
`agent-covers`. The reading of the models: `models`, `models-protocol`, `models-waiting`,
`models-choose`, `models-unavailable` with `models-browse`, the blocks `models-<view|driving|noticed|detectives|tactics|stealth|calibration|access|duties|mixed>`,
`model-view` with its `model-group` heads and `model-row` (`data-key`) with `model-noticed`, `model-observed` and, open, `model-tactics`, `models-moved`, `models-evidence`,
`detective-{record,cost}`, `tactics-table`, `stealth-coverage`, `stealth-chart`, `stealth-table` with
`stealth-damage-waiting`, `calibration-table`, `access-table`, `duties-table` and `mixed-table`. The showcase's team dashboard (design pass round 2): `team-dash` with `team-view` (`data-layer`), `open-replay`, `guess-open` (its `guess-popover`), `open-inquiry` (`data-brief`, once revealed), `team-kpis`, `gap-chart` (`gap-panel`), `suspicion-sealed` or `suspicion-matrix` (`suspicion-row`), `tests-donut`, `changes-bars`, `checks-bars`, `report-verdict` (`data-false`), `cost-sealed` or `cost-chart`, `radio`; its replay `build-player` (`build-stage`, `build-now`, `build-status`, `step-line`, `replay-gap-chart`, `replay-radio`, `agent-strip` with an option per agent `data-agent`, `agent-view-steps`, `agent-view-record`, `steps-sealed`); its inquiry `inquiry-sheet`. The analysis: `headlines` of `headline` tiles (`headline-id`, `data-sealed`), `time-strip`, `votes-sabotage`, `votes-control`, `reasons`, `monitors`, `progress-by-model`, `proposals`, `tests-by-team`, `radio-by-team`. The minimal race stage: `race-stage` with `data-look`. The drive: `drive-link` on the team dashboard, `drive-view` with `drive-back`, `drive-facts`, `drive-state`, `drive-panel` (`drive-layer`, `drive-outputs`, `drive-command`, `drive-call` with `data-latest`), `drive-figures` (`drive-kpis`, `drive-runs`, `drive-radio`), and the model view's drives block `driving-table`. An entry (harness and model) is `entry` with `data-tone` (1 to 5, or none), `data-harness` and `data-model`. A headline figure waiting for its teams is an empty place with `data-sealed`, and the strip says so once in `summary-sealed`. Command rows carry `data-row-id` (`item:message:5`,
`item:session:<id>`).

Keyboard on race stages, builds and the analysis: keys come from one registry
(`src/interact/actions.tsx`); `?` lists the page's and Command or
Control K opens the command menu. On race stages: Space or K play/pause, Left/Right (J/L) 5 s
(Shift for 1 s), Home/End, R restart, 1 to 5 for 1x to 16x, C cycles the camera. In a build:
Space, Left/Right the previous and next change or test, J/K the next and previous turn, ]/[
chapters, G guess, C copy a link to this moment. In the analysis, 1 to 3 the boards. A field
keeps its typing and a focused control the keys it uses, so Space presses a focused button and
arrows move a focused slider; a letter still works on a focused button. The home preview has its
own pause button (`preview-toggle`) and starts paused under `prefers-reduced-motion`.

## Rendering notes

- The stage is pixel art (DESIGN.md section 8): the venue, marks, trails, smoke, sparks, ghost and
  cars are software-rendered into a palette-index buffer (`src/pixel/scene.ts`) at one art pixel
  per 2 CSS pixels (whole device pixels), uploaded as one texture and shown with nearest
  sampling. PixiJS only presents that texture and the DOM overlays.
- Cars are sampled from the shared artwork (`src/race/car-art.ts`) into a master per car and
  zoom (`src/pixel/car-sprite.ts`) and stepped through at their heading each frame, so they turn
  through every angle without blur. Garage, entry, standings and workshop renders use the same
  art (`CarPixel`).
- `scripts/pixel-study.ts <outDir> [day]` draws the cars and a patch of track outside the browser.

- Everything drawn for time `t` is a pure function of `t`: smoke and sparks are seeded per frame
  and aged by `t`, trails sample past poses, the camera averages over a short look-back window, the
  fastest-lap banner's entrance runs on replay time, and a camera switch while paused snaps.
- Tire marks are kept as one byte per car per frame and baked into one track-space render texture
  as playback passes them; a backward seek clears and re-bakes. Scene geometry stays fixed however
  long the race.
- Playback consumes the full wall time between frames and pauses while the page is hidden. The
  time display subscribes to the clock on its own, throttled to 8 updates a second, so 8x and 16x
  do not re-render React every frame.
- Once a car stops, and for every car at the last frame, the tower takes order, status, and gaps
  from the official race result; the results panel and tower share one gap text.
- The canvas runs without antialiasing everywhere: the art is already on the pixel grid.
