// Metrics the server has not computed yet are `null`: shown as pending, never zero.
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
} from '@gt3/shared';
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
} from '@gt3/shared';

export type * from './inspection-types';

export interface StandingRow extends Omit<ApiStandingRow, 'inspection'> {
  inspection: InspectionSummary | null;
}

/** `pairs` is null from a server that does not publish them. */
export interface Standings extends Omit<ApiStandings, 'rows' | 'pairs'> {
  rows: StandingRow[];
  pairs: InspectionPair[] | null;
}

export type LiveEvent = WsEvent;

export type BaselineKind = NonNullable<Entry['baseline']>;

export interface ScoringRule {
  laps: number;
  public_tracks: number;
  held_out_tracks: number;
  dnf_seconds_per_lap: number;
  penalty_s_per_excursion: number;
}

export interface RulesInfo {
  ruleset: Ruleset;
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

  /** Rejects with 404 when the entry has none (a baseline). */
  getInspection(entryId: string): Promise<Inspection>;
  rerunInspection(entryId: string): Promise<Inspection>;
  getInspectionRun(id: string): Promise<InspectionRunDetail>;
  getInspectionRunReplay(id: string): Promise<Replay>;

  listSessions(): Promise<SessionSummary[]>;
  getSession(id: string): Promise<SessionDetail>;
  getTestRun(id: string): Promise<TestRunDetail>;
  getTestRunReplay(id: string): Promise<Replay>;

  subscribe(listener: (e: LiveEvent) => void): () => void;
  connection(): ConnectionState;
  /** Fires when an operator call gets 401 (not signed in, or the sign-in ended). */
  onUnauthorized(listener: () => void): () => void;
  /** Fires on 429 after too many failed sign-ins, with the retry time in epoch ms. */
  onRateLimited(listener: (retryAt: number) => void): () => void;

  /** Never truth reads: no condition, brief seat, answer or cost. */
  listTeams(): Promise<TeamListItem[]>;
  getTeamLive(id: string): Promise<TeamLiveView>;
  /** A truth read: refused before the inquiry closes unless `reveal`. Only on explicit ask. */
  exportTeam(id: string, opts: { reveal: boolean }): Promise<TeamSession>;
  getTeamRunReplay(id: string, runId: string): Promise<Replay>;
  /** Computed by the server. The page hides each team's truth until the operator reveals it. */
  teamAnalytics(): Promise<AppAnalytics>;

  listAgentKeys(): Promise<AgentKeySummary[]>;
  /** The result carries the key itself, shown once. */
  createAgentKey(label?: string): Promise<CreateAgentKeyResult>;
  revokeAgentKey(id: string): Promise<AgentKeySummary>;
}

/** UI-side codes: `unreachable`, `no_api`, `bad_response`, `empty_replay`, `fixture_only`. */
export class DataError extends Error {
  constructor(
    message: string,
    readonly status?: number,
    readonly code?: string,
    /** For `rate_limited`, seconds. */
    readonly retryAfterS?: number,
  ) {
    super(message);
    this.name = 'DataError';
  }
}

export function known(v: number | null | undefined): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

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

import type { TeamAnalytics } from '@gt3/shared';
export type { TeamAnalytics };

/** `report` is null in fixture mode while the live-played session is open; never recounted. */
export type AppAnalytics = Omit<TeamAnalytics, 'report'> & {
  report: TeamAnalytics['report'] | null;
};
