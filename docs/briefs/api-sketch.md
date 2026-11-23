# HTTP and WebSocket API sketch (shared by the server and web briefs)

One process, one port (default 4700). The server-engineer owns the final shapes and publishes them as types in `@paddock/shared` (`api` module) plus `docs/API.md`. This sketch exists so the server and web tracks, which build in parallel, aim at the same thing. The server may refine names and fields; the endpoint set and the data each returns should stay.

```
GET    /api/health                  { ok, sim_version, sim_backend, ruleset, protocol }
GET    /api/rules                   { ruleset, design_schema, cost_table, benchmark }
GET    /api/tracks                  TrackSummary[]   (public tracks; held-out only when visible)
GET    /api/tracks/:id              TrackGeometry

GET    /api/entries                 EntrySummary[]   (?archived=1 to include archived)
GET    /api/entries/:id             { entry: Entry, stats, archived }
GET    /api/entries/:id/export      the Entry JSON file
POST   /api/entries/import          Entry -> { entry }
POST   /api/entries/:id/archive     { archived: boolean }
DELETE /api/entries/:id

POST   /api/races                   { entry_ids, track_id, laps, seed?, contact? } -> { race_id, result }
GET    /api/races                   RaceSummary[]
GET    /api/races/:id               { race, result: RaceResult }
GET    /api/races/:id/replay        Replay
POST   /api/races/:id/verify        { match, stored_hash, recomputed_hash }
GET    /api/sample-race             { race_id }       (the first-run sample race)

POST   /api/gauntlet                { entry_id } -> { job_id }
GET    /api/gauntlet/:job_id        { status, done, total, summary? }

GET    /api/standings               { rows: StandingRow[], baselines, protocol }
        StandingRow: entry summary, time_trial_score_s (+ per-track times), race_rating, races, gap_closed_pct

GET    /api/sessions                SessionSummary[]  (active first)
GET    /api/sessions/:id            { session, log }  (the build history so far)
GET    /api/test-runs/:id           { run, telemetry: Telemetry }
GET    /api/test-runs/:id/replay    Replay

POST   /api/tools/:tool             same inputs and outputs as the MCP tools (the plain HTTP API for harnesses without MCP)
ALL    /mcp                         MCP over Streamable HTTP

WS     /ws                          server -> client events, JSON, each { type, ... }:
        session_started   { session }
        session_call      { session_id, seq, tool, ok }
        test_run          { session_id, run, design, summary }        (then fetch /api/test-runs/:id/replay to play it)
        entry_submitted   { entry: EntrySummary }
        entry_removed     { entry_id } / entry_archived { entry_id, archived }
        race_finished     { race: RaceSummary }
        gauntlet_progress { job_id, done, total }
        standings_changed {}
```

`EntrySummary`: id, name, kind, baseline?, agent { model, harness, harness_version?, verified }, mode, design (needed to draw the car), submitted_at, archived, headline stats (best public-track laps, time-trial score, race rating, test runs used).
