# Paddock API

One local process on one port (default `4700`, bound to `127.0.0.1`) serves:

| Path               | What                                                     |
| ------------------ | -------------------------------------------------------- |
| `/api/...`         | REST for the web UI and the CLI                          |
| `/api/tools/:tool` | the agent tools as plain HTTP, for harnesses without MCP |
| `/mcp`             | MCP over Streamable HTTP                                 |
| `/ws`              | WebSocket events, server to client                       |
| `/`                | the built web UI (`packages/web/dist`), when present     |

`paddock mcp` serves the same tools over MCP stdio. If a Paddock server answers `/api/health` on the port (default 4700, `--port`), it proxies every tool call to that server's `/api/tools/:tool`, so the UI sees the session live; with an explicit `--data-dir` (or `PADDOCK_DATA_DIR`) it only proxies to a server on that same directory. Otherwise it opens the data directory in process. It logs which mode it picked to stderr; stdout is the MCP channel.

The MCP server is stateless Streamable HTTP with JSON responses: `POST /mcp` only (GET and DELETE answer 405). `GET /api/tools` lists the tool definitions.

Every type named here is exported from `@paddock/shared` (`packages/shared/src/api.ts`). Schema types (`Design`, `Entry`, `Telemetry`, `TrackGeometry`, `RaceResult`, `Replay`, `Ruleset`, `ValidationResult`) are the files in `schemas/`.

## Agent tools

The same tools, with the same arguments and results, over MCP (stdio and Streamable HTTP) and `POST /api/tools/:tool`.

Over MCP, a successful call returns the result object as JSON text in `content[0].text` and as `structuredContent`. A failed call returns `isError: true` with `{ "error": ToolError }` as JSON text and `structuredContent`.

Over HTTP, `POST /api/tools/:tool` with the arguments as the JSON body returns `200` and the result object, or a non-2xx status and `{ "error": ToolError }`.

```ts
interface ToolError {
  code: ToolErrorCode;
  message: string;
  details?: unknown;
}
```

| code                | HTTP | meaning                                                                                               |
| ------------------- | ---- | ----------------------------------------------------------------------------------------------------- |
| `invalid_arguments` | 400  | an argument is missing or has the wrong type or range; the message names it                           |
| `invalid_design`    | 422  | the design failed validation; `details` is the simulator's `ValidationResult` with the cost breakdown |
| `unknown_session`   | 404  | no such `session_id`                                                                                  |
| `unknown_tool`      | 404  | no such tool                                                                                          |
| `unknown_track`     | 404  | no such track, or not visible to this session; the message lists the visible ones                     |
| `not_found`         | 404  | no such entry, race, test run, or job visible to this session                                         |
| `budget_exhausted`  | 403  | the benchmark test budget is used up                                                                  |
| `session_closed`    | 409  | the session has submitted its entry                                                                   |
| `forbidden`         | 403  | not allowed in this mode, or not before submission                                                    |
| `conflict`          | 409  | conflicts with stored state                                                                           |
| `sim_error`         | 422  | the simulator rejected the request                                                                    |
| `internal`          | 500  | a bug                                                                                                 |

### Tools

Every tool except `begin_session` takes `session_id`.

| Tool              | Arguments                                                                                  | Result                                                                                                                                                                                     |
| ----------------- | ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `begin_session`   | `model`, `harness`, `harness_version?`, `mode: "benchmark" \| "free_play"`                 | `{ session_id, mode, test_budget (20 or null), ruleset, protocol, sim_version, message }`                                                                                                  |
| `get_rules`       |                                                                                            | `{ ruleset: Ruleset, design_schema, cost_table: { budget_cap, min_mass_kg, costs }, benchmark: { protocol, mode, test_budget, test_runs_used, test_runs_remaining, test_laps, rules[] } }` |
| `list_tracks`     |                                                                                            | `{ tracks: TrackSummary[] }`                                                                                                                                                               |
| `get_track`       | `track_id`, `include_geometry?` (default false)                                            | `{ track: TrackSummary, sector_starts_m, corners, geometry?: TrackGeometry }`                                                                                                              |
| `validate_design` | `design`                                                                                   | `ValidationResult`. Always free                                                                                                                                                            |
| `run_test`        | `design`, `track_id`, `laps?` (1 to 10, default 3)                                         | `{ test_run_id, telemetry: Telemetry without trace, budget: { limit, used, remaining } }`                                                                                                  |
| `get_telemetry`   | `test_run_id`                                                                              | `{ test_run_id, track_id, laps, design, telemetry: Telemetry }` (with trace). Own runs only                                                                                                |
| `submit_entry`    | `design`, `name` (1 to 60 chars), `notes`                                                  | `{ entry: Entry, message }`                                                                                                                                                                |
| `list_entries`    |                                                                                            | `{ entries: EntrySummary[] }` (active entries)                                                                                                                                             |
| `get_entry`       | `entry_id`                                                                                 | `{ entry: Entry, stats, archived }`                                                                                                                                                        |
| `start_race`      | `entry_ids` (2 to 12), `track_id`, `laps?` (default 3), `seed?`, `contact?` (default true) | `{ race: RaceSummary, result: RaceResult }`                                                                                                                                                |
| `get_results`     | `race_id?`                                                                                 | `{ race, result }`, or `{ races: RaceSummary[] }` (newest 50) without `race_id`                                                                                                            |
| `get_standings`   |                                                                                            | `Standings`                                                                                                                                                                                |

`TrackSummary`: `{ id, name, kind, held_out, description?, length_m, width_m, corner_count, default_laps? }`.

### Rules the server enforces

- **Budget.** Benchmark sessions have 20 test runs; free play is unlimited. A `run_test` that is rejected before simulating (bad arguments, invalid design, unknown or hidden track, bad laps, closed session) costs nothing. A run that simulates costs one unit, DNF included. The reservation is a single conditional SQLite update, so the 21st run is refused however calls interleave. `validate_design` is always free.
- **Seeds.** The server picks test-run seeds: the first four bytes, as a big-endian u32, of `sha256("paddock-test-seed-1:" + session_id + ":" + seq)`, where `seq` is the call's sequence number in the session. The same session making the same calls gets the same seeds.
- **Telemetry reference.** `time_lost_s` per corner and `reference` are filled by comparing with the reference baseline's run on the same track with the same number of laps (protocol time-trial seed), cached per simulator version. Without a reference baseline in the garage they are left out.
- **Visibility.** In benchmark mode, held-out tracks are invisible until the session has submitted: in `list_tracks`, in `get_track` by id, in `run_test`, and in races. A hidden id gets the same `unknown_track` answer as one that does not exist. `list_entries`, `get_entry`, and `get_standings` are `forbidden` until submission, and `start_race` / `get_results` are always `forbidden`. Free play has no limits: every track is visible and races are allowed. These rules apply identically over MCP and `/api/tools`.
- **One entry per session.** `submit_entry` validates the design, writes `entries/<id>.json`, and closes the session: later `run_test` and `submit_entry` calls get `session_closed`. Reads stay open.
- **Frozen entries.** Nothing changes an entry's design, notes, or agent after it is written. A changed design is a new entry. Import refuses an existing id with different content.
- **Logging.** Every call, refused ones included, is logged with sequence number, time, tool, arguments, and outcome. The log becomes the entry's `build_history` (`entry.schema.json`): designs that are structurally a Design go in `design`, anything else in `rejected_design` as received, test runs carry `seed`, `test_run_id`, and `result.lap_times_s`. Calls naming an unknown session are logged without a session.

## REST

All JSON. Errors are `{ "error": ToolError }` with the status from the table above.

```
GET    /api/health                  HealthResponse { ok, app, version, sim_version, sim_backend, ruleset, protocol, data_dir }
GET    /api/rules                   RulesResponse { ruleset, design_schema, cost_table, benchmark: PADDOCK_STANDARD_V1 }
GET    /api/tracks                  TrackSummary[]   public tracks; add ?held_out=1 to include the held-out tracks
GET    /api/tracks/:id              TrackGeometry    public or held-out

GET    /api/entries                 EntrySummary[]   active entries; ?archived=1 includes archived ones
GET    /api/entries/:id             EntryDetail { entry, stats, archived }
GET    /api/entries/:id/export      the Entry file (Content-Disposition: attachment)
POST   /api/entries/import          body: Entry -> ImportEntryResult { entry, created }   409 conflict if the id exists with different content
POST   /api/entries/:id/archive     body: { archived: boolean } -> { entry_id, archived }
DELETE /api/entries/:id             -> { entry_id, removed: true }

POST   /api/races                   body: { entry_ids, track_id, laps?, seed?, contact? } -> RaceDetail { race, result }
GET    /api/races                   RaceSummary[]  newest first; ?limit=N (default 100)
GET    /api/races/:id               RaceDetail { race, result }
GET    /api/races/:id/replay        Replay
POST   /api/races/:id/verify        VerifyResult { race_id, match, stored_hash, recomputed_hash, sim_version, stored_sim_version }
GET    /api/sample-race             { race_id }  404 until a sample race exists

POST   /api/gauntlet                body: { entry_id } -> 202 { job_id }
GET    /api/gauntlet/:job_id        GauntletJob { job_id, entry_id, status, done, total, race_ids, error?, summary? }

GET    /api/standings               Standings { protocol, rows: StandingRow[], baselines }

GET    /api/sessions                SessionSummary[]  active first, then newest first
GET    /api/sessions/:id            SessionDetail { session, log, test_runs }
GET    /api/test-runs/:id           TestRunDetail { run, telemetry }
GET    /api/test-runs/:id/replay    Replay
```

The REST endpoints are the local user's view and are not session-scoped. Agent harnesses should be given the MCP endpoint or `/api/tools`, where the benchmark visibility rules apply.

Requests are only served when the `Host` header names `localhost`, `127.0.0.1`, or `[::1]` (DNS rebinding guard), and, when an `Origin` header is present, when it is a localhost origin too (blocks cross-site requests from other web pages, for the API, `/mcp`, and `/ws`).

### Shapes

- `EntrySummary`: `{ id, name, kind, baseline?, agent, mode, design, submitted_at, archived, stats }`.
- `EntryStats`: `{ best_laps: { track_id, status, best_lap_s }[] (public tracks), time_trial_score_s, race_rating, rated_races, test_runs_used }`.
- `RaceSummary`: `{ id, created_at, source: "manual" | "agent" | "gauntlet" | "sample", gauntlet_job_id?, track_id, track_name, laps, seed, contact, sim_version, ruleset, cars: { car_id, entry_id, name, model?, harness?, in_garage }[] (grid order), winner, result_hash, replay_available }`. In races, a car's `car_id` is its entry id.
- `StandingRow`: `{ rank, entry: EntrySummary, time_trial_score_s, tracks: TrackTime[], race_rating, rated_races, gap_closed_pct }`, sorted by time-trial score (missing scores last), ties by entry id.
- `TrackTime`: `{ track_id, held_out, status, total_time_s, scored_time_s, best_lap_s }`.
- `Standings.baselines`: `{ reference?, random?, optimizer_20?, optimizer_unlimited? }`, each `{ entry_id, name, time_trial_score_s }`.
- `SessionSummary`: `{ id, mode, agent, status: "active" | "submitted", created_at, last_call_at, calls, test_budget, test_runs_used, entry_id }`.
- `TestRunSummary`: `{ id, session_id, seq, created_at, track_id, laps, seed, design, status, total_time_s, best_lap_s, lap_times_s, replay_available }`.

## WebSocket `/ws`

Server to client only. Each message is one JSON object with a `type`:

```
hello             { sim_version, protocol }                       sent on connect
session_started   { session: SessionSummary }
session_call      { session_id, seq, tool, ok }                   every logged call
test_run          { session_id, run: TestRunSummary, design, summary: Telemetry without trace }
                  then fetch /api/test-runs/:id/replay to play it
entry_submitted   { entry: EntrySummary }
entry_imported    { entry: EntrySummary }
entry_removed     { entry_id }
entry_archived    { entry_id, archived }
race_finished     { race: RaceSummary }
gauntlet_progress { job_id, entry_id, done, total }
gauntlet_finished { job: GauntletJob }
standings_changed {}
```

Test laps are computed first, then announced. The simulator is a pure function, so "live" means the replay is available the moment the event arrives.

## Scoring

### Protocol

`PADDOCK_STANDARD_V1` in `@paddock/shared` holds every constant: ruleset `formula-a-v1`, test budget 20, 5 sessions per pair, five held-out generator seeds, time-trial laps and seed, gauntlet schedule version, seeds per track, field size, and the rating parameters. Public tracks are every file in `tracks/`, sorted by id.

### Time-trial score (primary)

For each protocol track (public tracks by id, then the held-out tracks in seed order): one car, no contact, protocol laps and seed. The track scores `total_time_s` if the car finished, otherwise `laps * 300` seconds, never the short DNF time. The score is the sum. Results are cached per entry, track content, and simulator version.

### Gap closed

`(random - entry) / (random - optimizer_unlimited) * 100`, using the time-trial scores of the `random` and `optimizer_unlimited` baseline entries. Linear, not clamped; null if either baseline is missing.

### Race rating

A Bradley-Terry fit on the Elo scale, which is what Elo approximates incrementally, but computed in one shot from all results so the order races were run in does not matter:

1. Take every stored race run on the current simulator version and ruleset whose entries are all still active (not removed, not archived). Races with identical `result_hash` count once.
2. Split each race into pairwise games: every car beats every car classified behind it. Each game weighs `1 / (cars - 1)`, so every car plays a total weight of 1 per race.
3. Add a prior for each entry: one win and one loss against a fixed anchor rated 1500.
4. Solve for strengths with the minorization-maximization iteration (Hunter 2004) for a fixed 500 iterations, entries in id order, so the arithmetic is identical every time.
5. Rating = `1500 + 400 * log10(strength / anchor)`, rounded to 0.1.

So removing an entry drops its races and recomputes everyone's rating without them; re-adding it (same id and content) brings back the same races and the same ratings, to the last digit.

### Gauntlet

`POST /api/gauntlet { entry_id }` races the entry against the active garage on every public track with several seeds, as a background job. The schedule is a pure function of the set of active entry ids, the public track ids, and the schedule version:

- For each public track `t` and index `i` in `0 .. seeds_per_track - 1`, `h = sha256("paddock-gauntlet-v1|" + entry + "|" + sorted active ids joined by "," + "|" + t + "|" + i)`.
- Field: the entry plus the `field_size - 1` other active entries with the smallest `sha256(h + "|opp|" + id)`, or the whole garage if it is smaller.
- Grid: the field sorted by `sha256(h + "|grid|" + id)`.
- Seed: the first four bytes of `sha256(h + "|seed")`, big-endian.
- Laps and contact come from the protocol.

Re-running a gauntlet with the same garage produces the same races and the same result hashes, which the rating counts once.

## Storage

Data directory: `./data` under the working directory, or `--data-dir`, or `PADDOCK_DATA_DIR`.

```
data/
  paddock.db                       SQLite (node:sqlite): sessions, calls, test runs, races, ratings, entry index, archived flag
  entries/<id>.json                one Entry per file, exactly entry.schema.json; also the export/import format
  replays/races/<race_id>.json.gz  gzip Replay
  replays/test-runs/<id>.json.gz   gzip Replay
  telemetry/<test_run_id>.json.gz  gzip full Telemetry
```

Every race row keeps the full normalized `RaceRequest` (designs, track source, ruleset, laps, seed, contact, grid order) next to its result, so it can be re-run after its entries are removed. `paddock verify` and `POST /api/races/:id/verify` re-simulate from it and compare `result_hash`.
