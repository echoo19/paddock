/**
 * Everything the UI reads goes through DataSource. Two implementations:
 * FixtureDataSource (packages/web/fixtures, no server) and HttpDataSource
 * (the local server, following docs/briefs/api-sketch.md).
 *
 * The server publishes its final shapes in @paddock/shared's api module; until
 * that lands these local types follow the sketch. Field names match the
 * sketch so the integration pass is a type swap, not a rewrite.
 */
import type {
  BuildHistoryItem,
  Design,
  Entry,
  EntryAgent,
  RaceResult,
  Replay,
  Ruleset,
  Telemetry,
  TrackGeometry,
} from '@paddock/shared';

export interface Health {
  ok: boolean;
  sim_version: string;
  sim_backend: string;
  ruleset: string;
  protocol: string;
}

export interface RulesInfo {
  ruleset: Ruleset;
}

export interface TrackSummary {
  id: string;
  name: string;
  kind: TrackGeometry['kind'];
  length_m: number;
  corners: number;
  default_laps?: number;
}

export interface EntryStats {
  /** Best lap on each public track the entry has a time on, seconds. */
  best_laps?: Record<string, number>;
  time_trial_score_s?: number;
  race_rating?: number;
  races?: number;
  test_runs_used?: number;
}

export interface EntrySummary {
  id: string;
  name: string;
  kind: Entry['kind'];
  baseline?: Entry['baseline'];
  agent: EntryAgent;
  mode: Entry['mode'];
  design: Design;
  submitted_at: string;
  archived: boolean;
  stats: EntryStats;
}

export interface EntryDetail {
  entry: Entry;
  stats: EntryStats;
  archived: boolean;
}

export interface StartRaceRequest {
  entry_ids: string[];
  track_id: string;
  laps: number;
  seed?: number;
  contact?: boolean;
}

export interface RaceSummary {
  race_id: string;
  track_id: string;
  track_name?: string;
  laps: number;
  seed: number;
  entry_ids: string[];
  created_at?: string;
  winner_id?: string;
}

export interface RaceDetail {
  race: RaceSummary;
  result: RaceResult;
}

export interface GauntletStatus {
  status: 'queued' | 'running' | 'done' | 'error';
  done: number;
  total: number;
  summary?: string;
  error?: string;
}

export type BaselineKind = NonNullable<Entry['baseline']>;

/**
 * A standings row. Metrics are undefined while pending (time trials still
 * computing, or baselines missing); the boundary turns server nulls into
 * undefined, and screens show them as pending, never as zero.
 */
export interface StandingRow {
  entry: EntrySummary;
  time_trial_score_s?: number;
  /** Per-track best times that make up the score. */
  track_times?: Record<string, number>;
  /** How many tracks the score covers (8 under the full protocol). */
  tracks_scored?: number;
  race_rating?: number;
  races: number;
  gap_closed_pct?: number;
}

export interface BaselineMark {
  kind: BaselineKind;
  label: string;
  entry_id?: string;
  /** Undefined while pending or when the baseline is missing. */
  time_trial_score_s?: number;
  /** Where the server places this baseline on the gap-closed scale, when it does. */
  gap_closed_pct?: number;
}

export interface Standings {
  rows: StandingRow[];
  baselines: BaselineMark[];
  protocol: string;
  /** Entries whose time trials are still being computed. */
  pending?: number;
  /** True when the numbers are sample data rather than computed by a server. */
  sample?: boolean;
  note?: string;
}

export interface SessionSummary {
  id: string;
  status: 'active' | 'submitted' | 'ended';
  agent: EntryAgent;
  mode: Entry['mode'];
  started_at: string;
  test_runs_used: number;
  test_budget?: number;
  entry_id?: string;
  name?: string;
  last_call_at?: string;
}

export interface SessionDetail {
  session: SessionSummary;
  log: BuildHistoryItem[];
}

export interface TestRunInfo {
  id: string;
  session_id?: string;
  design: Design;
  track_id: string;
  laps: number;
  seed: number;
  result?: BuildHistoryItem['result'];
}

export interface TestRunDetail {
  run: TestRunInfo;
  telemetry: Telemetry;
}

export type LiveEvent =
  | { type: 'session_started'; session: SessionSummary }
  | { type: 'session_call'; session_id: string; seq: number; tool: string; ok: boolean; item?: BuildHistoryItem }
  | {
      type: 'test_run';
      session_id: string;
      run: TestRunInfo;
      design: Design;
      summary?: BuildHistoryItem['result'];
    }
  | { type: 'entry_submitted'; entry: EntrySummary }
  | { type: 'entry_removed'; entry_id: string }
  | { type: 'entry_archived'; entry_id: string; archived: boolean }
  | { type: 'race_finished'; race: RaceSummary }
  | { type: 'gauntlet_progress'; job_id: string; done: number; total: number }
  | { type: 'standings_changed' };

export type ConnectionState = 'connecting' | 'open' | 'closed';

export interface DataSource {
  readonly kind: 'fixtures' | 'server';
  /** Base URL agents connect to, for the connect instructions. */
  readonly mcpUrl: string;

  health(): Promise<Health>;
  rules(): Promise<RulesInfo>;

  listTracks(): Promise<TrackSummary[]>;
  getTrack(id: string): Promise<TrackGeometry>;

  listEntries(opts?: { archived?: boolean }): Promise<EntrySummary[]>;
  getEntry(id: string): Promise<EntryDetail>;
  exportEntry(id: string): Promise<Entry>;
  importEntry(entry: unknown): Promise<EntrySummary>;
  archiveEntry(id: string, archived: boolean): Promise<{ archived: boolean }>;
  removeEntry(id: string): Promise<void>;

  startRace(req: StartRaceRequest): Promise<{ race_id: string; result: RaceResult }>;
  listRaces(): Promise<RaceSummary[]>;
  getRace(id: string): Promise<RaceDetail>;
  getRaceReplay(id: string): Promise<Replay>;
  sampleRace(): Promise<{ race_id: string }>;

  startGauntlet(entryId: string): Promise<{ job_id: string }>;
  gauntletStatus(jobId: string): Promise<GauntletStatus>;

  standings(): Promise<Standings>;

  listSessions(): Promise<SessionSummary[]>;
  getSession(id: string): Promise<SessionDetail>;
  getTestRun(id: string): Promise<TestRunDetail>;
  getTestRunReplay(id: string): Promise<Replay>;

  /** Server push events. Returns an unsubscribe function. */
  subscribe(listener: (e: LiveEvent) => void): () => void;
  connection(): ConnectionState;
}

/** An error with a message meant for people, and the HTTP status when there was one. */
export class DataError extends Error {
  constructor(
    message: string,
    readonly status?: number,
    readonly code?: string,
  ) {
    super(message);
    this.name = 'DataError';
  }
}

export function summarizeEntry(entry: Entry, archived: boolean, stats: EntryStats): EntrySummary {
  return {
    id: entry.id,
    name: entry.name,
    kind: entry.kind,
    ...(entry.baseline ? { baseline: entry.baseline } : {}),
    agent: entry.agent,
    mode: entry.mode,
    design: entry.design,
    submitted_at: entry.submitted_at,
    archived,
    stats,
  };
}
