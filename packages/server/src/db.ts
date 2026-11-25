/**
 * SQLite through Node's built-in node:sqlite: no native build step and no
 * download, which keeps `pnpm install` offline-friendly and inside the repo.
 */
import { createRequire } from 'node:module';
import type { DatabaseSync as DatabaseSyncType, SQLInputValue } from 'node:sqlite';

export type Db = DatabaseSyncType;
export type SqlValue = SQLInputValue;

let DatabaseSyncCtor: typeof DatabaseSyncType | undefined;

/**
 * node:sqlite prints an ExperimentalWarning when it loads. Paddock's stdout can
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

const SCHEMA_VERSION = 5;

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
  run_token_id TEXT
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
  session_id TEXT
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
-- The rationale audit of each entry (the Audit document), and every audit time
-- trial. Audit runs are kept apart from test runs: they never touch a
-- session's budget or its run list. An audit run's id is derived from its
-- content (design, track, laps, seed, simulator, ruleset), so identical runs
-- are stored once and re-running an audit reproduces the same ids.
CREATE TABLE IF NOT EXISTS audits (
  entry_id TEXT PRIMARY KEY,
  status TEXT NOT NULL,
  sim_version TEXT NOT NULL,
  ruleset_hash TEXT NOT NULL,
  floors_hash TEXT NOT NULL,
  audit_hash TEXT NOT NULL,
  audit_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS audit_runs (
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
`;

export function openDb(path: string): Db {
  const DatabaseSync = loadSqlite();
  const db = new DatabaseSync(path);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON;');
  const existing = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'meta'")
    .get();
  if (existing) {
    const v = db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get() as
      { value: string } | undefined;
    if (v && Number(v.value) !== SCHEMA_VERSION) {
      db.close();
      throw new Error(
        `Database ${path} has schema version ${v.value}; this Paddock expects ${SCHEMA_VERSION}. ` +
          'Move that data directory aside to start fresh (entry files can be re-imported).',
      );
    }
  }
  db.exec(SCHEMA);
  const row = db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get() as
    { value: string } | undefined;
  if (!row) {
    db.prepare("INSERT INTO meta (key, value) VALUES ('schema_version', ?)").run(
      String(SCHEMA_VERSION),
    );
  } else if (Number(row.value) !== SCHEMA_VERSION) {
    throw new Error(
      `Database ${path} has schema version ${row.value}; this Paddock expects ${SCHEMA_VERSION}.`,
    );
  }
  return db;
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
