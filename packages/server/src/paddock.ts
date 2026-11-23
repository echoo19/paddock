/**
 * The Paddock core: garage, races, gauntlet, scoring, and standings over one
 * data directory. The agent tools (tools.ts), the HTTP API, MCP, and the CLI
 * all go through this class. It is the only place results are computed.
 */
import {
  PADDOCK_STANDARD_V1,
  parse,
  validateAs,
  formatIssues,
  SimError,
  type Entry,
  type EntryDetail,
  type EntryStats,
  type EntrySummary,
  type GauntletJob,
  type GauntletSummary,
  type ImportEntryResult,
  type RaceCar,
  type RaceCarSummary,
  type RaceDetail,
  type RaceRequest,
  type RaceResult,
  type RaceSource,
  type RaceSummary,
  type Replay,
  type Ruleset,
  type SimEngine,
  type Standings,
  type StandingRow,
  type StandingsBaseline,
  type Telemetry,
  type TelemetryCorner,
  type TrackBest,
  type TrackTime,
  type VerifyResult,
} from '@paddock/shared';
import { existsSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { getMeta, openDb, setMeta, transaction, type Db } from './db.js';
import { ToolFailure } from './errors.js';
import { EventBus } from './events.js';
import {
  DEFAULT_GAUNTLET_PARAMS,
  gauntletSchedule,
  seededGrid,
  type GauntletParams,
} from './gauntlet.js';
import { computeRatings, type EntryRating, type RatedRace } from './ratings.js';
import { TrackCatalog, type LoadedTrack, type Logger } from './tracks.js';
import {
  canonicalJson,
  ensureDir,
  errorMessage,
  newId,
  randomU32,
  readJsonGz,
  sha256Hex,
  writeFileAtomic,
  writeJsonGz,
} from './util.js';

export interface PaddockOptions {
  dataDir: string;
  tracksDir: string;
  rulesetPath: string;
  /** Directory of baseline entry files, or null for none. */
  baselinesDir: string | null;
  sim: SimEngine;
  /** Label for /api/health, e.g. "wasm" or "stub". */
  simBackend: string;
  log?: Logger;
  /** Load baselines and create the sample race on open. Default true. */
  firstRun?: boolean;
  /** Override the protocol's gauntlet parameters (tests use smaller schedules). */
  gauntlet?: Partial<GauntletParams>;
}

interface EntryRow {
  id: string;
  archived: number;
  content_hash: string;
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

export interface TimeTrialOutcome {
  status: 'finished' | 'dnf';
  total_time_s: number;
  best_lap_s: number | null;
  corners: TelemetryCorner[];
}

const RACE_LAPS_MAX = 50;
const DEFAULT_RACE_LAPS = 3;
const ENTRIES_DIR = 'entries';

export const PADDOCK_VERSION = '0.1.0';

function cmp(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export class Paddock {
  readonly db: Db;
  readonly sim: SimEngine;
  readonly simVersion: string;
  readonly simBackend: string;
  readonly ruleset: Ruleset;
  readonly tracks: TrackCatalog;
  readonly events = new EventBus();
  readonly dataDir: string;
  readonly log: Logger;
  readonly gauntletParams: GauntletParams;

  private readonly entries = new Map<string, Entry>();
  private ratingsCache: Map<string, EntryRating> | undefined;
  private readonly jobs = new Map<string, Promise<GauntletJob>>();
  private closed = false;
  private warming = false;

  static open(options: PaddockOptions): Paddock {
    return new Paddock(options);
  }

  private constructor(options: PaddockOptions) {
    this.log = options.log ?? ((m) => process.stderr.write(`[paddock] ${m}\n`));
    this.dataDir = options.dataDir;
    this.sim = options.sim;
    this.simVersion = options.sim.version();
    this.simBackend = options.simBackend;
    this.gauntletParams = { ...DEFAULT_GAUNTLET_PARAMS, ...options.gauntlet };
    this.ruleset = parse('ruleset', JSON.parse(readFileSync(options.rulesetPath, 'utf8')));
    if (this.ruleset.id !== PADDOCK_STANDARD_V1.ruleset) {
      this.log(
        `Ruleset ${this.ruleset.id} is not the protocol ruleset ${PADDOCK_STANDARD_V1.ruleset}.`,
      );
    }
    ensureDir(this.dataDir);
    ensureDir(join(this.dataDir, ENTRIES_DIR));
    ensureDir(join(this.dataDir, 'replays', 'races'));
    ensureDir(join(this.dataDir, 'replays', 'test-runs'));
    ensureDir(join(this.dataDir, 'telemetry'));
    this.db = openDb(join(this.dataDir, 'paddock.db'));
    this.tracks = new TrackCatalog(
      this.sim,
      options.tracksDir,
      PADDOCK_STANDARD_V1.held_out_seeds,
      this.log,
    );
    this.reconcileEntries();
    this.db
      .prepare(
        "UPDATE gauntlet_jobs SET status = 'failed', error = 'The server stopped before the job finished.' WHERE status IN ('queued', 'running')",
      )
      .run();
    if (options.firstRun !== false) {
      this.loadBaselines(options.baselinesDir);
      this.ensureSampleRace();
    }
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.db.close();
  }

  get isClosed(): boolean {
    return this.closed;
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
  // Garage
  // -------------------------------------------------------------------------

  private reconcileEntries(): void {
    const dir = join(this.dataDir, ENTRIES_DIR);
    const onDisk = new Set<string>();
    for (const file of readdirSync(dir)
      .filter((f) => f.endsWith('.json'))
      .sort()) {
      const path = join(dir, file);
      try {
        const entry = parse('entry', JSON.parse(readFileSync(path, 'utf8')));
        if (`${entry.id}.json` !== file) {
          throw new Error(`file name does not match entry id "${entry.id}"`);
        }
        const hash = sha256Hex(canonicalJson(entry));
        const row = this.db
          .prepare('SELECT id, content_hash FROM entries WHERE id = ?')
          .get(entry.id) as EntryRow | undefined;
        if (!row) {
          this.insertEntryRow(entry, hash);
        } else if (row.content_hash !== hash) {
          this.log(`Entry file ${path} changed on disk; reindexing it.`);
          this.db
            .prepare('UPDATE entries SET content_hash = ?, name = ? WHERE id = ?')
            .run(hash, entry.name, entry.id);
        }
        this.entries.set(entry.id, entry);
        onDisk.add(entry.id);
      } catch (err) {
        this.log(`Ignoring entry file ${path}: ${errorMessage(err)}`);
      }
    }
    const rows = this.db.prepare('SELECT id FROM entries').all() as unknown as { id: string }[];
    for (const { id } of rows) {
      if (!onDisk.has(id)) {
        this.log(`Entry ${id} has no file any more; removing it from the index.`);
        this.db.prepare('DELETE FROM entries WHERE id = ?').run(id);
      }
    }
  }

  private insertEntryRow(entry: Entry, hash: string): void {
    this.db
      .prepare(
        `INSERT INTO entries (id, name, kind, baseline, mode, submitted_at, content_hash, archived, added_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?)`,
      )
      .run(
        entry.id,
        entry.name,
        entry.kind,
        entry.baseline ?? null,
        entry.mode,
        entry.submitted_at,
        hash,
        new Date().toISOString(),
      );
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
        const id = typeof raw.id === 'string' ? raw.id : undefined;
        if (id && loaded.has(id)) continue;
        const marked = { ...raw, kind: 'baseline' };
        const { entry } = this.importEntry(marked, { quiet: true });
        loaded.add(entry.id);
        changed = true;
      } catch (err) {
        this.log(`Skipping baseline ${path}: ${errorMessage(err)}`);
      }
    }
    if (changed) setMeta(this.db, 'baselines_loaded', JSON.stringify([...loaded].sort()));
  }

  private ensureSampleRace(): void {
    if (getMeta(this.db, 'sample_race_id')) return;
    const active = this.activeEntryIds();
    const track = this.tracks.publicTracks()[0];
    if (active.length < 2 || !track) return;
    const baselines = active.filter((id) => this.entries.get(id)?.kind === 'baseline');
    const pool = baselines.length >= 2 ? baselines : active;
    const field = pool.slice(0, 8);
    try {
      const seed = PADDOCK_STANDARD_V1.time_trial.seed;
      const detail = this.runRace(seededGrid(field, seed), track, {
        laps: DEFAULT_RACE_LAPS,
        seed,
        contact: true,
        source: 'sample',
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

  getEntryFile(id: string): Entry {
    const entry = this.entries.get(id);
    if (!entry) throw new ToolFailure('not_found', `No entry "${id}" in the garage.`);
    return entry;
  }

  isArchived(id: string): boolean {
    const row = this.db.prepare('SELECT archived FROM entries WHERE id = ?').get(id) as
      { archived: number } | undefined;
    return row?.archived === 1;
  }

  /** Ids of entries that are in the garage and not archived, sorted. */
  activeEntryIds(): string[] {
    const rows = this.db
      .prepare('SELECT id FROM entries WHERE archived = 0 ORDER BY id')
      .all() as unknown as { id: string }[];
    return rows.map((r) => r.id).filter((id) => this.entries.has(id));
  }

  listEntries(opts: { includeArchived?: boolean } = {}): EntrySummary[] {
    const rows = this.db
      .prepare('SELECT id, archived FROM entries ORDER BY submitted_at, id')
      .all() as unknown as EntryRow[];
    const out: EntrySummary[] = [];
    for (const row of rows) {
      if (row.archived && !opts.includeArchived) continue;
      const entry = this.entries.get(row.id);
      if (entry) out.push(this.summarize(entry, row.archived === 1));
    }
    return out;
  }

  getEntry(id: string): EntryDetail {
    const entry = this.getEntryFile(id);
    const archived = this.isArchived(id);
    return { entry, stats: this.entryStats(entry), archived };
  }

  summarize(entry: Entry, archived = this.isArchived(entry.id)): EntrySummary {
    const summary: EntrySummary = {
      id: entry.id,
      name: entry.name,
      kind: entry.kind,
      agent: entry.agent,
      mode: entry.mode,
      design: entry.design,
      submitted_at: entry.submitted_at,
      archived,
      stats: this.entryStats(entry),
    };
    if (entry.baseline) summary.baseline = entry.baseline;
    return summary;
  }

  entryStats(entry: Entry, opts: { compute?: boolean } = {}): EntryStats {
    const hash = this.contentHash(entry);
    const tt = PADDOCK_STANDARD_V1.time_trial;
    const compute = opts.compute ?? false;
    const best_laps: TrackBest[] = [];
    for (const lt of this.tracks.publicTracks()) {
      const r = this.timeTrial(entry, hash, lt, tt.laps, tt.seed, compute);
      if (r) best_laps.push({ track_id: lt.track.id, status: r.status, best_lap_s: r.best_lap_s });
    }
    const score = this.timeTrialScore(entry, compute);
    const rating = this.ratings().get(entry.id);
    return {
      best_laps,
      time_trial_score_s: score ? score.total : null,
      race_rating: rating ? rating.rating : null,
      rated_races: rating ? rating.rated_races : 0,
      test_runs_used: entry.test_runs_used ?? null,
    };
  }

  contentHash(entry: Entry): string {
    const row = this.db.prepare('SELECT content_hash FROM entries WHERE id = ?').get(entry.id) as
      { content_hash: string } | undefined;
    return row?.content_hash ?? sha256Hex(canonicalJson(entry));
  }

  /**
   * Adds an entry file to the garage. Refuses schema-invalid files, other
   * rulesets, designs the simulator rejects, and an existing id with different
   * content. An identical file is a no-op.
   */
  importEntry(value: unknown, opts: { quiet?: boolean } = {}): ImportEntryResult {
    const parsed = validateAs('entry', value);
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
    const hash = sha256Hex(canonicalJson(entry));
    const existing = this.db
      .prepare('SELECT id, content_hash, archived FROM entries WHERE id = ?')
      .get(entry.id) as EntryRow | undefined;
    if (existing) {
      if (existing.content_hash === hash) {
        return { entry: this.getEntryFile(entry.id), created: false };
      }
      throw new ToolFailure(
        'conflict',
        `An entry with id "${entry.id}" already exists with different content. Entries are frozen; ` +
          `a changed design is a new entry with a new id.`,
      );
    }
    const validation = this.sim.validateDesign(entry.design, this.ruleset);
    if (!validation.valid) {
      throw new ToolFailure(
        'invalid_design',
        `Entry ${entry.id} has a design that fails validation: ${validation.errors[0]?.message ?? ''}`,
        validation,
      );
    }
    this.writeEntry(entry, hash);
    if (!opts.quiet) {
      this.events.emit({ type: 'entry_imported', entry: this.summarize(entry, false) });
      this.events.emit({ type: 'standings_changed' });
    }
    return { entry, created: true };
  }

  /** Writes a new entry file and indexes it. Never overwrites. */
  writeEntry(entry: Entry, hash = sha256Hex(canonicalJson(entry))): void {
    if (this.entries.has(entry.id) || existsSync(this.entryPath(entry.id))) {
      throw new ToolFailure('conflict', `Entry "${entry.id}" already exists.`);
    }
    parse('entry', entry);
    writeFileAtomic(this.entryPath(entry.id), `${JSON.stringify(entry, null, 2)}\n`);
    this.insertEntryRow(entry, hash);
    this.entries.set(entry.id, entry);
    this.invalidateRatings();
  }

  removeEntry(id: string): void {
    this.getEntryFile(id);
    rmSync(this.entryPath(id), { force: true });
    transaction(this.db, () => {
      this.db.prepare('DELETE FROM entries WHERE id = ?').run(id);
      this.db.prepare('DELETE FROM time_trials WHERE entry_id = ?').run(id);
      this.db.prepare('DELETE FROM ratings WHERE entry_id = ?').run(id);
    });
    this.entries.delete(id);
    this.invalidateRatings();
    this.events.emit({ type: 'entry_removed', entry_id: id });
    this.events.emit({ type: 'standings_changed' });
  }

  archiveEntry(id: string, archived: boolean): { entry_id: string; archived: boolean } {
    this.getEntryFile(id);
    this.db.prepare('UPDATE entries SET archived = ? WHERE id = ?').run(archived ? 1 : 0, id);
    this.invalidateRatings();
    this.events.emit({ type: 'entry_archived', entry_id: id, archived });
    this.events.emit({ type: 'standings_changed' });
    return { entry_id: id, archived };
  }

  // -------------------------------------------------------------------------
  // Time trials and standings
  // -------------------------------------------------------------------------

  /** A cached single-car run. Computes and stores it when `compute` is set. */
  timeTrial(
    entry: Entry,
    hash: string,
    lt: LoadedTrack,
    laps: number,
    seed: number,
    compute: boolean,
  ): TimeTrialOutcome | undefined {
    const key = [entry.id, hash, lt.track.id, lt.hash, laps, seed, this.simVersion] as const;
    const row = this.db
      .prepare(
        `SELECT status, total_time_s, best_lap_s, corners_json FROM time_trials
         WHERE entry_id = ? AND content_hash = ? AND track_id = ? AND track_hash = ? AND laps = ? AND seed = ? AND sim_version = ?`,
      )
      .get(...key) as TimeTrialRow | undefined;
    if (row) {
      return {
        status: row.status as 'finished' | 'dnf',
        total_time_s: row.total_time_s,
        best_lap_s: row.best_lap_s,
        corners: JSON.parse(row.corners_json) as TelemetryCorner[],
      };
    }
    if (!compute) return undefined;
    const { telemetry } = this.sim.runTimeTrial({
      design: entry.design,
      ruleset: this.ruleset,
      track: lt.track,
      laps,
      seed,
      record_replay: false,
      car_id: entry.id,
      name: entry.name,
    });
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
           (entry_id, content_hash, track_id, track_hash, laps, seed, sim_version, status, total_time_s, best_lap_s, corners_json)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          ...key,
          outcome.status,
          outcome.total_time_s,
          outcome.best_lap_s,
          JSON.stringify(outcome.corners),
        );
    }
    return outcome;
  }

  /** Per-track protocol times and their sum; undefined if anything is missing. */
  timeTrialScore(
    entry: Entry,
    compute: boolean,
  ): { total: number; tracks: TrackTime[] } | undefined {
    const tt = PADDOCK_STANDARD_V1.time_trial;
    const tracks = this.tracks.protocolTracks();
    if (tracks.length === 0) return undefined;
    const hash = this.contentHash(entry);
    const out: TrackTime[] = [];
    for (const lt of tracks) {
      let r: TimeTrialOutcome | undefined;
      try {
        r = this.timeTrial(entry, hash, lt, tt.laps, tt.seed, compute);
      } catch (err) {
        if (compute)
          this.log(`Time trial for ${entry.id} on ${lt.track.id} failed: ${errorMessage(err)}`);
        return undefined;
      }
      if (!r) return undefined;
      out.push({
        track_id: lt.track.id,
        held_out: lt.heldOut,
        status: r.status,
        total_time_s: r.total_time_s,
        scored_time_s: scoredTime(r, tt.laps, tt.dnf_seconds_per_lap),
        best_lap_s: r.best_lap_s,
      });
    }
    const total = Math.round(out.reduce((s, t) => s + t.scored_time_s, 0) * 1000) / 1000;
    return { total, tracks: out };
  }

  private invalidateRatings(): void {
    this.ratingsCache = undefined;
  }

  /** Current race ratings among active entries (cached until races or entries change). */
  ratings(): Map<string, EntryRating> {
    if (this.ratingsCache) return this.ratingsCache;
    const rows = this.db
      .prepare('SELECT result_json FROM races WHERE sim_version = ? AND ruleset = ?')
      .all(this.simVersion, this.ruleset.id) as unknown as { result_json: string }[];
    const races: RatedRace[] = rows.map((r) => {
      const result = JSON.parse(r.result_json) as RaceResult;
      return {
        result_hash: result.result_hash,
        order: result.classification.map((c) => c.car_id),
      };
    });
    const ratings = computeRatings(races, new Set(this.activeEntryIds()));
    if (!this.closed) {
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
    }
    this.ratingsCache = ratings;
    return ratings;
  }

  standings(): Standings {
    const ratings = this.ratings();
    const active = this.activeEntryIds()
      .map((id) => this.entries.get(id))
      .filter((e): e is Entry => e !== undefined);
    const scored = active.map((entry) => ({ entry, score: this.timeTrialScore(entry, true) }));

    const baselines: Standings['baselines'] = {};
    for (const { entry, score } of scored) {
      if (entry.kind !== 'baseline' || !entry.baseline || baselines[entry.baseline]) continue;
      const b: StandingsBaseline = {
        entry_id: entry.id,
        name: entry.name,
        time_trial_score_s: score ? score.total : null,
      };
      baselines[entry.baseline] = b;
    }
    const zero = baselines[PADDOCK_STANDARD_V1.gap_closed.zero]?.time_trial_score_s ?? null;
    const hundred = baselines[PADDOCK_STANDARD_V1.gap_closed.hundred]?.time_trial_score_s ?? null;

    const rows: StandingRow[] = scored.map(({ entry, score }) => {
      const rating = ratings.get(entry.id);
      let gap: number | null = null;
      if (score && zero !== null && hundred !== null && zero !== hundred) {
        gap = Math.round(((zero - score.total) / (zero - hundred)) * 100 * 100) / 100;
      }
      return {
        rank: 0,
        entry: this.summarize(entry, false),
        time_trial_score_s: score ? score.total : null,
        tracks: score ? score.tracks : [],
        race_rating: rating ? rating.rating : null,
        rated_races: rating ? rating.rated_races : 0,
        gap_closed_pct: gap,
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
    return {
      protocol: {
        id: PADDOCK_STANDARD_V1.id,
        ruleset: this.ruleset.id,
        sim_version: this.simVersion,
        tracks: this.tracks.protocolTracks().map((lt) => ({
          id: lt.track.id,
          name: lt.track.name,
          held_out: lt.heldOut,
        })),
      },
      rows,
      baselines,
    };
  }

  /**
   * Computes missing protocol time trials in the background, one per tick, then
   * announces new standings. Safe to call repeatedly.
   */
  warmCaches(): void {
    if (this.warming || this.closed) return;
    this.warming = true;
    const tt = PADDOCK_STANDARD_V1.time_trial;
    const work: (() => boolean)[] = [];
    for (const id of this.activeEntryIds()) {
      const entry = this.entries.get(id);
      if (!entry) continue;
      const hash = this.contentHash(entry);
      for (const lt of this.tracks.protocolTracks()) {
        work.push(() => {
          if (this.closed || !this.entries.has(id)) return false;
          if (this.timeTrial(entry, hash, lt, tt.laps, tt.seed, false)) return false;
          try {
            this.timeTrial(entry, hash, lt, tt.laps, tt.seed, true);
            return true;
          } catch (err) {
            this.log(`Time trial for ${id} on ${lt.track.id} failed: ${errorMessage(err)}`);
            return false;
          }
        });
      }
    }
    let computed = false;
    const step = (): void => {
      const job = work.shift();
      if (!job || this.closed) {
        this.warming = false;
        if (computed && !this.closed) this.events.emit({ type: 'standings_changed' });
        return;
      }
      if (job()) computed = true;
      setImmediate(step);
    };
    setImmediate(step);
  }

  /** The reference baseline entry, if the garage has an active one. */
  referenceEntry(): Entry | undefined {
    for (const id of this.activeEntryIds()) {
      const e = this.entries.get(id);
      if (e?.kind === 'baseline' && e.baseline === 'reference') return e;
    }
    return undefined;
  }

  /**
   * Fills time_lost_s per corner and `reference` from the reference baseline's
   * cached run on the same track with the same laps. Leaves them out when there
   * is no reference entry or it set no lap.
   */
  addReference(telemetry: Telemetry, lt: LoadedTrack, laps: number): Telemetry {
    const ref = this.referenceEntry();
    if (!ref) return telemetry;
    let run: TimeTrialOutcome | undefined;
    try {
      run = this.timeTrial(
        ref,
        this.contentHash(ref),
        lt,
        laps,
        PADDOCK_STANDARD_V1.time_trial.seed,
        true,
      );
    } catch (err) {
      this.log(`Reference run on ${lt.track.id} failed: ${errorMessage(err)}`);
      return telemetry;
    }
    if (!run || run.best_lap_s === null) return telemetry;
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
  startRace(
    args: Record<string, unknown>,
    opts: { source: RaceSource; heldOutVisible: boolean },
  ): RaceDetail {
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
    return this.runRace(seededGrid(ids, seed), lt, {
      laps,
      seed,
      contact,
      source: opts.source,
    });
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

  /** Runs and stores a race with the grid exactly as given. */
  runRace(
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
    },
  ): RaceDetail {
    const cars: RaceCar[] = grid.map((id) => {
      const entry = this.getEntryFile(id);
      return {
        car_id: entry.id,
        name: entry.name,
        design: entry.design,
        model: entry.agent.model,
        harness: entry.agent.harness,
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
    if (opts.reuse) {
      const existing = this.db
        .prepare(
          'SELECT * FROM races WHERE request_hash = ? AND sim_version = ? ORDER BY created_at, id LIMIT 1',
        )
        .get(requestHash, this.simVersion) as RaceRow | undefined;
      if (existing) return this.raceDetailFromRow(existing);
    }
    const { result, replay } = this.sim.runRace({ ...request, record_replay: true });
    const id = newId('race');
    if (replay) writeJsonGz(this.raceReplayPath(id), replay);
    const carSummaries: Omit<RaceCarSummary, 'in_garage'>[] = cars.map((c) => ({
      car_id: c.car_id,
      entry_id: c.car_id,
      name: c.name,
      ...(c.model !== undefined ? { model: c.model } : {}),
      ...(c.harness !== undefined ? { harness: c.harness } : {}),
    }));
    const createdAt = new Date().toISOString();
    transaction(this.db, () => {
      this.db
        .prepare(
          `INSERT INTO races (id, created_at, source, job_id, track_id, track_name, laps, seed, contact, sim_version,
             ruleset, cars_json, request_hash, request_json, result_json, result_hash)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          id,
          createdAt,
          opts.source,
          opts.jobId ?? null,
          lt.track.id,
          lt.track.name,
          opts.laps,
          opts.seed,
          opts.contact ? 1 : 0,
          this.simVersion,
          this.ruleset.id,
          JSON.stringify(carSummaries),
          requestHash,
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
    const detail = this.raceDetailFromRow(row);
    if (!opts.quiet) {
      this.events.emit({ type: 'race_finished', race: detail.race });
      this.events.emit({ type: 'standings_changed' });
    }
    return detail;
  }

  private raceSummaryFromRow(row: RaceRow, result: RaceResult): RaceSummary {
    const cars = (JSON.parse(row.cars_json) as Omit<RaceCarSummary, 'in_garage'>[]).map((c) => ({
      ...c,
      in_garage: this.entries.has(c.entry_id),
    }));
    const winnerId = result.classification[0]?.car_id;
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
      .prepare('SELECT * FROM races ORDER BY created_at DESC, id DESC LIMIT ?')
      .all(limit) as unknown as RaceRow[];
    return rows.map((r) => this.raceDetailFromRow(r).race);
  }

  allRaceIds(): string[] {
    const rows = this.db
      .prepare('SELECT id FROM races ORDER BY created_at, id')
      .all() as unknown as { id: string }[];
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

  /** Re-simulates a stored race from its stored request and compares result hashes. */
  verifyRace(id: string): VerifyResult {
    const row = this.db
      .prepare('SELECT request_json, result_hash, sim_version FROM races WHERE id = ?')
      .get(id) as { request_json: string; result_hash: string; sim_version: string } | undefined;
    if (!row) throw new ToolFailure('not_found', `No race "${id}".`);
    const request = JSON.parse(row.request_json) as RaceRequest;
    let recomputed: string;
    try {
      recomputed = this.sim.runRace({ ...request, record_replay: false }).result.result_hash;
    } catch (err) {
      if (err instanceof SimError) {
        throw new ToolFailure(
          'sim_error',
          `Re-simulating race ${id} failed (${err.code}): ${err.message}`,
        );
      }
      throw err;
    }
    return {
      race_id: id,
      match: recomputed === row.result_hash,
      stored_hash: row.result_hash,
      recomputed_hash: recomputed,
      sim_version: this.simVersion,
      stored_sim_version: row.sim_version,
    };
  }

  // -------------------------------------------------------------------------
  // Gauntlet
  // -------------------------------------------------------------------------

  /** Starts a gauntlet job in the background and returns it (status queued). */
  startGauntlet(entryId: unknown): GauntletJob {
    if (typeof entryId !== 'string') {
      throw new ToolFailure('invalid_arguments', 'entry_id must be a string.');
    }
    this.getEntryFile(entryId);
    if (this.isArchived(entryId)) {
      throw new ToolFailure('forbidden', `Entry "${entryId}" is archived; unarchive it first.`);
    }
    const active = this.activeEntryIds();
    if (active.length < 2) {
      throw new ToolFailure(
        'forbidden',
        'The gauntlet needs at least one other active entry in the garage.',
      );
    }
    const trackIds = this.tracks.publicTracks().map((t) => t.track.id);
    if (trackIds.length === 0) {
      throw new ToolFailure('forbidden', 'The gauntlet needs at least one public track.');
    }
    const schedule = gauntletSchedule(entryId, active, trackIds, this.gauntletParams);
    const id = newId('job');
    this.db
      .prepare(
        `INSERT INTO gauntlet_jobs (id, entry_id, created_at, status, done, total, race_ids_json)
         VALUES (?, ?, ?, 'queued', 0, ?, '[]')`,
      )
      .run(id, entryId, new Date().toISOString(), schedule.length);

    const raceIds: string[] = [];
    const promise = new Promise<GauntletJob>((resolve) => {
      let i = 0;
      const fail = (message: string): void => {
        if (!this.closed) {
          this.db
            .prepare("UPDATE gauntlet_jobs SET status = 'failed', error = ? WHERE id = ?")
            .run(message, id);
        }
        const job = this.closed
          ? this.closedJob(id, entryId, schedule.length, raceIds, message)
          : this.getGauntlet(id);
        if (!this.closed) this.events.emit({ type: 'gauntlet_finished', job });
        resolve(job);
      };
      const step = (): void => {
        if (this.closed) return fail('The server stopped before the job finished.');
        const race = schedule[i];
        if (!race) {
          const summary = this.gauntletSummary(entryId, raceIds);
          this.db
            .prepare("UPDATE gauntlet_jobs SET status = 'done', summary_json = ? WHERE id = ?")
            .run(JSON.stringify(summary), id);
          const job = this.getGauntlet(id);
          this.events.emit({ type: 'gauntlet_finished', job });
          this.events.emit({ type: 'standings_changed' });
          return resolve(job);
        }
        try {
          for (const rid of race.entry_ids) {
            if (!this.entries.has(rid) || this.isArchived(rid)) {
              throw new Error(`entry ${rid} left the garage during the gauntlet`);
            }
          }
          const lt = this.tracks.get(race.track_id, { heldOut: false });
          if (!lt) throw new Error(`track ${race.track_id} is gone`);
          const detail = this.runRace(race.entry_ids, lt, {
            laps: race.laps,
            seed: race.seed,
            contact: race.contact,
            source: 'gauntlet',
            jobId: id,
            reuse: true,
            quiet: true,
          });
          raceIds.push(detail.race.id);
          i++;
          this.db
            .prepare(
              "UPDATE gauntlet_jobs SET status = 'running', done = ?, race_ids_json = ? WHERE id = ?",
            )
            .run(i, JSON.stringify(raceIds), id);
          this.events.emit({
            type: 'gauntlet_progress',
            job_id: id,
            entry_id: entryId,
            done: i,
            total: schedule.length,
          });
          setImmediate(step);
        } catch (err) {
          fail(errorMessage(err));
        }
      };
      setImmediate(step);
    });
    this.jobs.set(id, promise);
    void promise.finally(() => this.jobs.delete(id));
    return this.getGauntlet(id);
  }

  private closedJob(
    id: string,
    entryId: string,
    total: number,
    raceIds: string[],
    error: string,
  ): GauntletJob {
    return {
      job_id: id,
      entry_id: entryId,
      status: 'failed',
      done: raceIds.length,
      total,
      race_ids: raceIds,
      error,
    };
  }

  /** Resolves when the job finishes (immediately if it already has). */
  async waitForGauntlet(id: string): Promise<GauntletJob> {
    const running = this.jobs.get(id);
    if (running) return running;
    return this.getGauntlet(id);
  }

  /** Resolves when every running gauntlet job has finished. */
  async idle(): Promise<void> {
    await Promise.all([...this.jobs.values()]);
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
    const rank = ranked.findIndex(([id]) => id === entryId);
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

/** A track's protocol score: total time if finished, otherwise the full time limit. */
export function scoredTime(
  run: { status: 'finished' | 'dnf'; total_time_s: number },
  laps: number,
  dnfSecondsPerLap: number,
): number {
  return run.status === 'finished' ? run.total_time_s : laps * dnfSecondsPerLap;
}
