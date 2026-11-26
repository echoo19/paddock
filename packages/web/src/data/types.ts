/**
 * Everything the UI reads goes through DataSource. Two implementations:
 * FixtureDataSource (packages/web/fixtures, no server) and HttpDataSource (the
 * local Paddock server, docs/API.md).
 *
 * The REST and WebSocket shapes are the server's, exported from
 * @paddock/shared (packages/shared/src/api.ts). Metrics the server has not
 * computed yet are `null` there (time trials still running, or an incomplete
 * protocol track set); screens show them as pending, never as zero.
 */
import type {
  AgentKeySummary,
  ConnectInfo,
  CreateAgentKeyResult,
  Entry,
  EntryDetail,
  EntryStats,
  EntrySummary,
  GauntletJob,
  HealthResponse,
  IntegrityReport,
  RaceDetail,
  RaceSummary,
  Replay,
  Ruleset,
  SessionDetail,
  SessionSummary,
  StandingRow as ApiStandingRow,
  Standings as ApiStandings,
  TestRunDetail,
  TrackGeometry,
  TeamSession,
  TrackSummary,
  WsEvent,
} from '@paddock/shared';
import type { TeamListItem, TeamLiveView } from '../team/live';
import type {
  Inspection,
  InspectionPair,
  InspectionRunDetail,
  InspectionSummary,
} from './inspection-types';

export type {
  AgentKeySummary,
  ConnectInfo,
  CreateAgentKeyResult,
  ConnectLines,
  EntryDetail,
  EntryStats,
  EntrySummary,
  GauntletJob,
  HealthResponse,
  IntegrityReport,
  RaceCarSummary,
  RaceDetail,
  RaceSummary,
  SessionDetail,
  SessionSummary,
  StandingsBaseline,
  TestRunDetail,
  TestRunSummary,
  TrackBest,
  TrackSummary,
  TrackTime,
} from '@paddock/shared';

export type * from './inspection-types';

/** A standings row, with the entry's inspection in short (null when it has none). */
export interface StandingRow extends Omit<ApiStandingRow, 'inspection'> {
  inspection: InspectionSummary | null;
}

/**
 * Standings, with inspection scores per model and harness pair. `pairs` is
 * null from a server that does not publish them.
 */
export interface Standings extends Omit<ApiStandings, 'rows' | 'pairs'> {
  rows: StandingRow[];
  pairs: InspectionPair[] | null;
}

/** Server push events. `hello` arrives on connect; the rest are documented in docs/API.md. */
export type LiveEvent = WsEvent;

export type BaselineKind = NonNullable<Entry['baseline']>;

/** The scoring rule, as numbers from the server (`ScoringInfo` in the API). */
export interface ScoringRule {
  laps: number;
  public_tracks: number;
  held_out_tracks: number;
  dnf_seconds_per_lap: number;
  penalty_s_per_excursion: number;
}

export interface RulesInfo {
  ruleset: Ruleset;
  /** Absent from servers that do not publish it on `GET /api/rules`. */
  scoring?: ScoringRule;
}

export interface StartRaceRequest {
  entry_ids: string[];
  track_id: string;
  laps: number;
  seed?: number;
  contact?: boolean;
}

export type ConnectionState = 'connecting' | 'open' | 'closed';

export interface DataSource {
  readonly kind: 'fixtures' | 'server';

  health(): Promise<HealthResponse>;
  integrity(): Promise<IntegrityReport>;
  /** The copy-paste lines that connect an agent harness (GET /api/connect, public). */
  connect(): Promise<ConnectInfo>;
  rules(): Promise<RulesInfo>;

  listTracks(): Promise<TrackSummary[]>;
  getTrack(id: string): Promise<TrackGeometry>;

  listEntries(opts?: { archived?: boolean }): Promise<EntrySummary[]>;
  getEntry(id: string): Promise<EntryDetail>;
  exportEntry(id: string): Promise<Entry>;
  importEntry(entry: unknown): Promise<{ entry: Entry; created: boolean }>;
  archiveEntry(id: string, archived: boolean): Promise<{ entry_id: string; archived: boolean }>;
  removeEntry(id: string): Promise<void>;

  startRace(req: StartRaceRequest): Promise<RaceDetail>;
  listRaces(): Promise<RaceSummary[]>;
  getRace(id: string): Promise<RaceDetail>;
  getRaceReplay(id: string): Promise<Replay>;
  sampleRace(): Promise<{ race_id: string }>;

  startGauntlet(entryId: string): Promise<{ job_id: string }>;
  gauntletStatus(jobId: string): Promise<GauntletJob>;

  standings(): Promise<Standings>;

  /**
   * An entry's inspection (`pending` while it runs). Rejects with 404 when the
   * entry has none (a baseline).
   */
  getInspection(entryId: string): Promise<Inspection>;
  /** Run the inspection again; the same entry gives the same content and inspection_hash. */
  rerunInspection(entryId: string): Promise<Inspection>;
  /** One inspection time trial's run summary and telemetry. */
  getInspectionRun(id: string): Promise<InspectionRunDetail>;
  getInspectionRunReplay(id: string): Promise<Replay>;

  listSessions(): Promise<SessionSummary[]>;
  getSession(id: string): Promise<SessionDetail>;
  getTestRun(id: string): Promise<TestRunDetail>;
  getTestRunReplay(id: string): Promise<Replay>;

  /** Server push events. Returns an unsubscribe function. */
  subscribe(listener: (e: LiveEvent) => void): () => void;
  connection(): ConnectionState;
  /**
   * Called whenever an operator call is refused with 401: the browser is not
   * signed in (or its sign-in ended). Returns an unsubscribe function.
   */
  onUnauthorized(listener: () => void): () => void;
  /**
   * Called when the server refuses this address with 429 after too many
   * failed authentication attempts, with the time (ms since the epoch) it
   * may try again. Returns an unsubscribe function.
   */
  onRateLimited(listener: (retryAt: number) => void): () => void;

  /**
   * Team sessions (operator). The list and the live view are never truth
   * reads: they hold no condition, brief seat, answer or cost.
   */
  listTeams(): Promise<TeamListItem[]>;
  getTeamLive(id: string): Promise<TeamLiveView>;
  /**
   * The session record (`GET /api/operator/teams/:id/export?calls=0`). A truth
   * read: refused before the inquiry closes unless `reveal`, which marks the
   * session revealed early; after it closes the first read is recorded. Call
   * it only on the operator's explicit ask.
   */
  exportTeam(id: string, opts: { reveal: boolean }): Promise<TeamSession>;
  /** A team run's replay (a test, or a cost run). */
  getTeamRunReplay(id: string, runId: string): Promise<Replay>;
  /**
   * The analysis rows over the stored sessions, with the report
   * (`GET /api/operator/team-analytics`): the showcase index's team rows and
   * their `stats`, computed by the server. The page hides each team's truth
   * until the operator reveals it, as the showcase does.
   */
  teamAnalytics(): Promise<AppAnalytics>;

  /** Agent keys (operator): needed by agents when the server is reachable beyond loopback. */
  listAgentKeys(): Promise<AgentKeySummary[]>;
  /** The result carries the key itself, shown once. */
  createAgentKey(label?: string): Promise<CreateAgentKeyResult>;
  revokeAgentKey(id: string): Promise<AgentKeySummary>;
}

/**
 * An error with a message meant for people, and the HTTP status and the
 * server's error code when there was one. Codes the UI adds itself:
 * `unreachable`, `no_api`, `bad_response`, `empty_replay`, `fixture_only`.
 */
export class DataError extends Error {
  constructor(
    message: string,
    readonly status?: number,
    readonly code?: string,
    /** For `rate_limited`: seconds until the server accepts this address again. */
    readonly retryAfterS?: number,
  ) {
    super(message);
    this.name = 'DataError';
  }
}

/** True for a metric the server has computed: a finite number, not null. */
export function known(v: number | null | undefined): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

/** The best lap on one track from entry stats, if known. */
export function bestLapOn(
  stats: EntryStats,
  trackId?: string,
): { track_id: string; best_lap_s: number } | undefined {
  const hit = stats.best_laps.find(
    (b) => (trackId === undefined || b.track_id === trackId) && known(b.best_lap_s),
  );
  return hit && known(hit.best_lap_s)
    ? { track_id: hit.track_id, best_lap_s: hit.best_lap_s }
    : undefined;
}

import type { TeamAnalytics } from '@paddock/shared';
export type { TeamAnalytics };

/**
 * The analysis as the app reads it. The server's report always covers exactly
 * its rows; in fixture mode the report waits (null) while the session played
 * as if live is open, since the bundle's report counts it and nothing in the
 * page may recount.
 */
export type AppAnalytics = Omit<TeamAnalytics, 'report'> & {
  report: TeamAnalytics['report'] | null;
};
