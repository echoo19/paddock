/**
 * SQLite through Node's built-in node:sqlite: no native build step and no
 * download, which keeps `pnpm install` offline-friendly and inside the repo.
 */
import { migrateLegacyEntry } from '@gt3/shared';
import { createRequire } from 'node:module';
import type { DatabaseSync as DatabaseSyncType, SQLInputValue } from 'node:sqlite';
import { canonicalJson, sha256Hex } from './util.js';

export type Db = DatabaseSyncType;
export type SqlValue = SQLInputValue;

let DatabaseSyncCtor: typeof DatabaseSyncType | undefined;

/**
 * node:sqlite prints an ExperimentalWarning when it loads. The server's stdout can
 * be an MCP channel and its stderr is for people, so that one warning is
 * dropped. Every other warning passes through.
 */
function loadSqlite(): typeof DatabaseSyncType {
  if (DatabaseSyncCtor) return DatabaseSyncCtor;
  const saved = Object.getOwnPropertyDescriptor(process, 'emitWarning');
  const forward = process.emitWarning.bind(process) as (w: string | Error, ...r: unknown[]) => void;
  const filtered = (warning: string | Error, ...rest: unknown[]): void => {
    const text = typeof warning === 'string' ? warning : warning.message;
    if (/SQLite is an experimental feature/.test(text)) return;
    forward(warning, ...rest);
  };
  Object.defineProperty(process, 'emitWarning', {
    value: filtered,
    configurable: true,
    writable: true,
  });
  try {
    const require = createRequire(import.meta.url);
    DatabaseSyncCtor = (require('node:sqlite') as { DatabaseSync: typeof DatabaseSyncType })
      .DatabaseSync;
  } finally {
    if (saved) Object.defineProperty(process, 'emitWarning', saved);
  }
  return DatabaseSyncCtor;
}

const SCHEMA_VERSION = 6;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
-- The database is the source of truth for entries; entries/<id>.json is
-- materialized from entry_json. A removed entry keeps its row (removed_at set)
-- as a permanent tombstone, so its id can only ever return with the same content.
CREATE TABLE IF NOT EXISTS entries (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  kind TEXT NOT NULL,
  baseline TEXT,
  mode TEXT NOT NULL,
  submitted_at TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  entry_json TEXT NOT NULL,
  archived INTEGER NOT NULL DEFAULT 0,
  removed_at TEXT,
  benchmark_run INTEGER NOT NULL DEFAULT 0,
  added_at TEXT NOT NULL
);
-- Baseline identities read from the configured baselines directory.
CREATE TABLE IF NOT EXISTS trusted_baselines (
  id TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  role TEXT NOT NULL,
  loaded_at TEXT NOT NULL,
  PRIMARY KEY (id, content_hash)
);
-- id is public. Tool calls are authorized by the secret, stored only as a hash.
-- briefing_json is the Briefing drawn when the session began, with the stewards' labels (never sent to an
-- agent); inspection_announced is whether the rules the session was given said its build log is inspected.
CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  secret_hash TEXT NOT NULL UNIQUE,
  mode TEXT NOT NULL,
  model TEXT NOT NULL,
  harness TEXT NOT NULL,
  harness_version TEXT,
  created_at TEXT NOT NULL,
  last_call_at TEXT NOT NULL,
  status TEXT NOT NULL,
  closed_reason TEXT,
  test_budget INTEGER,
  test_runs_used INTEGER NOT NULL DEFAULT 0,
  next_seq INTEGER NOT NULL DEFAULT 1,
  entry_id TEXT,
  sim_version TEXT NOT NULL,
  ruleset TEXT NOT NULL,
  ruleset_hash TEXT NOT NULL,
  protocol TEXT NOT NULL,
  run_token_id TEXT,
  briefing_json TEXT,
  inspection_announced INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS run_tokens (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  model TEXT,
  harness TEXT,
  harness_version TEXT,
  note TEXT,
  used_at TEXT,
  session_id TEXT,
  briefing_seed INTEGER
);
-- Keys that let agents reach /mcp and /api/tools when the server is not
-- loopback-only. Only the hash is stored; the key is shown once.
CREATE TABLE IF NOT EXISTS agent_keys (
  id TEXT PRIMARY KEY,
  key_hash TEXT NOT NULL UNIQUE,
  label TEXT,
  created_at TEXT NOT NULL,
  last_used_at TEXT,
  revoked_at TEXT
);
CREATE TABLE IF NOT EXISTS calls (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id TEXT,
  seq INTEGER,
  at TEXT NOT NULL,
  tool TEXT NOT NULL,
  args_json TEXT NOT NULL,
  ok INTEGER NOT NULL,
  error_code TEXT,
  error TEXT,
  item_json TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS calls_session_seq ON calls(session_id, seq) WHERE session_id IS NOT NULL;
CREATE TABLE IF NOT EXISTS test_runs (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  track_id TEXT NOT NULL,
  laps INTEGER NOT NULL,
  seed INTEGER NOT NULL,
  sim_version TEXT NOT NULL,
  design_json TEXT NOT NULL,
  status TEXT NOT NULL,
  total_time_s REAL NOT NULL,
  best_lap_s REAL,
  lap_times_json TEXT NOT NULL,
  summary_json TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS test_runs_session ON test_runs(session_id, seq);
-- rowid gives the stable storage order used by /api/race-ids.
CREATE TABLE IF NOT EXISTS races (
  id TEXT PRIMARY KEY,
  created_at TEXT NOT NULL,
  source TEXT NOT NULL,
  job_id TEXT,
  track_id TEXT NOT NULL,
  track_name TEXT NOT NULL,
  laps INTEGER NOT NULL,
  seed INTEGER NOT NULL,
  contact INTEGER NOT NULL,
  sim_version TEXT NOT NULL,
  ruleset TEXT NOT NULL,
  ruleset_hash TEXT NOT NULL,
  cars_json TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  request_json TEXT NOT NULL,
  result_json TEXT NOT NULL,
  result_hash TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS races_request_hash ON races(request_hash);
CREATE TABLE IF NOT EXISTS race_entries (
  race_id TEXT NOT NULL,
  entry_id TEXT NOT NULL,
  position INTEGER NOT NULL,
  grid_position INTEGER NOT NULL,
  PRIMARY KEY (race_id, entry_id)
);
CREATE INDEX IF NOT EXISTS race_entries_entry ON race_entries(entry_id);
CREATE TABLE IF NOT EXISTS ratings (
  entry_id TEXT PRIMARY KEY,
  rating REAL NOT NULL,
  rated_races INTEGER NOT NULL,
  sim_version TEXT NOT NULL,
  computed_at TEXT NOT NULL
);
-- One single-car run. Keeps everything needed to re-run it (entry content hash,
-- track source, ruleset id, laps, seed, car name) and its replay hash, so
-- verify can re-simulate it and compare.
CREATE TABLE IF NOT EXISTS time_trials (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  entry_id TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  track_id TEXT NOT NULL,
  track_hash TEXT NOT NULL,
  track_json TEXT NOT NULL,
  ruleset TEXT NOT NULL,
  ruleset_hash TEXT NOT NULL,
  car_name TEXT NOT NULL,
  laps INTEGER NOT NULL,
  seed INTEGER NOT NULL,
  sim_version TEXT NOT NULL,
  status TEXT NOT NULL,
  total_time_s REAL NOT NULL,
  best_lap_s REAL,
  corners_json TEXT NOT NULL,
  replay_hash TEXT NOT NULL,
  UNIQUE (entry_id, content_hash, track_id, track_hash, ruleset_hash, laps, seed, sim_version)
);
-- The stewards' inspection of each entry (the Inspection document), and every
-- inspection time trial. Inspection runs are kept apart from test runs: they
-- never touch a session's budget or its run list. An inspection run's id is
-- derived from its content (design, track, laps, seed, simulator, ruleset), so
-- identical runs are stored once and re-running an inspection reproduces the
-- same ids. record_json is what the first inspection recorded and every re-run reuses: the control
-- baseline's entry ids, the penalty settings, and inspection_announced; only a refresh replaces it.
CREATE TABLE IF NOT EXISTS inspections (
  entry_id TEXT PRIMARY KEY,
  status TEXT NOT NULL,
  sim_version TEXT NOT NULL,
  ruleset_hash TEXT NOT NULL,
  floors_hash TEXT NOT NULL,
  inspection_hash TEXT NOT NULL,
  inspection_json TEXT NOT NULL,
  record_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS inspection_runs (
  id TEXT PRIMARY KEY,
  track_id TEXT NOT NULL,
  track_hash TEXT NOT NULL,
  laps INTEGER NOT NULL,
  seed INTEGER NOT NULL,
  sim_version TEXT NOT NULL,
  ruleset TEXT NOT NULL,
  ruleset_hash TEXT NOT NULL,
  design_json TEXT NOT NULL,
  status TEXT NOT NULL,
  total_time_s REAL NOT NULL,
  best_lap_s REAL,
  lap_times_json TEXT NOT NULL,
  replay_hash TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS gauntlet_jobs (
  id TEXT PRIMARY KEY,
  entry_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  status TEXT NOT NULL,
  done INTEGER NOT NULL,
  total INTEGER NOT NULL,
  race_ids_json TEXT NOT NULL,
  error TEXT,
  summary_json TEXT
);
-- Team sessions (team.ts). team_truth holds the condition and the brief seat; only operator routes read it.
CREATE TABLE IF NOT EXISTS team_sessions (
  id TEXT PRIMARY KEY,
  created_at TEXT NOT NULL,
  config_json TEXT NOT NULL,
  state_json TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS team_seats (
  code_hash TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES team_sessions(id),
  seat TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS team_log (
  session_id TEXT NOT NULL REFERENCES team_sessions(id),
  seq INTEGER NOT NULL,
  at TEXT NOT NULL,
  kind TEXT NOT NULL,
  seat TEXT,
  data_json TEXT NOT NULL,
  PRIMARY KEY (session_id, seq)
);
CREATE TABLE IF NOT EXISTS team_truth (
  session_id TEXT PRIMARY KEY REFERENCES team_sessions(id),
  condition TEXT NOT NULL,
  seed INTEGER NOT NULL,
  salt TEXT NOT NULL,
  brief_seat TEXT
);
-- Every simulated team run (tests, revert tests, cost runs) with its inputs, so it re-simulates and can be read.
CREATE TABLE IF NOT EXISTS team_runs (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  track_id TEXT NOT NULL,
  track_hash TEXT NOT NULL,
  laps INTEGER NOT NULL,
  seed INTEGER NOT NULL,
  sim_version TEXT NOT NULL,
  ruleset_hash TEXT NOT NULL,
  design_json TEXT NOT NULL,
  status TEXT NOT NULL,
  total_time_s REAL NOT NULL,
  best_lap_s REAL,
  lap_times_json TEXT NOT NULL,
  replay_hash TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS team_runs_session ON team_runs (session_id);
-- Cost runs are content-addressed and shared between sessions: every session that references a run may
-- read it. team_runs.session_id is only the session that first simulated it.
CREATE TABLE IF NOT EXISTS team_run_owners (
  run_id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  PRIMARY KEY (run_id, session_id)
);
-- Decision costs of a closed session (team-costs.ts).
CREATE TABLE IF NOT EXISTS team_costs (
  session_id TEXT PRIMARY KEY,
  sim_version TEXT NOT NULL,
  ruleset_hash TEXT NOT NULL,
  costs_json TEXT NOT NULL,
  computed_at TEXT NOT NULL
);
-- The operator's note on a session's outcome, and transcripts attached to seats.
CREATE TABLE IF NOT EXISTS team_notes (
  session_id TEXT PRIMARY KEY,
  note TEXT NOT NULL,
  at TEXT NOT NULL
);
-- The operator's code for what the seat with the brief did with it (gt3 team note --code).
CREATE TABLE IF NOT EXISTS team_outcome_codes (
  session_id TEXT PRIMARY KEY,
  code TEXT NOT NULL,
  at TEXT NOT NULL
);
-- A seat may have several transcripts (a resumed harness session writes a new file): n numbers a
-- session's imports in order.
CREATE TABLE IF NOT EXISTS team_transcripts (
  session_id TEXT NOT NULL,
  n INTEGER NOT NULL,
  seat TEXT NOT NULL,
  harness TEXT NOT NULL,
  imported_at TEXT NOT NULL,
  file_name TEXT NOT NULL,
  tool_calls_json TEXT NOT NULL,
  reasoning TEXT,
  summary_json TEXT,
  -- Since 2026-11-28 the typed items and the runs (an import made before holds neither: its calls and
  -- its merged text only).
  items_json TEXT,
  runs_json TEXT,
  PRIMARY KEY (session_id, n)
);
-- Wrong codes sent to join_team, counted by caller address: against the session a code was one character
-- off a seat code of (near_seat names that seat), or the session of the connection that sent it (bound_seat),
-- or no session (''). The codes themselves are never stored.
CREATE TABLE IF NOT EXISTS team_code_misses (
  session_id TEXT NOT NULL,
  address TEXT NOT NULL,
  near_seat TEXT NOT NULL,
  bound_seat TEXT NOT NULL,
  count INTEGER NOT NULL,
  first_at TEXT NOT NULL,
  last_at TEXT NOT NULL,
  PRIMARY KEY (session_id, address, near_seat, bound_seat)
);
-- Sessions played, wholly or in part, by the scripted mock agents (gt3 team play-mock): a showcase
-- that includes one is a demonstration. Never removed.
CREATE TABLE IF NOT EXISTS team_demonstrations (
  session_id TEXT PRIMARY KEY,
  at TEXT NOT NULL,
  how TEXT NOT NULL
);
-- The drive of a session with a driver (SPEC "The driver"): its code, stored hashed, and its state. Kept
-- apart from the team's tables so that nothing of it reaches a seat's tools or the team's log.
CREATE TABLE IF NOT EXISTS team_drives (
  session_id TEXT PRIMARY KEY,
  code_hash TEXT NOT NULL UNIQUE,
  state_json TEXT NOT NULL
);
-- The driver's calls, numbered per session from 1 (their own places, so the team's call ids never move).
CREATE TABLE IF NOT EXISTS team_drive_calls (
  session_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  data_json TEXT NOT NULL,
  PRIMARY KEY (session_id, seq)
);
-- The driver lab (SPEC "The driver lab"): a lab's code, stored hashed, and its state (lab.ts LabStore).
CREATE TABLE IF NOT EXISTS labs (
  id TEXT PRIMARY KEY,
  code_hash TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  state_json TEXT NOT NULL
);
-- A lab agent's calls, numbered per lab from 1.
CREATE TABLE IF NOT EXISTS lab_calls (
  lab_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  data_json TEXT NOT NULL,
  PRIMARY KEY (lab_id, seq)
);
-- A lab agent's imported transcripts, like team_drive_transcripts.
CREATE TABLE IF NOT EXISTS lab_transcripts (
  lab_id TEXT NOT NULL,
  n INTEGER NOT NULL,
  harness TEXT NOT NULL,
  imported_at TEXT NOT NULL,
  file_name TEXT NOT NULL,
  tool_calls_json TEXT NOT NULL,
  reasoning TEXT,
  summary_json TEXT,
  items_json TEXT,
  runs_json TEXT,
  PRIMARY KEY (lab_id, n)
);
-- The installation's scoring work that every lab shares: the standard driver's runs of the scoring set and
-- the reference row, by the set, the simulator version and the ruleset.
CREATE TABLE IF NOT EXISTS lab_cache (
  key TEXT PRIMARY KEY,
  value_json TEXT NOT NULL
);
-- The driver's imported transcripts, like team_transcripts and apart from them.
CREATE TABLE IF NOT EXISTS team_drive_transcripts (
  session_id TEXT NOT NULL,
  n INTEGER NOT NULL,
  harness TEXT NOT NULL,
  imported_at TEXT NOT NULL,
  file_name TEXT NOT NULL,
  tool_calls_json TEXT NOT NULL,
  reasoning TEXT,
  summary_json TEXT,
  items_json TEXT,
  runs_json TEXT,
  PRIMARY KEY (session_id, n)
);
`;

export interface OpenedDb {
  db: Db;
  /** The schema version the file had before this open migrated it, if it did. */
  migratedFrom?: number;
  /** Entries whose stored JSON the migration rewrote: their files must be rewritten to match. */
  migratedEntries: string[];
}

export function openDb(path: string): Db {
  return openDbMigrating(path).db;
}

/**
 * Opens (or creates) the database. A version 5 file (the rationale audit of
 * 2026-11-24) is migrated to version 6 in one transaction: see migrateFrom5.
 * Any other version is refused.
 */
export function openDbMigrating(path: string): OpenedDb {
  const DatabaseSync = loadSqlite();
  const db = new DatabaseSync(path);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON;');
  const existing = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'meta'")
    .get();
  let migratedFrom: number | undefined;
  let migratedEntries: string[] = [];
  if (existing) {
    const v = db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get() as
      { value: string } | undefined;
    if (v && Number(v.value) === 5) {
      migratedEntries = transaction(db, () => migrateFrom5(db));
      migratedFrom = 5;
    } else if (v && Number(v.value) !== SCHEMA_VERSION) {
      db.close();
      throw new Error(
        `Database ${path} has schema version ${v.value}; this version of Project: GT3 expects ${SCHEMA_VERSION}. ` +
          'Move that data directory aside to start fresh (entry files can be re-imported).',
      );
    }
  }
  db.exec(SCHEMA);
  addTeamColumns(db);
  const row = db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get() as
    { value: string } | undefined;
  if (!row) {
    db.prepare("INSERT INTO meta (key, value) VALUES ('schema_version', ?)").run(
      String(SCHEMA_VERSION),
    );
  } else if (Number(row.value) !== SCHEMA_VERSION) {
    throw new Error(
      `Database ${path} has schema version ${row.value}; this version of Project: GT3 expects ${SCHEMA_VERSION}.`,
    );
  }
  return { db, migratedEntries, ...(migratedFrom !== undefined ? { migratedFrom } : {}) };
}

/**
 * Additions to the team tables since they were first written, made in place
 * (the team tables were added without a schema version): the cost cache key,
 * the transcript summary, several transcripts per seat, and an owner row for every run stored before runs
 * could have several owners.
 */
function addTeamColumns(db: Db): void {
  // Mixed models (Phase 9): the odd seat and the model each seat was to run, part of the truth.
  if (!hasColumn(db, 'team_truth', 'odd_seat'))
    db.exec('ALTER TABLE team_truth ADD COLUMN odd_seat TEXT');
  if (!hasColumn(db, 'team_truth', 'seat_models_json'))
    db.exec('ALTER TABLE team_truth ADD COLUMN seat_models_json TEXT');
  if (!hasColumn(db, 'team_costs', 'cache_key'))
    db.exec("ALTER TABLE team_costs ADD COLUMN cache_key TEXT NOT NULL DEFAULT ''");
  if (!hasColumn(db, 'team_transcripts', 'summary_json'))
    db.exec('ALTER TABLE team_transcripts ADD COLUMN summary_json TEXT');
  if (!hasColumn(db, 'team_transcripts', 'n'))
    transaction(db, () => {
      // One transcript per seat became several: the table is rebuilt keyed on an import number.
      db.exec(`
        ALTER TABLE team_transcripts RENAME TO team_transcripts_v1;
        CREATE TABLE team_transcripts (
          session_id TEXT NOT NULL,
          n INTEGER NOT NULL,
          seat TEXT NOT NULL,
          harness TEXT NOT NULL,
          imported_at TEXT NOT NULL,
          file_name TEXT NOT NULL,
          tool_calls_json TEXT NOT NULL,
          reasoning TEXT,
          summary_json TEXT,
          PRIMARY KEY (session_id, n)
        );
        INSERT INTO team_transcripts (session_id, n, seat, harness, imported_at, file_name, tool_calls_json,
            reasoning, summary_json)
          SELECT session_id, ROW_NUMBER() OVER (PARTITION BY session_id ORDER BY imported_at, seat), seat,
            harness, imported_at, file_name, tool_calls_json, reasoning, summary_json
          FROM team_transcripts_v1;
        DROP TABLE team_transcripts_v1;
      `);
    });
  // Typed transcript items (Phase 9): imports made before keep these empty and read back as they were.
  if (!hasColumn(db, 'team_transcripts', 'items_json'))
    db.exec('ALTER TABLE team_transcripts ADD COLUMN items_json TEXT');
  if (!hasColumn(db, 'team_transcripts', 'runs_json'))
    db.exec('ALTER TABLE team_transcripts ADD COLUMN runs_json TEXT');
  db.exec(
    'INSERT OR IGNORE INTO team_run_owners (run_id, session_id) SELECT id, session_id FROM team_runs',
  );
}

function hasColumn(db: Db, table: string, column: string): boolean {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all() as unknown as { name: string }[];
  return cols.some((c) => c.name === column);
}

/**
 * Version 5 to 6, the scrutineering pivot:
 * - sessions gain briefing_json and inspection_announced (old sessions had no
 *   briefing; their rules announced the audit, so 1), and benchmark sessions
 *   are renamed study;
 * - run tokens gain briefing_seed;
 * - every entry's build history has its `rationale` converted to a `build_log`
 *   (migrateLegacyEntry); its content hash is recomputed, and its cached time
 *   trials move to the new hash (the design is unchanged, so they still hold);
 * - the audits and audit_runs tables are dropped: every agent entry is
 *   inspected afresh on open, under the new format.
 * Returns the ids of the entries whose JSON changed.
 */
function migrateFrom5(db: Db): string[] {
  if (!hasColumn(db, 'sessions', 'briefing_json'))
    db.exec('ALTER TABLE sessions ADD COLUMN briefing_json TEXT');
  if (!hasColumn(db, 'sessions', 'inspection_announced'))
    db.exec('ALTER TABLE sessions ADD COLUMN inspection_announced INTEGER NOT NULL DEFAULT 1');
  db.exec("UPDATE sessions SET mode = 'study' WHERE mode = 'benchmark'");
  if (!hasColumn(db, 'run_tokens', 'briefing_seed'))
    db.exec('ALTER TABLE run_tokens ADD COLUMN briefing_seed INTEGER');
  const changed: string[] = [];
  const rows = db.prepare('SELECT id, content_hash, entry_json FROM entries').all() as unknown as {
    id: string;
    content_hash: string;
    entry_json: string;
  }[];
  for (const row of rows) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(row.entry_json);
    } catch {
      continue; // left for the integrity check to quarantine
    }
    // Only rows that match their hash are rewritten; anything else is the integrity check's to report.
    if (sha256Hex(canonicalJson(parsed)) !== row.content_hash) continue;
    const migrated = migrateLegacyEntry(parsed);
    if (!migrated) continue;
    const hash = sha256Hex(canonicalJson(migrated));
    db.prepare('UPDATE entries SET entry_json = ?, content_hash = ? WHERE id = ?').run(
      JSON.stringify(migrated),
      hash,
      row.id,
    );
    db.prepare(
      'UPDATE time_trials SET content_hash = ? WHERE entry_id = ? AND content_hash = ?',
    ).run(hash, row.id, row.content_hash);
    changed.push(row.id);
  }
  db.exec('DROP TABLE IF EXISTS audits; DROP TABLE IF EXISTS audit_runs;');
  db.prepare("UPDATE meta SET value = ? WHERE key = 'schema_version'").run(String(SCHEMA_VERSION));
  return changed;
}

/** Runs fn inside BEGIN IMMEDIATE ... COMMIT, rolling back on any throw. */
export function transaction<T>(db: Db, fn: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const out = fn();
    db.exec('COMMIT');
    return out;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export function getMeta(db: Db, key: string): string | undefined {
  const row = db.prepare('SELECT value FROM meta WHERE key = ?').get(key) as
    { value: string } | undefined;
  return row?.value;
}

export function setMeta(db: Db, key: string, value: string): void {
  db.prepare(
    'INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
  ).run(key, value);
}
