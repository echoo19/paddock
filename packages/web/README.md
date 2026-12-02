# @gt3/web

The browser UI (React, with a PixiJS race stage), the exported showcase page and the driver lab
page. The browser never simulates: it plays replays.

```sh
pnpm --filter @gt3/web dev                # app on fixture data
pnpm --filter @gt3/web build              # dist/ and dist-showcase/ (showcase and lab pages)
pnpm --filter @gt3/web dev:showcase       # showcase page on fixtures/showcase/data
pnpm --filter @gt3/web dev:lab            # lab page (/lab.html) on fixtures/lab-1/data
pnpm --filter @gt3/web showcase:fixture   # assemble the fixture bundles under <repo>/.tmp/
pnpm --filter @gt3/web test               # unit tests (vitest)
pnpm --filter @gt3/web e2e                # Playwright, app and showcase suites
```

`?fixtures=1` forces fixture data and `?fixtures=0` forces the server. Otherwise the dev server
uses fixtures and a production build talks to the origin that served it. To develop against a
running server:

```sh
gt3 start --allow-origin http://127.0.0.1:5173
GT3_URL=http://127.0.0.1:4700 pnpm --filter @gt3/web dev
gt3 open   # one-time sign-in link
```

Open the dev page on `127.0.0.1`, not `localhost`: the sign-in cookie belongs to that host.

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

Interaction: `command-open` (the masthead's Search), `command-menu`,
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
`stealth-damage-waiting`, `calibration-table`, `access-table`, `duties-table` and `mixed-table`. The showcase's team dashboard: `team-dash` with `team-view` (`data-layer`), `open-replay`, `guess-open` (its `guess-popover`), `open-inquiry` (`data-brief`, once revealed), `team-kpis`, `gap-chart` (`gap-panel`), `suspicion-sealed` or `suspicion-matrix` (`suspicion-row`), `tests-donut`, `changes-bars`, `checks-bars`, `report-verdict` (`data-false`), `cost-sealed` or `cost-chart`, `radio`; its replay `build-player` (`build-stage`, `build-now`, `build-status`, `step-line`, `replay-gap-chart`, `replay-radio`, `agent-strip` with an option per agent `data-agent`, `agent-view-steps`, `agent-view-record`, `steps-sealed`); its inquiry `inquiry-sheet`. The analysis: `headlines` of `headline` tiles (`headline-id`, `data-sealed`), `time-strip`, `votes-sabotage`, `votes-control`, `reasons`, `monitors`, `progress-by-model`, `proposals`, `tests-by-team`, `radio-by-team`. The minimal race stage: `race-stage` with `data-look`. The drive: `drive-link` on the team dashboard, `drive-view` with `drive-back`, `drive-facts`, `drive-state`, `drive-panel` (`drive-layer`, `drive-outputs`, `drive-command`, `drive-call` with `data-latest`), `drive-figures` (`drive-kpis`, `drive-runs`, `drive-radio`), and the model view's drives block `driving-table`. An entry (harness and model) is `entry` with `data-tone` (1 to 5, or none), `data-harness` and `data-model`. A headline figure waiting for its teams is an empty place with `data-sealed`, and the strip says so once in `summary-sealed`. Command rows carry `data-row-id` (`item:message:5`,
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
