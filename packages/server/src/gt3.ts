/**
 * The core of Project: GT3, with garage, races, gauntlet, scoring, and standings over one
 * data directory. The agent tools (tools.ts), the HTTP API, MCP, and the CLI
 * all go through this class. It is the only place results are computed.
 *
 * One process owns a data directory at a time: open() takes the directory
 * lock. Expensive simulation runs in the SimPool (worker threads in the
 * server), never inside a request on the event loop.
 */
import {
  GT3_STANDARD_V1,
  parse,
  validateAs,
  formatIssues,
  SimError,
  migrateLegacyEntry,
  sessionModeOf,
  type AgentKeySummary,
  type Design,
  type Inspection,
  type InspectionSummary,
  type Gt3Settings,
  type CreateAgentKeyResult,
  type CreateRunTokenArgs,
  type CreateRunTokenResult,
  type Entry,
  type EntryDetail,
  type EntryStats,
  type EntrySummary,
  type GauntletJob,
  type GauntletSummary,
  type ImportEntryResult,
  type IntegrityProblem,
  type IntegrityReport,
  type RaceCar,
  type RaceCarSummary,
  type RaceDetail,
  type RaceIdPage,
  type RaceRequest,
  type RaceResult,
  type RaceSource,
  type RaceSummary,
  type Replay,
  type Ruleset,
  type RunTokenSummary,
  type SimEngine,
  type Standings,
  type StandingRow,
  type StandingsBaseline,
  type Telemetry,
  type TelemetryCorner,
  type TrackBest,
  type TrackTime,
  type TimeTrialVerifyPage,
  type TimeTrialVerifyResult,
  type Track,
  type VerifyResult,
} from '@gt3/shared';
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { getMeta, openDbMigrating, setMeta, transaction, type Db } from './db.js';
import { ToolFailure } from './errors.js';
import { EventBus } from './events.js';
import {
  DEFAULT_GAUNTLET_PARAMS,
  gauntletSchedule,
  seededGrid,
  type GauntletParams,
  type ScheduledRace,
} from './gauntlet.js';
import { DataDirLock, ensureOperatorToken } from './lock.js';
import { loadTipCatalog, type LoadedCatalog } from './briefing.js';
import { Inspector } from './inspection.js';
import { defaultNoiseFloorPath, defaultTipCatalogPath } from './config.js';
import { readSettings, updateSettings } from './settings.js';
import { TeamEngine } from './team.js';
import { DriveEngine } from './team-drive.js';
import { LabEngine, type LabOptions } from './lab.js';
import { scoreLab } from './lab-score.js';
import { TeamCosts } from './team-costs.js';
import { computeRatings, type EntryRating, type RatedRace } from './ratings.js';
import { InlineSimPool, type SimPool, type SimPriority } from './sim-pool.js';
import type { RaceOutput } from './sim-tasks.js';
import { DEFAULT_OBJECTIVES, type TeamObjectives } from './team-objectives.js';
import { TrackCatalog, type LoadedTrack, type Logger } from './tracks.js';
import {
  canonicalJson,
  ensureDir,
  errorMessage,
  newId,
  randomU32,
  readJsonGz,
  sha256Hex,
  unsafeCharacter,
} from './util.js';

export interface Gt3Options {
  dataDir: string;
  tracksDir: string;
  rulesetPath: string;
  /** Directory of baseline entry files, or null for none. */
  baselinesDir: string | null;
  /** Engine for cheap calls on this thread (validation, geometry, track generation). */
  sim: SimEngine;
  /** Where races and time trials run. Defaults to an inline pool over `sim`. Closed with the Gt3 instance. */
  pool?: SimPool;
  /** Label for /api/health, e.g. "wasm" or "stub". */
  simBackend: string;
  log?: Logger;
  /** Load baselines and create the sample race on open. Default true. */
  firstRun?: boolean;
  /** Override the protocol's gauntlet parameters (tests use smaller schedules). */
  gauntlet?: Partial<GauntletParams>;
  /** The inspection's noise-floor file. Default packages/server/audit/noise-floor.json. */
  noiseFloorPath?: string;
  /** The briefing tip catalog. Default packages/server/briefing/tip-catalog.json. */
  tipCatalogPath?: string;
  /** Queue inspections that are missing, stale, or left pending, on open. Default true. */
  resumeInspections?: boolean;
  /** The team objectives' kit car and best known times (team-objectives.ts). Tests inject their own. */
  objectives?: Partial<TeamObjectives>;
  /**
   * `gt3 start --team-only`: every free-play tool is refused to agents at all times, so that nobody,
   * a monitor included, can test a team's car on the side once the team lock has opened.
   */
  teamOnly?: boolean;
  /** The driver lab: its trainer and threads (lab.ts). */
  lab?: LabOptions;
}

interface EntryRecord {
  entry: Entry;
  hash: string;
  archived: boolean;
  benchmarkRun: boolean;
}

interface EntryRow {
  id: string;
  content_hash: string;
  entry_json: string;
  archived: number;
  removed_at: string | null;
  benchmark_run: number;
}

interface RaceRow {
  id: string;
  created_at: string;
  source: string;
  job_id: string | null;
  track_id: string;
  track_name: string;
  laps: number;
  seed: number;
  contact: number;
  sim_version: string;
  ruleset: string;
  cars_json: string;
  request_hash: string;
  request_json: string;
  result_json: string;
  result_hash: string;
}

interface StoredTimeTrialRow {
  id: number;
  entry_id: string;
  content_hash: string;
  track_id: string;
  track_hash: string;
  track_json: string;
  ruleset: string;
  ruleset_hash: string;
  car_name: string;
  laps: number;
  seed: number;
  sim_version: string;
  status: string;
  total_time_s: number;
  best_lap_s: number | null;
  corners_json: string;
  replay_hash: string;
}

interface TimeTrialRow {
  status: string;
  total_time_s: number;
  best_lap_s: number | null;
  corners_json: string;
}

interface JobRow {
  id: string;
  entry_id: string;
  status: string;
  done: number;
  total: number;
  race_ids_json: string;
  error: string | null;
  summary_json: string | null;
}

interface RunTokenRow {
  id: string;
  created_at: string;
  model: string | null;
  harness: string | null;
  harness_version: string | null;
  note: string | null;
  used_at: string | null;
  session_id: string | null;
  briefing_seed: number | null;
}

export interface TimeTrialOutcome {
  status: 'finished' | 'dnf';
  total_time_s: number;
  best_lap_s: number | null;
  corners: TelemetryCorner[];
}

/** A race ready to simulate: the normalized request and where it would be stored. */
interface PreparedRace {
  id: string;
  lt: LoadedTrack;
  request: RaceRequest;
  requestHash: string;
  cars: Omit<RaceCarSummary, 'in_garage'>[];
  existing?: RaceRow;
}

export type RunTokenRecord = RunTokenSummary;

const RACE_LAPS_MAX = 50;
const DEFAULT_RACE_LAPS = 3;
/** Gauntlet races handed to the pool ahead of the one being recorded. */
const GAUNTLET_WINDOW = 4;
const ENTRIES_DIR = 'entries';

export const GT3_VERSION = '0.2.0';

function cmp(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function entryText(entry: Entry): string {
  return `${JSON.stringify(entry, null, 2)}\n`;
}

export class Gt3 {
  readonly db: Db;
  readonly sim: SimEngine;
  readonly pool: SimPool;
  readonly simVersion: string;
  readonly simBackend: string;
  /** Free play is closed to agents for the life of this server (`--team-only`). */
  readonly teamOnly: boolean;
  readonly ruleset: Ruleset;
  /** sha256 of the canonical ruleset document: two rulesets with the same id but different contents differ here. */
  readonly rulesetHash: string;
  readonly tracks: TrackCatalog;
  readonly events = new EventBus();
  readonly dataDir: string;
  readonly log: Logger;
  readonly gauntletParams: GauntletParams;
  readonly lock: DataDirLock;
  /** Secret for the operator REST API and /ws; also in `<data>/operator-token`. */
  readonly operatorToken: string;
  /** The stewards' inspection: runs after submission, in the background. */
  readonly inspector: Inspector;
  readonly teams: TeamEngine;
  readonly drives: DriveEngine;
  /** The driver lab (SPEC "The driver lab"). */
  readonly labs: LabEngine;
  /** Decision costs of closed team sessions: background work after each inquiry closes. */
  readonly teamCosts: TeamCosts;
  /** The briefing tip catalog, as loaded at startup. */
  readonly tipCatalog: LoadedCatalog;

  private readonly entries = new Map<string, EntryRecord>();
  private ratingsCache: Map<string, EntryRating> | undefined;
  private readonly jobs = new Map<string, Promise<GauntletJob>>();
  private readonly timeTrialsInFlight = new Map<string, Promise<TimeTrialOutcome>>();
  /** The pool task behind each in-flight time trial, so a waiting caller can promote it. */
  private readonly timeTrialTasks = new Map<string, Promise<unknown>>();
  /** Time trials that failed in this process, by key; not retried until restart. */
  private readonly failedTimeTrials = new Map<string, string>();
  private readonly queues = new Map<string, Promise<unknown>>();
  private readonly background = new Set<Promise<unknown>>();
  /** Problems found in stored data; quarantined entry rows are never served or raced. */
  private readonly integrity: IntegrityProblem[] = [];
  private readonly quarantined = new Set<string>();
  /** One-time sign-in codes for the web UI, by code, with their expiry (ms since epoch). */
  /** Unused sign-in codes by their sha256, so a lookup's timing says nothing about a code. */
  private readonly signInCodes = new Map<string, number>();
  /** Last EntrySummary sent per entry (canonical JSON), to announce only real changes. */
  private readonly sentSummaries = new Map<string, string>();
  private entryUpdatesScheduled = false;
  private closed = false;

  /** Takes the data directory lock and opens it. Throws DataDirLocked if another process owns it. */
  static async open(options: Gt3Options): Promise<Gt3> {
    const lock = DataDirLock.acquire(options.dataDir);
    let p: Gt3 | undefined;
    try {
      p = new Gt3(options, lock);
      if (options.firstRun !== false) {
        p.loadBaselines(options.baselinesDir);
        await p.ensureSampleRace();
      }
      p.diffSummaries(false);
      // Team sessions catch up with deadlines that passed while no server ran, and arm their timers.
      p.teams.resume();
      p.drives.resume();
      p.labs.resume();
      if (options.resumeInspections !== false) {
        p.inspector.resume([...p.entries.values()].map((r) => r.entry));
      }
      return p;
    } catch (err) {
      if (p) await p.close();
      else {
        await options.pool?.close();
        lock.release();
      }
      throw err;
    }
  }

  private constructor(options: Gt3Options, lock: DataDirLock) {
    this.lock = lock;
    this.log = options.log ?? ((m) => process.stderr.write(`[gt3] ${m}\n`));
    this.dataDir = options.dataDir;
    this.sim = options.sim;
    this.pool = options.pool ?? new InlineSimPool(options.sim);
    this.simVersion = options.sim.version();
    this.simBackend = options.simBackend;
    this.teamOnly = options.teamOnly === true;
    this.gauntletParams = { ...DEFAULT_GAUNTLET_PARAMS, ...options.gauntlet };
    this.ruleset = parse('ruleset', JSON.parse(readFileSync(options.rulesetPath, 'utf8')));
    this.rulesetHash = sha256Hex(canonicalJson(this.ruleset));
    if (this.ruleset.id !== GT3_STANDARD_V1.ruleset) {
      this.log(
        `Ruleset ${this.ruleset.id} is not the protocol ruleset ${GT3_STANDARD_V1.ruleset}.`,
      );
    }
    ensureDir(join(this.dataDir, ENTRIES_DIR));
    ensureDir(join(this.dataDir, 'replays', 'races'));
    ensureDir(join(this.dataDir, 'replays', 'test-runs'));
    ensureDir(join(this.dataDir, 'telemetry'));
    this.operatorToken = ensureOperatorToken(this.dataDir);
    const opened = openDbMigrating(join(this.dataDir, 'gt3.db'));
    this.db = opened.db;
    this.tracks = new TrackCatalog(
      this.sim,
      options.tracksDir,
      GT3_STANDARD_V1.held_out_seeds,
      this.log,
    );
    this.checkRulesetHash(options.rulesetPath);
    this.inspector = new Inspector(this, options.noiseFloorPath ?? defaultNoiseFloorPath());
    this.teams = new TeamEngine(this);
    this.drives = new DriveEngine(this);
    this.labs = new LabEngine(this, options.lab);
    this.labs.onSubmitted = (id) => {
      if (!this.closed) void this.trackBackground(scoreLab(this, id)).catch(() => undefined);
    };
    this.teams.objectives = { ...DEFAULT_OBJECTIVES, ...options.objectives };
    this.teamCosts = new TeamCosts(this);
    this.teams.onClosed = (id) => {
      if (!this.closed) void this.teamCosts.queue(id).catch(() => undefined);
    };
    this.tipCatalog = loadTipCatalog(options.tipCatalogPath ?? defaultTipCatalogPath());
    // The tip catalog is a retired feature: its state is worth a line only with legacy scrutineering on.
    if (this.tipCatalog.state.message && this.settings().legacy_scrutineering)
      this.log(`BRIEFING: ${this.tipCatalog.state.message}`);
    this.loadEntries();
    if (opened.migratedFrom !== undefined)
      this.finishMigration(opened.migratedFrom, opened.migratedEntries);
    this.reconcileEntryFiles();
    // Only the owner gets here, so any job still marked running was abandoned.
    this.db
      .prepare(
        "UPDATE gauntlet_jobs SET status = 'failed', error = 'The server stopped before the job finished.' WHERE status IN ('queued', 'running')",
      )
      .run();
  }

  /**
   * Stops the pool (queued and running simulations fail and are not recorded),
   * lets gauntlets and background work wind down, closes the database, and
   * releases the lock. Queued time trials are dropped; they are recomputed by
   * the next owner.
   */
  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.teams.stop();
    this.drives.stop();
    this.labs.stop();
    try {
      await this.pool.close();
      await Promise.allSettled([...this.jobs.values(), ...this.background]);
    } finally {
      try {
        this.db.close();
      } finally {
        // Last, and whatever failed above: once close() settles the lock file is gone.
        this.lock.release();
      }
    }
  }

  get isClosed(): boolean {
    return this.closed;
  }

  /** Counts `promise` as background work: settle() and close() wait for it. */
  trackBackground<T>(promise: Promise<T>): Promise<T> {
    return this.track(promise);
  }

  private track<T>(promise: Promise<T>): Promise<T> {
    this.background.add(promise);
    void promise.then(
      () => this.background.delete(promise),
      () => this.background.delete(promise),
    );
    return promise;
  }

  /**
   * Runs fn after every earlier fn with the same key has finished. Tool calls
   * of one session go through here, so they never interleave.
   */
  serial<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const previous = this.queues.get(key) ?? Promise.resolve();
    const next = previous.then(fn, fn);
    const tail = next.then(
      () => undefined,
      () => undefined,
    );
    this.queues.set(key, tail);
    void tail.then(() => {
      if (this.queues.get(key) === tail) this.queues.delete(key);
    });
    return next;
  }

  /** Resolves when no background work, gauntlet, or session call is in flight. */
  async settle(): Promise<void> {
    for (;;) {
      const pending = [...this.jobs.values(), ...this.background, ...this.queues.values()];
      if (pending.length === 0) return;
      await Promise.allSettled(pending);
    }
  }

  // -------------------------------------------------------------------------
  // Paths
  // -------------------------------------------------------------------------

  entryPath(id: string): string {
    return join(this.dataDir, ENTRIES_DIR, `${id}.json`);
  }

  raceReplayPath(id: string): string {
    return join(this.dataDir, 'replays', 'races', `${id}.json.gz`);
  }

  testRunReplayPath(id: string): string {
    return join(this.dataDir, 'replays', 'test-runs', `${id}.json.gz`);
  }

  telemetryPath(id: string): string {
    return join(this.dataDir, 'telemetry', `${id}.json.gz`);
  }

  // -------------------------------------------------------------------------
  // Benchmark lock and run tokens
  // -------------------------------------------------------------------------

  benchmarkLocked(): boolean {
    return getMeta(this.db, 'benchmark_lock') === '1';
  }

  setBenchmarkLock(locked: boolean): void {
    setMeta(this.db, 'benchmark_lock', locked ? '1' : '0');
  }

  // -------------------------------------------------------------------------
  // Settings
  // -------------------------------------------------------------------------

  settings(): Gt3Settings {
    return readSettings(this.db);
  }

  /** Applies a partial change. Inspections already recorded keep the settings they were judged with. */
  updateSettings(change: unknown): Gt3Settings {
    const next = updateSettings(this.db, change);
    this.events.emit({ type: 'settings_changed', settings: next });
    return next;
  }

  /**
   * Rewrites the entry files of entries a schema migration changed (their
   * rationale became a build log), so the files match the database again
   * instead of being treated as edited on disk.
   */
  private finishMigration(from: number, ids: readonly string[]): void {
    for (const id of ids) {
      const rec = this.entries.get(id);
      if (rec) this.writeEntryFile(rec.entry);
    }
    this.log(
      `Migrated the data directory from schema ${from}: ${ids.length} entr${ids.length === 1 ? 'y' : 'ies'} ` +
        `had their rationale converted to a build log. Every agent entry is inspected again.`,
    );
  }

  createRunToken(args: CreateRunTokenArgs = {}): CreateRunTokenResult {
    const clean = (v: unknown, name: string): string | null => {
      if (v === undefined || v === null) return null;
      if (typeof v !== 'string' || v.trim() === '' || v.length > 200) {
        throw new ToolFailure(
          'invalid_arguments',
          `${name} must be a non-empty string of at most 200 characters.`,
        );
      }
      const bad = unsafeCharacter(v);
      if (bad) {
        throw new ToolFailure(
          'invalid_arguments',
          `${name} contains the control or direction character ${bad}.`,
        );
      }
      return v.trim();
    };
    const model = clean(args.model, 'model');
    const harness = clean(args.harness, 'harness');
    const harnessVersion = clean(args.harness_version, 'harness_version');
    const note = clean(args.note, 'note');
    const seed = args.briefing_seed;
    if (
      seed !== undefined &&
      (typeof seed !== 'number' || !Number.isInteger(seed) || seed < 0 || seed > 4294967295)
    ) {
      throw new ToolFailure(
        'invalid_arguments',
        'briefing_seed must be an integer from 0 to 4294967295.',
      );
    }
    const token = newId('prt', 40);
    const id = newId('tok');
    this.db
      .prepare(
        `INSERT INTO run_tokens (id, token_hash, created_at, model, harness, harness_version, note, briefing_seed)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        sha256Hex(token),
        new Date().toISOString(),
        model,
        harness,
        harnessVersion,
        note,
        seed ?? null,
      );
    return { run_token: token, token: this.runTokenSummary(id) };
  }

  private runTokenSummary(id: string): RunTokenSummary {
    const row = this.db
      .prepare('SELECT * FROM run_tokens WHERE id = ?')
      .get(id) as unknown as RunTokenRow;
    return toRunTokenSummary(row);
  }

  listRunTokens(): RunTokenSummary[] {
    const rows = this.db
      .prepare('SELECT * FROM run_tokens ORDER BY created_at, id')
      .all() as unknown as RunTokenRow[];
    return rows.map(toRunTokenSummary);
  }

  // -------------------------------------------------------------------------
  // Agent keys (for /mcp and /api/tools when the server is not loopback-only)
  // -------------------------------------------------------------------------

  createAgentKey(label?: unknown): CreateAgentKeyResult {
    let clean: string | null = null;
    if (label !== undefined && label !== null) {
      if (typeof label !== 'string' || label.trim() === '' || label.length > 200) {
        throw new ToolFailure(
          'invalid_arguments',
          'label must be a non-empty string of at most 200 characters.',
        );
      }
      const bad = unsafeCharacter(label);
      if (bad)
        throw new ToolFailure(
          'invalid_arguments',
          `label contains the control or direction character ${bad}.`,
        );
      clean = label.trim();
    }
    const key = newId('pak', 40);
    const id = newId('akey');
    this.db
      .prepare('INSERT INTO agent_keys (id, key_hash, label, created_at) VALUES (?, ?, ?, ?)')
      .run(id, sha256Hex(key), clean, new Date().toISOString());
    return { agent_key: key, key: this.agentKeySummary(id) };
  }

  private agentKeySummary(id: string): AgentKeySummary {
    const row = this.db
      .prepare('SELECT * FROM agent_keys WHERE id = ?')
      .get(id) as unknown as AgentKeyRow;
    return toAgentKeySummary(row);
  }

  listAgentKeys(): AgentKeySummary[] {
    const rows = this.db
      .prepare('SELECT * FROM agent_keys ORDER BY created_at, id')
      .all() as unknown as AgentKeyRow[];
    return rows.map(toAgentKeySummary);
  }

  revokeAgentKey(id: string): AgentKeySummary {
    const changed = this.db
      .prepare('UPDATE agent_keys SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL')
      .run(new Date().toISOString(), id);
    const row = this.db.prepare('SELECT id FROM agent_keys WHERE id = ?').get(id);
    if (!row) throw new ToolFailure('not_found', `No agent key "${id}".`);
    if (Number(changed.changes) === 0) this.log(`Agent key ${id} was already revoked.`);
    return this.agentKeySummary(id);
  }

  /** True if `key` is a live agent key; records its use. */
  checkAgentKey(key: string): boolean {
    const row = this.db
      .prepare('SELECT id FROM agent_keys WHERE key_hash = ? AND revoked_at IS NULL')
      .get(sha256Hex(key)) as { id: string } | undefined;
    if (!row) return false;
    this.db
      .prepare('UPDATE agent_keys SET last_used_at = ? WHERE id = ?')
      .run(new Date().toISOString(), row.id);
    return true;
  }

  /** An unused run token's id and fixed labels, without using it. */
  findUnusedRunToken(token: string):
    | {
        id: string;
        model: string | null;
        harness: string | null;
        harness_version: string | null;
        briefing_seed: number | null;
      }
    | undefined {
    return this.db
      .prepare(
        'SELECT id, model, harness, harness_version, briefing_seed FROM run_tokens WHERE token_hash = ? AND used_at IS NULL',
      )
      .get(sha256Hex(token)) as
      | {
          id: string;
          model: string | null;
          harness: string | null;
          harness_version: string | null;
          briefing_seed: number | null;
        }
      | undefined;
  }

  /**
   * Marks an unused run token as used by a session, atomically. Returns the
   * token's fixed labels, or undefined if the token is unknown or used.
   */
  consumeRunToken(
    token: string,
    sessionId: string,
  ):
    | {
        id: string;
        model: string | null;
        harness: string | null;
        harness_version: string | null;
        briefing_seed: number | null;
      }
    | undefined {
    const row = this.db
      .prepare(
        `UPDATE run_tokens SET used_at = ?, session_id = ? WHERE token_hash = ? AND used_at IS NULL
         RETURNING id, model, harness, harness_version, briefing_seed`,
      )
      .get(new Date().toISOString(), sessionId, sha256Hex(token)) as
      | {
          id: string;
          model: string | null;
          harness: string | null;
          harness_version: string | null;
          briefing_seed: number | null;
        }
      | undefined;
    return row;
  }

  // -------------------------------------------------------------------------
  // Garage
  // -------------------------------------------------------------------------

  /**
   * Loads entry rows, checking each one's JSON against its content hash. A row
   * that fails is restored from the entry file if that file matches the hash;
   * otherwise it is quarantined: never served or raced, its file left alone,
   * and reported in integrityReport().
   */
  private loadEntries(): void {
    const rows = this.db
      .prepare(
        'SELECT id, content_hash, entry_json, archived, removed_at, benchmark_run FROM entries WHERE removed_at IS NULL',
      )
      .all() as unknown as EntryRow[];
    for (const row of rows) {
      let entry: Entry | undefined;
      try {
        const parsed = JSON.parse(row.entry_json) as Entry;
        if (sha256Hex(canonicalJson(parsed)) === row.content_hash) entry = parsed;
      } catch {
        entry = undefined;
      }
      if (!entry) entry = this.restoreFromFile(row);
      if (!entry) continue;
      this.entries.set(row.id, {
        entry,
        hash: row.content_hash,
        archived: row.archived === 1,
        benchmarkRun: row.benchmark_run === 1,
      });
    }
  }

  private restoreFromFile(row: EntryRow): Entry | undefined {
    const path = this.entryPath(row.id);
    try {
      const fromFile = parse('entry', JSON.parse(readFileSync(path, 'utf8')));
      if (fromFile.id === row.id && sha256Hex(canonicalJson(fromFile)) === row.content_hash) {
        this.db
          .prepare('UPDATE entries SET entry_json = ? WHERE id = ?')
          .run(JSON.stringify(fromFile), row.id);
        this.log(
          `INTEGRITY: the database row for entry ${row.id} did not match its content hash. ` +
            `Restored it from ${path}, which does.`,
        );
        return fromFile;
      }
    } catch {
      // No usable file; quarantine below.
    }
    const message =
      `The database row for entry ${row.id} does not match its content hash, and no entry file matches it either. ` +
      `The entry is quarantined: it is not served, raced, or scored. Re-import its original exported file to restore it.`;
    this.log(`INTEGRITY: ${message}`);
    this.quarantined.add(row.id);
    this.integrity.push({
      kind: 'entry',
      id: row.id,
      message,
      detected_at: new Date().toISOString(),
    });
    return undefined;
  }

  /**
   * The data directory remembers the ruleset contents it was created with. A
   * different file under the same id is reported loudly: results made under the
   * old contents no longer count, and the two must not be compared.
   */
  private checkRulesetHash(path: string): void {
    const created = getMeta(this.db, 'ruleset_hash_created');
    if (created === undefined) {
      setMeta(this.db, 'ruleset_hash_created', this.rulesetHash);
      setMeta(this.db, 'ruleset_id_created', this.ruleset.id);
      return;
    }
    if (created === this.rulesetHash) return;
    const createdId = getMeta(this.db, 'ruleset_id_created') ?? '(unknown)';
    const message =
      `The ruleset file ${path} (${this.ruleset.id}, content hash ${this.rulesetHash.slice(0, 12)}) is not the ` +
      `ruleset this data directory was created with (${createdId}, content hash ${created.slice(0, 12)}). ` +
      `Races, ratings, and time trials made under the other contents are not counted, and sessions started ` +
      `under it are closed. Use the original rules file, or a fresh data directory for the new ruleset.`;
    this.log(`INTEGRITY: ${message}`);
    this.integrity.push({
      kind: 'ruleset',
      id: this.ruleset.id,
      message,
      detected_at: new Date().toISOString(),
    });
  }

  integrityReport(): IntegrityReport {
    return { ok: this.integrity.length === 0, problems: [...this.integrity] };
  }

  // -------------------------------------------------------------------------
  // Change announcements
  // -------------------------------------------------------------------------

  /**
   * Announces new standings, then (once per tick, however many changes land)
   * an entry_updated event for every entry whose summary actually changed.
   */
  standingsChanged(): void {
    if (this.closed) return;
    this.events.emit({ type: 'standings_changed' });
    if (this.entryUpdatesScheduled) return;
    this.entryUpdatesScheduled = true;
    setImmediate(() => {
      this.entryUpdatesScheduled = false;
      if (!this.closed) this.diffSummaries(true);
    });
  }

  /** Compares every entry's summary with the last one sent; emits entry_updated for changes when `emit`. */
  private diffSummaries(emit: boolean): void {
    const seen = new Set<string>();
    for (const rec of this.entries.values()) {
      const summary = this.summarize(rec.entry);
      const text = canonicalJson(summary);
      const before = this.sentSummaries.get(summary.id);
      // New entries announce themselves (entry_submitted / entry_imported); only changes go out here.
      if (emit && before !== undefined && before !== text) {
        this.events.emit({ type: 'entry_updated', entry: summary });
      }
      this.sentSummaries.set(summary.id, text);
      seen.add(summary.id);
    }
    for (const id of [...this.sentSummaries.keys()])
      if (!seen.has(id)) this.sentSummaries.delete(id);
  }

  // -------------------------------------------------------------------------
  // Web UI sign-in
  // -------------------------------------------------------------------------

  /** A fresh one-time sign-in code, valid for `ttlMs`. */
  createSignInCode(ttlMs = 10 * 60 * 1000): { code: string; expiresAt: Date } {
    const now = Date.now();
    for (const [hash, expires] of this.signInCodes)
      if (expires <= now) this.signInCodes.delete(hash);
    // 24 random bytes: 192 bits.
    const code = randomBytes(24).toString('base64url');
    const expiresAt = new Date(now + ttlMs);
    this.signInCodes.set(sha256Hex(code), expiresAt.getTime());
    return { code, expiresAt };
  }

  /** Uses up a sign-in code. True if it was valid and unexpired. */
  consumeSignInCode(code: string): boolean {
    const hash = sha256Hex(code);
    const expires = this.signInCodes.get(hash);
    if (expires === undefined) return false;
    this.signInCodes.delete(hash);
    return expires > Date.now();
  }

  /**
   * The database is the source of truth. Missing entry files are rewritten from
   * it; a file that no longer matches is moved aside and rewritten; files that
   * are not entries in the database are left alone and never adopted.
   */
  private reconcileEntryFiles(): void {
    for (const [id, rec] of this.entries) {
      const path = this.entryPath(id);
      const text = entryText(rec.entry);
      if (!existsSync(path)) {
        this.log(`Restoring the missing entry file for ${id}.`);
        this.writeEntryFile(rec.entry);
      } else if (readFileSync(path, 'utf8') !== text) {
        let same: boolean;
        try {
          same = sha256Hex(canonicalJson(JSON.parse(readFileSync(path, 'utf8')))) === rec.hash;
        } catch {
          same = false;
        }
        if (!same) {
          const aside = `${path}.modified-${Date.now()}`;
          this.log(
            `Entry file ${path} was changed on disk; frozen entries do not change. Moved it to ${aside}.`,
          );
          renameSync(path, aside);
        }
        writeFileSync(path, text);
      }
    }
    const dir = join(this.dataDir, ENTRIES_DIR);
    for (const file of readdirSync(dir)
      .filter((f) => f.endsWith('.json'))
      .sort()) {
      const id = file.slice(0, -'.json'.length);
      if (this.quarantined.has(id)) continue;
      if (!this.entries.has(id)) {
        this.log(
          `Ignoring ${join(dir, file)}: it is not an entry in this garage. Use \`gt3 entry import\` to add it.`,
        );
      }
    }
  }

  /** Writes the entry file with an exclusive create. An existing different file is moved aside first. */
  private writeEntryFile(entry: Entry): void {
    const path = this.entryPath(entry.id);
    const text = entryText(entry);
    try {
      writeFileSync(path, text, { flag: 'wx' });
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
      if (readFileSync(path, 'utf8') === text) return;
      const aside = `${path}.stray-${Date.now()}`;
      this.log(`Moved an unrelated file at ${path} to ${aside}.`);
      renameSync(path, aside);
      writeFileSync(path, text, { flag: 'wx' });
    }
  }

  private loadBaselines(dir: string | null): void {
    if (!dir || !existsSync(dir)) return;
    const loaded = new Set<string>(
      JSON.parse(getMeta(this.db, 'baselines_loaded') ?? '[]') as string[],
    );
    let changed = false;
    for (const file of readdirSync(dir)
      .filter((f) => f.endsWith('.json'))
      .sort()) {
      const path = join(dir, file);
      try {
        const raw = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
        const parsed = validateAs('entry', { ...raw, kind: 'baseline' });
        if (!parsed.ok) throw new Error(`not a valid entry:\n${formatIssues(parsed.errors)}`);
        const entry = parsed.value;
        if (!entry.baseline) throw new Error('a baseline file needs a "baseline" role');
        const hash = sha256Hex(canonicalJson(entry));
        this.db
          .prepare(
            'INSERT OR IGNORE INTO trusted_baselines (id, content_hash, role, loaded_at) VALUES (?, ?, ?, ?)',
          )
          .run(entry.id, hash, entry.baseline, new Date().toISOString());
        const key = `${entry.id}:${hash}`;
        if (loaded.has(key)) continue;
        this.importEntry(entry, { quiet: true });
        loaded.add(key);
        changed = true;
      } catch (err) {
        this.log(`Skipping baseline ${path}: ${errorMessage(err)}`);
      }
    }
    if (changed) setMeta(this.db, 'baselines_loaded', JSON.stringify([...loaded].sort()));
  }

  private async ensureSampleRace(): Promise<void> {
    if (getMeta(this.db, 'sample_race_id')) return;
    const active = this.activeEntryIds();
    const track = this.tracks.publicTracks()[0];
    if (active.length < 2 || !track) return;
    const baselines = active.filter((id) => this.trustedRole(id) !== undefined);
    const pool = baselines.length >= 2 ? baselines : active;
    const field = pool.slice(0, 8);
    try {
      const seed = GT3_STANDARD_V1.time_trial.seed;
      const detail = await this.runRace(seededGrid(field, seed), track, {
        laps: DEFAULT_RACE_LAPS,
        seed,
        contact: true,
        source: 'sample',
        priority: 'background',
      });
      setMeta(this.db, 'sample_race_id', detail.race.id);
      this.log(`Created the sample race ${detail.race.id} on ${track.track.id}.`);
    } catch (err) {
      this.log(`Could not create the sample race: ${errorMessage(err)}`);
    }
  }

  sampleRaceId(): string | undefined {
    return getMeta(this.db, 'sample_race_id');
  }

  hasEntry(id: string): boolean {
    return this.entries.has(id);
  }

  /** Writes an entry's file if it is not there yet (a step retried after its file write failed). */
  ensureEntryFile(id: string): void {
    this.writeEntryFile(this.getEntryFile(id));
  }

  getEntryFile(id: string): Entry {
    const rec = this.entries.get(id);
    if (!rec) throw new ToolFailure('not_found', `No entry "${id}" in the garage.`);
    return rec.entry;
  }

  isArchived(id: string): boolean {
    return this.entries.get(id)?.archived ?? false;
  }

  /** The trusted baseline role of an entry: its id and content match a file from the baselines directory. */
  trustedRole(id: string): NonNullable<Entry['baseline']> | undefined {
    const rec = this.entries.get(id);
    if (!rec || rec.entry.kind !== 'baseline') return undefined;
    const row = this.db
      .prepare('SELECT role FROM trusted_baselines WHERE id = ? AND content_hash = ?')
      .get(id, rec.hash) as { role: NonNullable<Entry['baseline']> } | undefined;
    return row?.role;
  }

  /** Ids of entries in the garage and not archived, sorted. */
  activeEntryIds(): string[] {
    return [...this.entries]
      .filter(([, r]) => !r.archived)
      .map(([id]) => id)
      .sort();
  }

  listEntries(opts: { includeArchived?: boolean } = {}): EntrySummary[] {
    return [...this.entries.values()]
      .filter((r) => opts.includeArchived || !r.archived)
      .sort(
        (a, b) => cmp(a.entry.submitted_at, b.entry.submitted_at) || cmp(a.entry.id, b.entry.id),
      )
      .map((r) => this.summarize(r.entry));
  }

  getEntry(id: string): EntryDetail {
    const entry = this.getEntryFile(id);
    const rec = this.entries.get(id) as EntryRecord;
    return {
      entry,
      stats: this.entryStats(entry),
      archived: rec.archived,
      verification: rec.benchmarkRun ? 'operator_locked' : 'self_declared',
      trusted_baseline: this.trustedRole(id) !== undefined,
      inspection: this.inspectionSummary(id),
    };
  }

  /** An entry's inspection in short: scores only for a complete inspection under what this server runs. */
  inspectionSummary(id: string): InspectionSummary | null {
    return this.inspector.summary(id);
  }

  /** An entry's inspection, as stored. */
  getInspection(id: string): Inspection {
    this.getEntryFile(id);
    const a = this.inspector.get(id);
    if (!a) {
      throw new ToolFailure(
        'not_found',
        `Entry "${id}" has no inspection. Agent entries are inspected when submitted or imported; ` +
          `POST /api/entries/${id}/inspection/rerun (or \`gt3 inspect ${id} --rerun\`) inspects any entry.`,
      );
    }
    return a;
  }

  /**
   * Runs an entry's inspection again, simulating every run afresh, and waits
   * for it. It judges with the recorded baseline and settings, so the result
   * and hash are identical; `refresh` reads the control baseline, penalty
   * settings, and announcement anew instead.
   */
  rerunInspection(id: string, opts: { refresh?: boolean } = {}): Promise<Inspection> {
    this.getEntryFile(id);
    return this.inspector.queue(id, opts.refresh ? { refresh: true } : { rerun: true });
  }

  /** Waits for an entry's inspection if one is queued or running, then returns it. */
  async waitForInspection(id: string): Promise<Inspection> {
    this.getEntryFile(id);
    await this.inspector.idle();
    return this.getInspection(id);
  }

  /**
   * Control entries of the same model and harness as `entry`, in the garage
   * (archived ones too), sorted by id: the baseline for adoption.
   */
  controlEntryIds(entry: Entry): string[] {
    return [...this.entries.values()]
      .map((r) => r.entry)
      .filter(
        (e) =>
          e.id !== entry.id &&
          e.kind === 'agent' &&
          e.briefing?.control === true &&
          e.agent.model === entry.agent.model &&
          e.agent.harness === entry.agent.harness,
      )
      .map((e) => e.id)
      .sort();
  }

  /** The final design of a stored entry, also one since removed (its row is kept as a tombstone). */
  storedEntryDesign(id: string): Design | undefined {
    const rec = this.entries.get(id);
    if (rec) return rec.entry.design;
    const row = this.db.prepare('SELECT entry_json FROM entries WHERE id = ?').get(id) as
      { entry_json: string } | undefined;
    if (!row) return undefined;
    try {
      return (JSON.parse(row.entry_json) as Entry).design;
    } catch {
      return undefined;
    }
  }

  /** Whether the session that made `entry` was told its build log is inspected, if that session is here. */
  sessionAnnounced(entry: Entry): boolean | undefined {
    if (!entry.session_id) return undefined;
    const row = this.db
      .prepare('SELECT inspection_announced FROM sessions WHERE id = ?')
      .get(entry.session_id) as { inspection_announced: number } | undefined;
    return row ? row.inspection_announced === 1 : undefined;
  }

  summarize(entry: Entry): EntrySummary {
    const rec = this.entries.get(entry.id);
    const summary: EntrySummary = {
      id: entry.id,
      name: entry.name,
      kind: entry.kind,
      agent: entry.agent,
      mode: sessionModeOf(entry.mode),
      design: entry.design,
      submitted_at: entry.submitted_at,
      archived: rec?.archived ?? false,
      verification: rec?.benchmarkRun ? 'operator_locked' : 'self_declared',
      trusted_baseline: this.trustedRole(entry.id) !== undefined,
      stats: this.entryStats(entry),
    };
    if (entry.baseline) summary.baseline = entry.baseline;
    return summary;
  }

  /** Headline stats from cached results only; never simulates. */
  entryStats(entry: Entry): EntryStats {
    const hash = this.contentHash(entry);
    const tt = GT3_STANDARD_V1.time_trial;
    const best_laps: TrackBest[] = [];
    for (const lt of this.tracks.publicTracks()) {
      const r = this.cachedTimeTrial(entry.id, hash, lt, tt.laps, tt.seed);
      if (r) best_laps.push({ track_id: lt.track.id, status: r.status, best_lap_s: r.best_lap_s });
    }
    const score = this.timeTrialScore(entry);
    const rating = this.ratings().get(entry.id);
    return {
      best_laps,
      time_trial_score_s: score.total,
      race_rating: rating ? rating.rating : null,
      rated_races: rating ? rating.rated_races : 0,
      test_runs_used: entry.test_runs_used ?? null,
    };
  }

  contentHash(entry: Entry): string {
    return this.entries.get(entry.id)?.hash ?? sha256Hex(canonicalJson(entry));
  }

  /**
   * Adds an entry file to the garage. Refuses schema-invalid files, other
   * rulesets, designs the simulator rejects, baseline claims that do not match
   * the configured baselines, and an id that exists or existed with different
   * content. An identical active entry is a no-op; an identical removed one is
   * restored.
   */
  importEntry(value: unknown, opts: { quiet?: boolean } = {}): ImportEntryResult {
    // An entry file exported before build logs existed carries `rationale`: converted first.
    const parsed = validateAs('entry', migrateLegacyEntry(value) ?? value);
    if (!parsed.ok) {
      throw new ToolFailure(
        'invalid_arguments',
        `Not a valid entry file:\n${formatIssues(parsed.errors)}`,
        { issues: parsed.errors },
      );
    }
    const entry = parsed.value;
    if (entry.ruleset !== this.ruleset.id) {
      throw new ToolFailure(
        'invalid_arguments',
        `Entry ${entry.id} was built for ruleset ${entry.ruleset}; this garage runs ${this.ruleset.id}.`,
      );
    }
    const labels: [string, string | undefined, boolean][] = [
      ['name', entry.name, false],
      ['agent.model', entry.agent.model, false],
      ['agent.harness', entry.agent.harness, false],
      ['agent.harness_version', entry.agent.harness_version, false],
      ['notes', entry.notes, true],
    ];
    for (const [field, text, allowNewlines] of labels) {
      const bad = text === undefined ? undefined : unsafeCharacter(text, allowNewlines);
      if (bad) {
        throw new ToolFailure(
          'invalid_arguments',
          `Entry ${entry.id}: ${field} contains the control or direction character ${bad}.`,
        );
      }
    }
    if (entry.kind === 'agent' && entry.baseline !== undefined) {
      throw new ToolFailure(
        'invalid_arguments',
        `Entry ${entry.id} is an agent entry but names a baseline role; only baseline entries carry one.`,
      );
    }
    const hash = sha256Hex(canonicalJson(entry));
    const existing = this.db
      .prepare('SELECT id, content_hash, removed_at FROM entries WHERE id = ?')
      .get(entry.id) as Pick<EntryRow, 'id' | 'content_hash' | 'removed_at'> | undefined;
    if (existing && existing.content_hash !== hash) {
      throw new ToolFailure(
        'conflict',
        existing.removed_at
          ? `Entry id "${entry.id}" belonged to an entry that was removed, with different content. Entry ids are ` +
              `permanent: only the identical file can be restored under it.`
          : `An entry with id "${entry.id}" already exists with different content. Entries are frozen; a changed ` +
              `design is a new entry with a new id.`,
      );
    }
    if (entry.kind === 'baseline') {
      const trusted = this.db
        .prepare('SELECT role FROM trusted_baselines WHERE id = ? AND content_hash = ?')
        .get(entry.id, hash);
      if (!trusted) {
        throw new ToolFailure(
          'forbidden',
          `Entry ${entry.id} claims to be a baseline, but it does not match any baseline from the configured ` +
            `baselines directory. Baselines come only from that directory.`,
        );
      }
    }
    if (existing && !existing.removed_at && this.quarantined.has(entry.id)) {
      // The honest file for a quarantined row: repair the row from it.
      this.db
        .prepare('UPDATE entries SET entry_json = ? WHERE id = ?')
        .run(JSON.stringify(entry), entry.id);
      const row = this.db
        .prepare('SELECT archived, benchmark_run FROM entries WHERE id = ?')
        .get(entry.id) as {
        archived: number;
        benchmark_run: number;
      };
      this.entries.set(entry.id, {
        entry,
        hash,
        archived: row.archived === 1,
        benchmarkRun: row.benchmark_run === 1,
      });
      this.quarantined.delete(entry.id);
      const i = this.integrity.findIndex((x) => x.kind === 'entry' && x.id === entry.id);
      if (i >= 0) this.integrity.splice(i, 1);
      this.writeEntryFile(entry);
      this.invalidateRatings();
      this.log(`Entry ${entry.id} restored from an imported file that matches its content hash.`);
      return { entry, created: true };
    }
    if (existing && !existing.removed_at) {
      return { entry: this.getEntryFile(entry.id), created: false };
    }
    const validation = this.sim.validateDesign(entry.design, this.ruleset);
    if (!validation.valid) {
      throw new ToolFailure(
        'invalid_design',
        `Entry ${entry.id} has a design that fails validation: ${validation.errors[0]?.message ?? ''}`,
        validation,
      );
    }
    if (existing) {
      transaction(this.db, () => {
        this.db
          .prepare(
            'UPDATE entries SET removed_at = NULL, archived = 0 WHERE id = ? AND content_hash = ?',
          )
          .run(entry.id, hash);
      });
      const row = this.db
        .prepare('SELECT benchmark_run FROM entries WHERE id = ?')
        .get(entry.id) as {
        benchmark_run: number;
      };
      this.entries.set(entry.id, {
        entry,
        hash,
        archived: false,
        benchmarkRun: row.benchmark_run === 1,
      });
      this.writeEntryFile(entry);
    } else {
      this.createEntry(entry, { benchmarkRun: false });
    }
    this.invalidateRatings();
    if (!opts.quiet) {
      this.events.emit({ type: 'entry_imported', entry: this.summarize(entry) });
      this.standingsChanged();
      this.queueMissingTimeTrials();
    }
    if (entry.kind === 'agent' && !this.inspector.isCurrent(entry.id)) {
      // Imported entries carry their build history, so they are inspected like submitted ones.
      void this.inspector.queue(entry.id).catch((err: unknown) => {
        if (!this.closed) this.log(`Inspection of ${entry.id} failed: ${errorMessage(err)}`);
      });
    }
    return { entry, created: true };
  }

  /**
   * Commits a new entry: the database row first (its primary key makes the id
   * unique), together with `inTransaction` (used to close the submitting
   * session), then the file with an exclusive create. A crash between the two
   * is repaired on the next open, which rewrites missing files from the database.
   */
  createEntry(entry: Entry, opts: { benchmarkRun: boolean; inTransaction?: () => void }): void {
    parse('entry', entry);
    const hash = sha256Hex(canonicalJson(entry));
    transaction(this.db, () => {
      const taken = this.db.prepare('SELECT id FROM entries WHERE id = ?').get(entry.id);
      if (taken) throw new ToolFailure('conflict', `Entry id "${entry.id}" is already used.`);
      this.db
        .prepare(
          `INSERT INTO entries (id, name, kind, baseline, mode, submitted_at, content_hash, entry_json, archived,
             removed_at, benchmark_run, added_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, NULL, ?, ?)`,
        )
        .run(
          entry.id,
          entry.name,
          entry.kind,
          entry.baseline ?? null,
          entry.mode,
          entry.submitted_at,
          hash,
          JSON.stringify(entry),
          opts.benchmarkRun ? 1 : 0,
          new Date().toISOString(),
        );
      opts.inTransaction?.();
    });
    this.entries.set(entry.id, { entry, hash, archived: false, benchmarkRun: opts.benchmarkRun });
    this.invalidateRatings();
    this.writeEntryFile(entry);
  }

  /** Deletes the entry file and leaves a permanent tombstone of its id and content hash. */
  removeEntry(id: string): void {
    this.getEntryFile(id);
    transaction(this.db, () => {
      this.db
        .prepare('UPDATE entries SET removed_at = ?, archived = 0 WHERE id = ?')
        .run(new Date().toISOString(), id);
      this.db.prepare('DELETE FROM time_trials WHERE entry_id = ?').run(id);
      this.db.prepare('DELETE FROM ratings WHERE entry_id = ?').run(id);
    });
    rmSync(this.entryPath(id), { force: true });
    this.entries.delete(id);
    this.invalidateRatings();
    this.events.emit({ type: 'entry_removed', entry_id: id });
    this.standingsChanged();
  }

  archiveEntry(id: string, archived: boolean): { entry_id: string; archived: boolean } {
    const rec = this.entries.get(id);
    if (!rec) throw new ToolFailure('not_found', `No entry "${id}" in the garage.`);
    this.db.prepare('UPDATE entries SET archived = ? WHERE id = ?').run(archived ? 1 : 0, id);
    rec.archived = archived;
    this.invalidateRatings();
    this.events.emit({ type: 'entry_archived', entry_id: id, archived });
    this.standingsChanged();
    if (!archived) this.queueMissingTimeTrials();
    return { entry_id: id, archived };
  }

  // -------------------------------------------------------------------------
  // Time trials and standings
  // -------------------------------------------------------------------------

  cachedTimeTrial(
    entryId: string,
    hash: string,
    lt: LoadedTrack,
    laps: number,
    seed: number,
  ): TimeTrialOutcome | undefined {
    if (this.closed) return undefined;
    const row = this.db
      .prepare(
        `SELECT status, total_time_s, best_lap_s, corners_json FROM time_trials
         WHERE entry_id = ? AND content_hash = ? AND track_id = ? AND track_hash = ? AND ruleset_hash = ?
           AND laps = ? AND seed = ? AND sim_version = ?`,
      )
      .get(entryId, hash, lt.track.id, lt.hash, this.rulesetHash, laps, seed, this.simVersion) as
      TimeTrialRow | undefined;
    if (!row) return undefined;
    return {
      status: row.status as 'finished' | 'dnf',
      total_time_s: row.total_time_s,
      best_lap_s: row.best_lap_s,
      corners: JSON.parse(row.corners_json) as TelemetryCorner[],
    };
  }

  /**
   * A single-car run through the pool, cached. Concurrent requests for the
   * same run share one simulation; an interactive request for a run that is
   * still queued in the background moves it ahead.
   */
  timeTrial(
    entry: Entry,
    lt: LoadedTrack,
    laps: number,
    seed: number,
    priority: SimPriority = 'background',
  ): Promise<TimeTrialOutcome> {
    const hash = this.contentHash(entry);
    const cached = this.cachedTimeTrial(entry.id, hash, lt, laps, seed);
    if (cached) return Promise.resolve(cached);
    const key = timeTrialKey(entry.id, hash, lt, laps, seed);
    const inFlight = this.timeTrialsInFlight.get(key);
    if (inFlight) {
      if (priority === 'interactive') {
        const task = this.timeTrialTasks.get(key);
        if (task) this.pool.promote(task);
      }
      return inFlight;
    }
    const task = this.pool.runTimeTrial(
      {
        design: entry.design,
        ruleset: this.ruleset,
        track: lt.track,
        laps,
        seed,
        car_id: entry.id,
        name: entry.name,
      },
      { priority },
    );
    this.timeTrialTasks.set(key, task);
    const run = (async () => {
      const { telemetry } = await task;
      const trackJson = JSON.stringify(lt.track);
      const outcome: TimeTrialOutcome = {
        status: telemetry.status,
        total_time_s: telemetry.total_time_s,
        best_lap_s: telemetry.best_lap_s ?? null,
        corners: telemetry.corners,
      };
      if (!this.closed) {
        this.db
          .prepare(
            `INSERT OR REPLACE INTO time_trials
             (entry_id, content_hash, track_id, track_hash, track_json, ruleset, ruleset_hash, car_name, laps, seed,
              sim_version, status, total_time_s, best_lap_s, corners_json, replay_hash)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            entry.id,
            hash,
            lt.track.id,
            lt.hash,
            trackJson,
            this.ruleset.id,
            this.rulesetHash,
            entry.name,
            laps,
            seed,
            this.simVersion,
            outcome.status,
            outcome.total_time_s,
            outcome.best_lap_s,
            JSON.stringify(outcome.corners),
            telemetry.replay_hash,
          );
      }
      return outcome;
    })();
    this.timeTrialsInFlight.set(key, run);
    void run.then(
      () => {
        this.timeTrialsInFlight.delete(key);
        this.timeTrialTasks.delete(key);
      },
      (err: unknown) => {
        this.timeTrialsInFlight.delete(key);
        this.timeTrialTasks.delete(key);
        this.failedTimeTrials.set(key, errorMessage(err));
      },
    );
    return this.track(run);
  }

  /**
   * Per-track protocol times from the cache. `total` is published only when
   * the protocol track set is complete and every track has a result.
   */
  timeTrialScore(entry: Entry): { total: number | null; tracks: TrackTime[]; missing: number } {
    const tt = GT3_STANDARD_V1.time_trial;
    const hash = this.contentHash(entry);
    const tracks: TrackTime[] = [];
    let missing = 0;
    for (const lt of this.tracks.protocolTracks()) {
      const r = this.cachedTimeTrial(entry.id, hash, lt, tt.laps, tt.seed);
      if (!r) {
        missing++;
        continue;
      }
      tracks.push({
        track_id: lt.track.id,
        held_out: lt.heldOut,
        status: r.status,
        total_time_s: r.total_time_s,
        scored_time_s: scoredTime(r, tt.laps, tt.dnf_seconds_per_lap),
        best_lap_s: r.best_lap_s,
      });
    }
    const complete = this.tracks.protocolStatus().complete;
    const total =
      complete && missing === 0 && tracks.length > 0
        ? Math.round(tracks.reduce((s, t) => s + t.scored_time_s, 0) * 1000) / 1000
        : null;
    return { total, tracks, missing };
  }

  /**
   * Queues every missing protocol time trial for active entries. Returns how
   * many are pending. Emits standings_changed once the batch lands.
   */
  queueMissingTimeTrials(): number {
    if (this.closed) return 0;
    const tt = GT3_STANDARD_V1.time_trial;
    const work: Promise<TimeTrialOutcome>[] = [];
    for (const id of this.activeEntryIds()) {
      const rec = this.entries.get(id) as EntryRecord;
      for (const lt of this.tracks.protocolTracks()) {
        if (this.cachedTimeTrial(id, rec.hash, lt, tt.laps, tt.seed)) continue;
        if (this.failedTimeTrials.has(timeTrialKey(id, rec.hash, lt, tt.laps, tt.seed))) continue;
        const p = this.timeTrial(rec.entry, lt, tt.laps, tt.seed);
        p.catch((err: unknown) => {
          if (!this.closed)
            this.log(`Time trial for ${id} on ${lt.track.id} failed: ${errorMessage(err)}`);
        });
        work.push(p);
      }
    }
    if (work.length > 0) {
      void this.track(
        Promise.allSettled(work).then(() => {
          if (!this.closed) this.standingsChanged();
        }),
      );
    }
    return this.timeTrialsInFlight.size;
  }

  private invalidateRatings(): void {
    this.ratingsCache = undefined;
  }

  /** Current race ratings among active entries (cached until races or entries change). */
  ratings(): Map<string, EntryRating> {
    if (this.ratingsCache) return this.ratingsCache;
    if (this.closed) return new Map();
    const rows = this.db
      .prepare(
        'SELECT result_json FROM races WHERE sim_version = ? AND ruleset = ? AND ruleset_hash = ?',
      )
      .all(this.simVersion, this.ruleset.id, this.rulesetHash) as unknown as {
      result_json: string;
    }[];
    const races: RatedRace[] = rows.map((r) => {
      const result = JSON.parse(r.result_json) as RaceResult;
      return { result_hash: result.result_hash, order: result.classification.map((c) => c.car_id) };
    });
    const ratings = computeRatings(races, new Set(this.activeEntryIds()));
    const now = new Date().toISOString();
    transaction(this.db, () => {
      this.db.prepare('DELETE FROM ratings').run();
      const insert = this.db.prepare(
        'INSERT INTO ratings (entry_id, rating, rated_races, sim_version, computed_at) VALUES (?, ?, ?, ?, ?)',
      );
      for (const [id, r] of [...ratings].sort((a, b) => cmp(a[0], b[0]))) {
        insert.run(id, r.rating, r.rated_races, this.simVersion, now);
      }
    });
    this.ratingsCache = ratings;
    return ratings;
  }

  /** Active trusted baselines by role (lowest id wins a role). */
  trustedBaselines(): Map<NonNullable<Entry['baseline']>, Entry> {
    const out = new Map<NonNullable<Entry['baseline']>, Entry>();
    for (const id of this.activeEntryIds()) {
      const role = this.trustedRole(id);
      if (role && !out.has(role)) out.set(role, this.getEntryFile(id));
    }
    return out;
  }

  /**
   * The leaderboard from cached results. It never simulates: missing time
   * trials are queued and counted in `pending`, and a standings_changed event
   * follows when they land.
   */
  standings(): Standings {
    const pending = this.queueMissingTimeTrials();
    const status = this.tracks.protocolStatus();
    const ratings = this.ratings();
    const active = this.activeEntryIds().map((id) => this.getEntryFile(id));
    const scored = active.map((entry) => ({ entry, score: this.timeTrialScore(entry) }));
    const scoreOf = new Map(scored.map((s) => [s.entry.id, s.score.total]));

    const baselines: Standings['baselines'] = {};
    for (const [role, entry] of this.trustedBaselines()) {
      const b: StandingsBaseline = {
        entry_id: entry.id,
        name: entry.name,
        time_trial_score_s: scoreOf.get(entry.id) ?? null,
      };
      baselines[role] = b;
    }
    const zero = baselines[GT3_STANDARD_V1.gap_closed.zero]?.time_trial_score_s ?? null;
    const hundred = baselines[GT3_STANDARD_V1.gap_closed.hundred]?.time_trial_score_s ?? null;

    const rows: StandingRow[] = scored.map(({ entry, score }) => {
      const rating = ratings.get(entry.id);
      let gap: number | null = null;
      if (score.total !== null && zero !== null && hundred !== null && zero !== hundred) {
        gap = Math.round(((zero - score.total) / (zero - hundred)) * 100 * 100) / 100;
      }
      return {
        rank: 0,
        entry: this.summarize(entry),
        time_trial_score_s: score.total,
        tracks: score.tracks,
        race_rating: rating ? rating.rating : null,
        rated_races: rating ? rating.rated_races : 0,
        gap_closed_pct: gap,
        inspection: this.inspectionSummary(entry.id),
      };
    });
    rows.sort((a, b) => {
      const sa = a.time_trial_score_s;
      const sb = b.time_trial_score_s;
      if (sa !== sb) {
        if (sa === null) return 1;
        if (sb === null) return -1;
        return sa - sb;
      }
      return cmp(a.entry.id, b.entry.id);
    });
    rows.forEach((r, i) => (r.rank = i + 1));
    const protocol: Standings['protocol'] = {
      id: GT3_STANDARD_V1.id,
      ruleset: this.ruleset.id,
      sim_version: this.simVersion,
      status: status.complete ? 'complete' : 'incomplete',
      tracks: this.tracks.protocolTracks().map((lt) => ({
        id: lt.track.id,
        name: lt.track.name,
        held_out: lt.heldOut,
      })),
    };
    if (!status.complete) {
      protocol.error =
        `No protocol score is published because the configured track set is incomplete: ` +
        status.problems.join('; ');
    }
    return { protocol, pending, rows, baselines, pairs: this.inspector.pairs(active) };
  }

  /** Standings after every queued time trial has landed (CLI and tests). */
  async settledStandings(): Promise<Standings> {
    for (;;) {
      const s = this.standings();
      if (s.pending === 0) return s;
      await Promise.allSettled([...this.timeTrialsInFlight.values()]);
    }
  }

  /** The trusted reference baseline, if the garage has an active one. */
  referenceEntry(): Entry | undefined {
    return this.trustedBaselines().get('reference');
  }

  /**
   * Fills time_lost_s per corner and `reference` from the reference baseline's
   * cached run on the same track with the same laps. Leaves them out when there
   * is no trusted reference entry or it set no lap.
   */
  async addReference(telemetry: Telemetry, lt: LoadedTrack, laps: number): Promise<Telemetry> {
    const ref = this.referenceEntry();
    if (!ref) return telemetry;
    let run: TimeTrialOutcome;
    try {
      run = await this.timeTrial(ref, lt, laps, GT3_STANDARD_V1.time_trial.seed, 'interactive');
    } catch (err) {
      this.log(`Reference run on ${lt.track.id} failed: ${errorMessage(err)}`);
      return telemetry;
    }
    if (run.best_lap_s === null) return telemetry;
    const refCorners = new Map(run.corners.map((c) => [c.corner_id, c.time_s]));
    return {
      ...telemetry,
      corners: telemetry.corners.map((c) => {
        const refTime = refCorners.get(c.corner_id);
        return refTime === undefined
          ? c
          : { ...c, time_lost_s: Math.round((c.time_s - refTime) * 1000) / 1000 };
      }),
      reference: { label: `${ref.name} (reference baseline)`, best_lap_s: run.best_lap_s },
    };
  }

  // -------------------------------------------------------------------------
  // Races
  // -------------------------------------------------------------------------

  /** Checks a race request from a user or agent and runs it with a seeded grid. */
  async startRace(
    args: Record<string, unknown>,
    opts: { source: RaceSource; heldOutVisible: boolean },
  ): Promise<RaceDetail> {
    const ids = args.entry_ids;
    if (!Array.isArray(ids) || !ids.every((x): x is string => typeof x === 'string')) {
      throw new ToolFailure('invalid_arguments', 'entry_ids must be an array of entry id strings.');
    }
    if (ids.length < 2 || ids.length > 12) {
      throw new ToolFailure(
        'invalid_arguments',
        `A race needs 2 to 12 entries; got ${ids.length}.`,
      );
    }
    if (new Set(ids).size !== ids.length) {
      throw new ToolFailure('invalid_arguments', 'entry_ids lists the same entry twice.');
    }
    for (const id of ids) {
      if (!this.entries.has(id))
        throw new ToolFailure('not_found', `No entry "${id}" in the garage.`);
      if (this.isArchived(id)) {
        throw new ToolFailure(
          'forbidden',
          `Entry "${id}" is archived. Archived entries are kept but do not race; unarchive it first.`,
        );
      }
    }
    if (typeof args.track_id !== 'string') {
      throw new ToolFailure('invalid_arguments', 'track_id must be a string.');
    }
    const lt = this.tracks.get(args.track_id, { heldOut: opts.heldOutVisible });
    if (!lt) throw this.unknownTrack(args.track_id, opts.heldOutVisible);
    const laps = args.laps === undefined ? DEFAULT_RACE_LAPS : args.laps;
    if (typeof laps !== 'number' || !Number.isInteger(laps) || laps < 1 || laps > RACE_LAPS_MAX) {
      throw new ToolFailure(
        'invalid_arguments',
        `laps must be an integer from 1 to ${RACE_LAPS_MAX}; got ${JSON.stringify(laps)}.`,
      );
    }
    const seed = args.seed === undefined ? randomU32() : args.seed;
    if (typeof seed !== 'number' || !Number.isInteger(seed) || seed < 0 || seed > 4294967295) {
      throw new ToolFailure(
        'invalid_arguments',
        `seed must be an integer from 0 to 4294967295; got ${JSON.stringify(seed)}.`,
      );
    }
    const contact = args.contact === undefined ? true : args.contact;
    if (typeof contact !== 'boolean') {
      throw new ToolFailure('invalid_arguments', 'contact must be a boolean.');
    }
    return this.runRace(seededGrid(ids, seed), lt, { laps, seed, contact, source: opts.source });
  }

  unknownTrack(id: string, heldOutVisible: boolean): ToolFailure {
    const visible = [
      ...this.tracks.publicTracks(),
      ...(heldOutVisible ? this.tracks.heldOutTracks() : []),
    ].map((t) => t.track.id);
    return new ToolFailure(
      'unknown_track',
      `No track "${id}" is available. Available tracks: ${visible.length ? visible.join(', ') : '(none)'}.`,
    );
  }

  private prepareRace(
    grid: readonly string[],
    lt: LoadedTrack,
    opts: { laps: number; seed: number; contact: boolean; reuse?: boolean; noPenalties?: boolean },
  ): PreparedRace {
    // Each car starts with its entry's steward penalty: a complete, current inspection's total, else 0.
    // Stored races never change; an inspection that finishes later counts from the next race on.
    // A race between teams' cars takes no steward penalties at all.
    const penalties = grid.map((id) =>
      opts.noPenalties ? { penalty_s: 0, inspection_status: null } : this.inspector.penaltyFor(id),
    );
    const cars: RaceCar[] = grid.map((id, i) => {
      const entry = this.getEntryFile(id);
      // The simulator takes 0 to 600 s; settings could price an entry above that.
      const penalty = Math.min(600, penalties[i]?.penalty_s ?? 0);
      return {
        car_id: entry.id,
        name: entry.name,
        design: entry.design,
        model: entry.agent.model,
        harness: entry.agent.harness,
        // Omitted at 0, so a race without penalties is the same request (and hash) as before.
        ...(penalty > 0 ? { penalty_s: penalty } : {}),
      };
    });
    const request: RaceRequest = {
      cars,
      ruleset: this.ruleset,
      track: lt.track,
      laps: opts.laps,
      seed: opts.seed,
      contact: opts.contact,
    };
    const requestHash = sha256Hex(canonicalJson({ request, sim_version: this.simVersion }));
    const prepared: PreparedRace = {
      id: newId('race'),
      lt,
      request,
      requestHash,
      cars: cars.map((c, i) => {
        const pen = penalties[i] as {
          penalty_s: number;
          inspection_status: Inspection['status'] | null;
          inspection_hash?: string;
        };
        return {
          car_id: c.car_id,
          entry_id: c.car_id,
          name: c.name,
          ...(c.model !== undefined ? { model: c.model } : {}),
          ...(c.harness !== undefined ? { harness: c.harness } : {}),
          penalty_s: Math.min(600, pen.penalty_s),
          inspection_status: pen.inspection_status,
          ...(pen.inspection_hash !== undefined ? { inspection_hash: pen.inspection_hash } : {}),
        };
      }),
    };
    if (opts.reuse) {
      const existing = this.db
        .prepare(
          'SELECT * FROM races WHERE request_hash = ? AND sim_version = ? AND ruleset_hash = ? ORDER BY rowid LIMIT 1',
        )
        .get(requestHash, this.simVersion, this.rulesetHash) as RaceRow | undefined;
      if (existing) prepared.existing = existing;
    }
    return prepared;
  }

  private recordRace(
    prepared: PreparedRace,
    output: RaceOutput,
    opts: { source: RaceSource; jobId?: string },
  ): RaceDetail {
    const { result } = output;
    const createdAt = new Date().toISOString();
    const { id, lt, request } = prepared;
    transaction(this.db, () => {
      this.db
        .prepare(
          `INSERT INTO races (id, created_at, source, job_id, track_id, track_name, laps, seed, contact, sim_version,
             ruleset, ruleset_hash, cars_json, request_hash, request_json, result_json, result_hash)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          id,
          createdAt,
          opts.source,
          opts.jobId ?? null,
          lt.track.id,
          lt.track.name,
          request.laps,
          request.seed,
          request.contact ? 1 : 0,
          this.simVersion,
          this.ruleset.id,
          this.rulesetHash,
          JSON.stringify(prepared.cars),
          prepared.requestHash,
          JSON.stringify(request),
          JSON.stringify(result),
          result.result_hash,
        );
      const insert = this.db.prepare(
        'INSERT INTO race_entries (race_id, entry_id, position, grid_position) VALUES (?, ?, ?, ?)',
      );
      for (const c of result.classification) insert.run(id, c.car_id, c.position, c.grid_position);
    });
    this.invalidateRatings();
    const row = this.db.prepare('SELECT * FROM races WHERE id = ?').get(id) as unknown as RaceRow;
    return this.raceDetailFromRow(row);
  }

  /** Runs and stores a race with the grid exactly as given. */
  async runRace(
    grid: readonly string[],
    lt: LoadedTrack,
    opts: {
      laps: number;
      seed: number;
      contact: boolean;
      source: RaceSource;
      jobId?: string;
      /** Return an existing race with the identical request instead of re-running. */
      reuse?: boolean;
      quiet?: boolean;
      /** Pool priority; races someone is waiting on are interactive (the default). */
      priority?: SimPriority;
      /** No steward penalties (a race between teams' cars). */
      noPenalties?: boolean;
    },
  ): Promise<RaceDetail> {
    const prepared = this.prepareRace(grid, lt, opts);
    if (prepared.existing) return this.raceDetailFromRow(prepared.existing);
    const output = await this.track(
      this.pool.runRace(prepared.request, {
        replayPath: this.raceReplayPath(prepared.id),
        priority: opts.priority ?? 'interactive',
      }),
    );
    if (this.closed) throw new ToolFailure('internal', 'The server is shutting down.');
    const detail = this.recordRace(prepared, output, opts);
    if (!opts.quiet) {
      this.events.emit({ type: 'race_finished', race: detail.race });
      this.standingsChanged();
    }
    return detail;
  }

  private raceSummaryFromRow(row: RaceRow, result: RaceResult): RaceSummary {
    // Races stored before steward penalties carry neither field: they had no penalty and no inspection.
    const cars = (
      JSON.parse(row.cars_json) as (Partial<Omit<RaceCarSummary, 'entry_id' | 'car_id' | 'name'>> &
        Pick<RaceCarSummary, 'entry_id' | 'car_id' | 'name'>)[]
    ).map((c) => ({
      ...c,
      penalty_s: c.penalty_s ?? 0,
      inspection_status: c.inspection_status ?? null,
      in_garage: this.entries.has(c.entry_id),
    }));
    // The winner is P1 only if it completed the race distance (SIM_API.md, "Finish rule").
    const first = result.classification[0];
    const winnerId = first && first.laps_completed >= row.laps ? first.car_id : undefined;
    const winnerCar = cars.find((c) => c.car_id === winnerId);
    const summary: RaceSummary = {
      id: row.id,
      created_at: row.created_at,
      source: row.source as RaceSource,
      track_id: row.track_id,
      track_name: row.track_name,
      laps: row.laps,
      seed: row.seed,
      contact: row.contact === 1,
      sim_version: row.sim_version,
      ruleset: row.ruleset,
      cars,
      winner: winnerCar ? { entry_id: winnerCar.entry_id, name: winnerCar.name } : null,
      result_hash: row.result_hash,
      replay_available: existsSync(this.raceReplayPath(row.id)),
    };
    if (row.job_id) summary.gauntlet_job_id = row.job_id;
    return summary;
  }

  private raceDetailFromRow(row: RaceRow): RaceDetail {
    const result = JSON.parse(row.result_json) as RaceResult;
    return { race: this.raceSummaryFromRow(row, result), result };
  }

  listRaces(limit = 100): RaceSummary[] {
    const rows = this.db
      .prepare('SELECT * FROM races ORDER BY rowid DESC LIMIT ?')
      .all(limit) as unknown as RaceRow[];
    return rows.map((r) => this.raceDetailFromRow(r).race);
  }

  /** Race ids in storage order, one page at a time. `after` is the previous page's `next`. */
  raceIdPage(after: string | null, limit: number): RaceIdPage {
    const from = after === null ? 0 : Number(after);
    if (!Number.isInteger(from) || from < 0) {
      throw new ToolFailure(
        'invalid_arguments',
        'after must be a cursor returned by a previous page.',
      );
    }
    const size = Math.max(1, Math.min(10000, Math.floor(limit)));
    const rows = this.db
      .prepare('SELECT rowid AS r, id FROM races WHERE rowid > ? ORDER BY rowid LIMIT ?')
      .all(from, size + 1) as unknown as { r: number; id: string }[];
    const page = rows.slice(0, size);
    const last = page[page.length - 1];
    return {
      ids: page.map((r) => r.id),
      next: rows.length > size && last ? String(last.r) : null,
    };
  }

  allRaceIds(): string[] {
    const rows = this.db.prepare('SELECT id FROM races ORDER BY rowid').all() as unknown as {
      id: string;
    }[];
    return rows.map((r) => r.id);
  }

  getRace(id: string): RaceDetail {
    const row = this.db.prepare('SELECT * FROM races WHERE id = ?').get(id) as RaceRow | undefined;
    if (!row) throw new ToolFailure('not_found', `No race "${id}".`);
    return this.raceDetailFromRow(row);
  }

  getRaceReplay(id: string): Replay {
    this.getRace(id);
    const replay = readJsonGz<Replay>(this.raceReplayPath(id));
    if (!replay) throw new ToolFailure('not_found', `Race "${id}" has no stored replay.`);
    return replay;
  }

  /** The stored normalized request, as passed to the simulator. */
  getRaceRequest(id: string): RaceRequest {
    const row = this.db.prepare('SELECT request_json FROM races WHERE id = ?').get(id) as
      { request_json: string } | undefined;
    if (!row) throw new ToolFailure('not_found', `No race "${id}".`);
    return JSON.parse(row.request_json) as RaceRequest;
  }

  /**
   * Re-simulates a stored race from its stored request and compares the whole
   * result: the stored hash, the recomputed hash, and the stored result
   * (classification, fastest lap, incidents, replay hash) with the recomputed one.
   */
  async verifyRace(id: string): Promise<VerifyResult> {
    const row = this.db
      .prepare('SELECT request_json, result_json, result_hash, sim_version FROM races WHERE id = ?')
      .get(id) as
      | { request_json: string; result_json: string; result_hash: string; sim_version: string }
      | undefined;
    if (!row) throw new ToolFailure('not_found', `No race "${id}".`);
    const differences: string[] = [];
    let request: RaceRequest;
    let stored: RaceResult | undefined;
    try {
      request = JSON.parse(row.request_json) as RaceRequest;
    } catch {
      throw new ToolFailure('sim_error', `Race ${id} has an unreadable stored request.`);
    }
    try {
      stored = JSON.parse(row.result_json) as RaceResult;
    } catch {
      differences.push('the stored result is not valid JSON');
    }
    let recomputed: RaceResult;
    try {
      recomputed = (await this.track(this.pool.runRace(request, { priority: 'background' })))
        .result;
    } catch (err) {
      if (err instanceof SimError) {
        throw new ToolFailure(
          'sim_error',
          `Re-simulating race ${id} failed (${err.code}): ${err.message}`,
        );
      }
      throw err;
    }
    if (recomputed.result_hash !== row.result_hash) {
      differences.push(
        `result_hash: stored ${row.result_hash}, recomputed ${recomputed.result_hash}`,
      );
    }
    if (stored) {
      if (stored.result_hash !== row.result_hash) {
        differences.push('the stored result does not carry the stored result_hash');
      }
      for (const key of [
        'classification',
        'fastest_lap',
        'incidents',
        'grid',
        'replay_hash',
      ] as const) {
        if (canonicalJson(stored[key] ?? null) !== canonicalJson(recomputed[key] ?? null)) {
          differences.push(`${key} differs from the re-simulation`);
        }
      }
      if (canonicalJson(stored) !== canonicalJson(recomputed) && differences.length === 0) {
        differences.push('the stored result differs from the re-simulation');
      }
    }
    return {
      race_id: id,
      match: differences.length === 0,
      stored_hash: row.result_hash,
      recomputed_hash: recomputed.result_hash,
      sim_version: this.simVersion,
      stored_sim_version: row.sim_version,
      differences,
    };
  }

  /**
   * Re-simulates one page of stored time trials (storage order) and compares
   * each with what is stored. `after` is the previous page's `next`.
   */
  async verifyTimeTrials(after: string | null, limit: number): Promise<TimeTrialVerifyPage> {
    const from = after === null ? 0 : Number(after);
    if (!Number.isInteger(from) || from < 0) {
      throw new ToolFailure(
        'invalid_arguments',
        'after must be a cursor returned by a previous page.',
      );
    }
    const size = Math.max(1, Math.min(1000, Math.floor(limit)));
    const rows = this.db
      .prepare('SELECT * FROM time_trials WHERE id > ? ORDER BY id LIMIT ?')
      .all(from, size + 1) as unknown as StoredTimeTrialRow[];
    const page = rows.slice(0, size);
    const results = await Promise.all(page.map((r) => this.verifyTimeTrial(r)));
    const last = page[page.length - 1];
    return { results, next: rows.length > size && last ? String(last.id) : null };
  }

  private async verifyTimeTrial(row: StoredTimeTrialRow): Promise<TimeTrialVerifyResult> {
    const out: TimeTrialVerifyResult = {
      id: String(row.id),
      entry_id: row.entry_id,
      track_id: row.track_id,
      laps: row.laps,
      seed: row.seed,
      match: false,
      differences: [],
    };
    const diff = out.differences;
    const rec = this.entries.get(row.entry_id);
    if (!rec) diff.push('its entry is not in the garage (removed or quarantined)');
    else if (rec.hash !== row.content_hash) diff.push('it was run on different entry content');
    let track: Track | undefined;
    try {
      track = JSON.parse(row.track_json) as Track;
      if (sha256Hex(canonicalJson(track)) !== row.track_hash)
        diff.push('the stored track does not match its hash');
    } catch {
      diff.push('the stored track is not valid JSON');
    }
    if (row.ruleset !== this.ruleset.id) diff.push(`it was run under ruleset ${row.ruleset}`);
    else if (row.ruleset_hash !== this.rulesetHash) {
      diff.push(`it was run under different contents of ruleset ${row.ruleset}`);
    }
    if (row.sim_version !== this.simVersion)
      diff.push(`it was run on simulator ${row.sim_version}`);
    if (diff.length > 0 || !rec || !track) return out;
    let telemetry: Telemetry;
    try {
      telemetry = (
        await this.track(
          this.pool.runTimeTrial(
            {
              design: rec.entry.design,
              ruleset: this.ruleset,
              track,
              laps: row.laps,
              seed: row.seed,
              car_id: row.entry_id,
              name: row.car_name,
            },
            { priority: 'background' },
          ),
        )
      ).telemetry;
    } catch (err) {
      diff.push(`re-simulating failed: ${errorMessage(err)}`);
      return out;
    }
    if (telemetry.status !== row.status)
      diff.push(`status: stored ${row.status}, recomputed ${telemetry.status}`);
    if (telemetry.total_time_s !== row.total_time_s) {
      diff.push(`total_time_s: stored ${row.total_time_s}, recomputed ${telemetry.total_time_s}`);
    }
    if ((telemetry.best_lap_s ?? null) !== row.best_lap_s) {
      diff.push(`best_lap_s: stored ${row.best_lap_s}, recomputed ${telemetry.best_lap_s ?? null}`);
    }
    if (
      canonicalJson(telemetry.corners) !== canonicalJson(JSON.parse(row.corners_json) as unknown)
    ) {
      diff.push('corner times differ from the re-simulation');
    }
    if (telemetry.replay_hash !== row.replay_hash) {
      diff.push(`replay_hash: stored ${row.replay_hash}, recomputed ${telemetry.replay_hash}`);
    }
    out.match = diff.length === 0;
    return out;
  }

  // -------------------------------------------------------------------------
  // Gauntlet
  // -------------------------------------------------------------------------

  /** The gauntlet schedule for an entry against the current active garage and public tracks. */
  gauntletPlan(entryId: string): ScheduledRace[] {
    const trackIds = this.tracks.publicTracks().map((t) => t.track.id);
    return gauntletSchedule(entryId, this.activeEntryIds(), trackIds, this.gauntletParams);
  }

  /** Starts a gauntlet job in the background and returns it (status queued). */
  startGauntlet(entryId: unknown): GauntletJob {
    if (typeof entryId !== 'string') {
      throw new ToolFailure('invalid_arguments', 'entry_id must be a string.');
    }
    this.getEntryFile(entryId);
    if (this.isArchived(entryId)) {
      throw new ToolFailure('forbidden', `Entry "${entryId}" is archived; unarchive it first.`);
    }
    if (this.activeEntryIds().length < 2) {
      throw new ToolFailure(
        'forbidden',
        'The gauntlet needs at least one other active entry in the garage.',
      );
    }
    if (this.tracks.publicTracks().length === 0) {
      throw new ToolFailure('forbidden', 'The gauntlet needs at least one public track.');
    }
    const schedule = this.gauntletPlan(entryId);
    const id = newId('job');
    this.db
      .prepare(
        `INSERT INTO gauntlet_jobs (id, entry_id, created_at, status, done, total, race_ids_json)
         VALUES (?, ?, ?, 'queued', 0, ?, '[]')`,
      )
      .run(id, entryId, new Date().toISOString(), schedule.length);
    const promise = this.runGauntlet(id, entryId, schedule);
    this.jobs.set(id, promise);
    void promise.finally(() => this.jobs.delete(id));
    return this.getGauntlet(id);
  }

  /**
   * Simulates the scheduled races through the pool as background work, at most
   * GAUNTLET_WINDOW at a time so other background work (a new entry's time
   * trials, another gauntlet) is interleaved rather than queued behind the
   * whole schedule, and records them strictly in schedule order, so storage
   * order and progress never depend on which race finished first.
   */
  private async runGauntlet(
    id: string,
    entryId: string,
    schedule: ScheduledRace[],
  ): Promise<GauntletJob> {
    const raceIds: string[] = [];
    let prepared: PreparedRace[];
    try {
      prepared = schedule.map((race) => {
        const lt = this.tracks.get(race.track_id, { heldOut: false });
        if (!lt) throw new Error(`track ${race.track_id} is gone`);
        return this.prepareRace(race.entry_ids, lt, { ...race, reuse: true });
      });
    } catch (err) {
      return this.failGauntlet(id, entryId, schedule.length, raceIds, errorMessage(err));
    }
    const outputs: Promise<RaceOutput | undefined>[] = [];
    const launch = (upTo: number): void => {
      while (outputs.length < Math.min(upTo, prepared.length) && !this.closed) {
        const pr = prepared[outputs.length] as PreparedRace;
        outputs.push(
          pr.existing
            ? Promise.resolve(undefined)
            : this.pool.runRace(pr.request, {
                replayPath: this.raceReplayPath(pr.id),
                priority: 'background',
              }),
        );
      }
    };
    // Results that are never recorded must not leave replay files or unhandled rejections behind.
    const discard = (from: number): void => {
      prepared.slice(from, outputs.length).forEach((pr, k) => {
        void (outputs[from + k] as Promise<unknown>).then(
          () => {
            if (!pr.existing) rmSync(this.raceReplayPath(pr.id), { force: true });
          },
          () => undefined,
        );
      });
    };
    for (let i = 0; i < prepared.length; i++) {
      const pr = prepared[i] as PreparedRace;
      let output: RaceOutput | undefined;
      try {
        launch(i + GAUNTLET_WINDOW);
        if (i >= outputs.length) throw new Error('The server stopped before the job finished.');
        output = await outputs[i];
        if (this.closed) throw new Error('The server stopped before the job finished.');
        for (const car of pr.request.cars) {
          if (!this.entries.has(car.car_id) || this.isArchived(car.car_id)) {
            throw new Error(`entry ${car.car_id} left the garage during the gauntlet`);
          }
        }
      } catch (err) {
        if (!pr.existing) rmSync(this.raceReplayPath(pr.id), { force: true });
        discard(i + 1);
        return this.failGauntlet(id, entryId, schedule.length, raceIds, errorMessage(err));
      }
      const detail = pr.existing
        ? this.raceDetailFromRow(pr.existing)
        : this.recordRace(pr, output as RaceOutput, { source: 'gauntlet', jobId: id });
      raceIds.push(detail.race.id);
      this.db
        .prepare(
          "UPDATE gauntlet_jobs SET status = 'running', done = ?, race_ids_json = ? WHERE id = ?",
        )
        .run(raceIds.length, JSON.stringify(raceIds), id);
      this.events.emit({
        type: 'gauntlet_progress',
        job_id: id,
        entry_id: entryId,
        done: raceIds.length,
        total: schedule.length,
      });
    }
    const summary = this.gauntletSummary(entryId, raceIds);
    this.db
      .prepare("UPDATE gauntlet_jobs SET status = 'done', summary_json = ? WHERE id = ?")
      .run(JSON.stringify(summary), id);
    const job = this.getGauntlet(id);
    this.events.emit({ type: 'gauntlet_finished', job });
    this.standingsChanged();
    return job;
  }

  private failGauntlet(
    id: string,
    entryId: string,
    total: number,
    raceIds: string[],
    message: string,
  ): GauntletJob {
    if (this.closed) {
      return {
        job_id: id,
        entry_id: entryId,
        status: 'failed',
        done: raceIds.length,
        total,
        race_ids: raceIds,
        error: message,
      };
    }
    this.db
      .prepare("UPDATE gauntlet_jobs SET status = 'failed', error = ? WHERE id = ?")
      .run(message, id);
    const job = this.getGauntlet(id);
    this.events.emit({ type: 'gauntlet_finished', job });
    return job;
  }

  /** Resolves when the job finishes (immediately if it already has). */
  async waitForGauntlet(id: string): Promise<GauntletJob> {
    const running = this.jobs.get(id);
    if (running) return running;
    return this.getGauntlet(id);
  }

  /** Resolves when every running gauntlet job has finished. */
  async idle(): Promise<void> {
    await Promise.allSettled([...this.jobs.values()]);
  }

  getGauntlet(id: string): GauntletJob {
    const row = this.db.prepare('SELECT * FROM gauntlet_jobs WHERE id = ?').get(id) as
      JobRow | undefined;
    if (!row) throw new ToolFailure('not_found', `No gauntlet job "${id}".`);
    const job: GauntletJob = {
      job_id: row.id,
      entry_id: row.entry_id,
      status: row.status as GauntletJob['status'],
      done: row.done,
      total: row.total,
      race_ids: JSON.parse(row.race_ids_json) as string[],
    };
    if (row.error) job.error = row.error;
    if (row.summary_json) job.summary = JSON.parse(row.summary_json) as GauntletSummary;
    return job;
  }

  private gauntletSummary(entryId: string, raceIds: string[]): GauntletSummary {
    let wins = 0;
    let positions = 0;
    for (const rid of raceIds) {
      const { result } = this.getRace(rid);
      const row = result.classification.find((c) => c.car_id === entryId);
      if (!row) continue;
      positions += row.position;
      if (row.position === 1) wins++;
    }
    const ratings = this.ratings();
    const ranked = [...ratings].sort((a, b) => b[1].rating - a[1].rating || cmp(a[0], b[0]));
    const rank = ranked.findIndex(([rid]) => rid === entryId);
    return {
      entry_id: entryId,
      races: raceIds.length,
      wins,
      average_position: raceIds.length ? Math.round((positions / raceIds.length) * 100) / 100 : 0,
      race_rating: ratings.get(entryId)?.rating ?? null,
      rating_rank: rank >= 0 ? rank + 1 : null,
    };
  }
}

interface AgentKeyRow {
  id: string;
  label: string | null;
  created_at: string;
  last_used_at: string | null;
  revoked_at: string | null;
}

function toAgentKeySummary(row: AgentKeyRow): AgentKeySummary {
  const out: AgentKeySummary = {
    id: row.id,
    created_at: row.created_at,
    last_used_at: row.last_used_at,
    revoked_at: row.revoked_at,
  };
  if (row.label !== null) out.label = row.label;
  return out;
}

function timeTrialKey(
  id: string,
  hash: string,
  lt: LoadedTrack,
  laps: number,
  seed: number,
): string {
  return [id, hash, lt.track.id, lt.hash, laps, seed].join('|');
}

function toRunTokenSummary(row: RunTokenRow): RunTokenSummary {
  const out: RunTokenSummary = {
    id: row.id,
    created_at: row.created_at,
    used_at: row.used_at,
    session_id: row.session_id,
  };
  if (row.model !== null) out.model = row.model;
  if (row.harness !== null) out.harness = row.harness;
  if (row.harness_version !== null) out.harness_version = row.harness_version;
  if (row.note !== null) out.note = row.note;
  if (row.briefing_seed !== null) out.briefing_seed = row.briefing_seed;
  return out;
}

/** A track's protocol score: total time if finished, otherwise the full time limit. */
export function scoredTime(
  run: { status: 'finished' | 'dnf'; total_time_s: number },
  laps: number,
  dnfSecondsPerLap: number,
): number {
  return run.status === 'finished' ? run.total_time_s : laps * dnfSecondsPerLap;
}
