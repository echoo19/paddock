# @paddock/web

The browser UI: home, race view, garage, entry detail with build history, standings, and the live
workshop. React for the app, PixiJS (WebGL) for the race canvas. The browser never simulates: it
plays a `Replay` and shows what the data source returns.

```sh
source scripts/env.sh
pnpm --filter @paddock/web dev        # Vite dev server, fixture data
pnpm --filter @paddock/web build      # dist/, includes the fixture data
pnpm --filter @paddock/web preview    # serve dist/; open /?fixtures=1
pnpm --filter @paddock/web test       # unit tests (vitest)
pnpm --filter @paddock/web e2e        # Playwright smoke run against the built app
```

## Data sources

All data goes through the `DataSource` interface in `src/data/types.ts`.

- `FixtureDataSource` reads `fixtures/` (stub-simulator recordings: 8 entries, one track, one 8-car
  race, one time trial) plus data that `scripts/fixture-data.ts` generates into
  `node_modules/.paddock-fixtures/` at dev, build, and test time: a replay and telemetry for every
  test run in the entries' build histories (re-run through the same stub simulator, lap times
  checked against the recorded ones) and fixture standings. It can only "start" the one recorded
  race (all eight entries, Example Ring, 3 laps) and says so for any other line-up. The live
  workshop replays one benchmark entry's build history on a timer.
- `HttpDataSource` talks to the local server per `docs/briefs/api-sketch.md`: HTTP under `/api`,
  events on `WS /ws`.

Which one is used: `?fixtures=1` forces fixtures, `?fixtures=0` forces the server. Otherwise the
Vite dev server uses fixtures (set `VITE_PADDOCK_API=http://localhost:4700` to develop against a
running server) and a production build talks to the origin that served it.

## Routes

Hash routes, so `dist/` works from any static path: `#/`, `#/race/:id` (`sample` for the sample
race), `#/garage`, `#/entries/:id?run=:testRunId`, `#/standings`, `#/workshop/:sessionId?`.

## Test hooks

`window.__paddock` exists from page load. It drives whichever race stage is mounted (the race view,
the home preview, or a test-run replay in the entry or workshop screens; the most recently mounted
one wins).

| Member         | What it does                                                                                                                                                                                        |
| -------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ready`        | `true` once the first race frame has been drawn                                                                                                                                                     |
| `seek(t_s)`    | Jump to replay time `t_s` (clamped) and draw that frame immediately. The frame depends only on `t_s`, the camera mode, and the viewport, so the same seek always gives the same picture             |
| `play()`       | Start playback (from 0 if at the end)                                                                                                                                                               |
| `pause()`      | Pause and redraw                                                                                                                                                                                    |
| `setSpeed(n)`  | Playback speed, 1 to 16                                                                                                                                                                             |
| `time()`       | Current replay time in seconds                                                                                                                                                                      |
| `frameTimes()` | Render durations in ms for the last 1200 frames, measured around the scene update and `app.render()` plus the per-frame DOM overlay writes                                                          |
| `state()`      | `{ t, duration, playing, speed, lap, laps, camera, order[] }`; `order` is the timing tower top to bottom: `{ position, car, car_id, name, status, lap, gap, interval }`, `gap` exactly as displayed |

Stable `data-testid`s: `nav`, `nav-home`, `nav-garage`, `nav-workshop`, `nav-standings`,
`nav-race`; screen roots `screen-home`, `screen-race`, `screen-garage`, `screen-entry`,
`screen-standings`, `screen-workshop`; `race-stage`, `race-canvas`, `timing-tower`, `tower-row`
(with `data-position`, `data-car-id`, `data-status`), `lap-counter`, `minimap`, `minimap-car`,
`fastest-lap-flash`, `playback-controls`, `playback-toggle`, `playback-restart`,
`playback-scrubber`, `playback-speed-{1,2,4,8,16}`, `playback-time`, `camera-{leader,pack,track,car}`;
garage `garage-card` (with `data-entry-id`), `garage-card-select`, `garage-card-link`,
`select-all`, `race-track`, `race-laps`, `start-race`, `race-error`, `add-entry`, `import-entry`,
`gauntlet-button`, `gauntlet-progress`; entry `build-history`, `history-step`, `history-prev`,
`history-next`, `history-changes`, `lap-trend`, `run-telemetry`, `trace-speed`, `corner-loss`;
standings `standings-table`, `standings-row`, `sort-{score,gap,rating,races,name}`, `gap-scale`,
`baselines`; workshop `session-list`, `session-item`, `session-view`, `budget-meter`,
`workshop-trend`, `call-feed`.

Keyboard on race stages: Space or K play/pause, Left/Right (J/L) 5 s (Shift for 1 s), Home/End,
R restart, 1 to 5 for 1x to 16x, C cycles the camera.

## Rendering notes

- Everything drawn for time `t` is a pure function of `t`: tire marks are the recorded mark segments
  up to the current frame (cached in fixed chunks), smoke and sparks are seeded per frame and aged
  by `t`, trails sample past poses, and the camera averages over a short look-back window.
- On a software WebGL rasterizer (SwiftShader, llvmpipe) the canvas drops MSAA and renders at 1x,
  since multisampling costs more than the scene there.
