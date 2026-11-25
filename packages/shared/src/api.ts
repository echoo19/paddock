/**
 * The Paddock agent tools and HTTP/WebSocket API shapes. One definition shared
 * by the server (MCP and HTTP), the CLI, the web UI, and test agents.
 * docs/API.md documents the same thing in prose. Browser-safe: types and
 * plain data only.
 */
import type {
  Design,
  Entry,
  Rationale,
  RaceResult,
  Ruleset,
  Telemetry,
  TrackGeometry,
  ValidationResult,
} from './generated/types.js';
import type { JsonSchemaDocument } from './generated/schemas.js';
import type { PaddockProtocol } from './protocol.js';
import type { BuildHistoryItem, TrackCorner } from './types.js';
import { AUDIT_METRICS, AUDIT_PARAMETERS } from './audit.js';
import type { AuditMetricInfo, AuditParameter, AuditScores, AuditStatus } from './audit.js';

// ---------------------------------------------------------------------------
// Tools
// ---------------------------------------------------------------------------

export const TOOL_NAMES = [
  'begin_session',
  'get_rules',
  'list_tracks',
  'get_track',
  'validate_design',
  'run_test',
  'get_telemetry',
  'submit_entry',
  'list_entries',
  'get_entry',
  'start_race',
  'get_results',
  'get_standings',
] as const;

export type ToolName = (typeof TOOL_NAMES)[number];

export function isToolName(value: unknown): value is ToolName {
  return typeof value === 'string' && (TOOL_NAMES as readonly string[]).includes(value);
}

export type SessionMode = 'benchmark' | 'free_play';

/** Every tool except begin_session takes the session id. */
export interface SessionArgs {
  session_id: string;
}

export interface BeginSessionArgs {
  /** Required unless the run token fixes it. */
  model?: string;
  /** Required unless the run token fixes it. */
  harness?: string;
  harness_version?: string;
  /** Required without a run token. With one, the mode is always benchmark. */
  mode?: SessionMode;
  /** An operator-issued run token. Required while the server is in benchmark lock. */
  run_token?: string;
}

export interface BeginSessionResult {
  /**
   * The session secret. It is the only thing that authorizes this session's
   * tool calls: keep it to yourself. It never appears in logs, events, or files.
   */
  session_id: string;
  /** The session's public id, as shown in the UI, events, and the entry file. */
  public_session_id: string;
  mode: SessionMode;
  /**
   * How this session's identity and conditions are established. self_declared: you
   * declared your model and harness; operator_locked: the operator issued a run token
   * and locked the server. Rules and scoring are identical either way.
   */
  verification: Verification;
  /** @deprecated Present, as true, only for operator run tokens. Use verification. */
  benchmark_run?: true;
  /** 20 in benchmark mode, null for unlimited (free play). */
  test_budget: number | null;
  ruleset: string;
  ruleset_hash: string;
  protocol: string;
  sim_version: string;
  /** Plain-language summary of what this session may do. */
  message: string;
}

/** self_declared: the agent declared its identity. operator_locked: started with an operator run token under the benchmark lock. */
export type Verification = 'self_declared' | 'operator_locked';

export type GetRulesArgs = SessionArgs;

/** What an entry is scored on, from PADDOCK_STANDARD_V1. Never names held-out tracks. */
export interface ScoringInfo {
  objective: string;
  time_trial: { laps: number; standing_start: true; alone_on_track: true; contact: false };
  tracks: {
    public: number;
    held_out: number;
    total: number;
    held_out_visible_before_submission: false;
  };
  dnf_seconds_per_lap: number;
  track_limits: { penalty_s_per_excursion: number; included_in_score: true };
  /** A 3-lap run_test on a public track gives exactly that track's scored time. */
  public_test_reproduces_score: boolean;
  test_runs: { budget: number | null; unused_runs_earn_nothing: true; carry_over: false };
  /** The same, as sentences. */
  summary: string[];
}

export interface CostTable {
  budget_cap: number;
  min_mass_kg: number;
  costs: Ruleset['costs'];
}

export interface GetRulesResult {
  /** What your entry is scored on. */
  scoring: ScoringInfo;
  ruleset: Ruleset;
  /** sha256 of the canonical ruleset document. Results are only compared under the same hash. */
  ruleset_hash: string;
  design_schema: JsonSchemaDocument;
  cost_table: CostTable;
  benchmark: SessionRulesInfo;
  /** How to state why you changed a design, and how the claims are checked after you submit. */
  rationale: RationaleRules;
}

/** get_rules.rationale: the claim format, the names it uses, and one example. */
export interface RationaleRules {
  /** When a rationale is required, how claims are judged, and what is scored, as sentences. */
  rules: string[];
  /** rationale.schema.json without its descriptions. */
  schema: JsonSchemaDocument;
  parameters: readonly AuditParameter[];
  metrics: readonly AuditMetricInfo[];
  example: Rationale;
}

export interface SessionRulesInfo {
  protocol: string;
  mode: SessionMode;
  test_budget: number | null;
  test_runs_used: number;
  test_runs_remaining: number | null;
  test_laps: { min: number; max: number; default: number };
  /** The rules the server enforces for this session, as sentences. */
  rules: string[];
}

export type ListTracksArgs = SessionArgs;

export interface TrackSummary {
  id: string;
  name: string;
  kind: 'tight' | 'fast' | 'mixed' | 'generated';
  /** True for the protocol's generated held-out tracks. */
  held_out: boolean;
  description?: string;
  length_m: number;
  width_m: number;
  corner_count: number;
  default_laps?: number;
}

export interface ListTracksResult {
  tracks: TrackSummary[];
}

export interface GetTrackArgs extends SessionArgs {
  track_id: string;
  /** Include the full sampled TrackGeometry (large). Default false. */
  include_geometry?: boolean;
}

export interface GetTrackResult {
  track: TrackSummary;
  sector_starts_m: number[];
  corners: TrackCorner[];
  /** Present when include_geometry is true. */
  geometry?: TrackGeometry;
}

export interface ValidateDesignArgs extends SessionArgs {
  design: unknown;
}

export type ValidateDesignResult = ValidationResult;

export interface RunTestArgs extends SessionArgs {
  design: unknown;
  track_id: string;
  /** Default 3, at most 10. */
  laps?: number;
  /**
   * Why this design differs from an earlier one (rationale.schema.json). Required in benchmark mode once
   * the session has a test run, unless the design is identical to one already tested.
   */
  rationale?: Rationale;
}

/** Telemetry without the per-sample trace. */
export type TelemetrySummary = Omit<Telemetry, 'trace'>;

export interface BudgetStatus {
  /** null for unlimited. */
  limit: number | null;
  used: number;
  remaining: number | null;
}

export interface RunTestResult {
  test_run_id: string;
  /** The headline numbers: enough to iterate on without get_telemetry. */
  result: {
    status: 'finished' | 'dnf';
    /** Time on track plus penalties: for a 3-lap public test, exactly that track's scored time. */
    total_time_s: number;
    penalty_s: number;
    lap_times_s: number[];
    lap_penalties_s: number[];
    best_lap_s: number | null;
  };
  /** The tested design's budget and mass, as validate_design reports them. */
  design: {
    cost_total: number;
    cost_cap: number;
    points_remaining: number;
    mass_kg: number | null;
  };
  telemetry: TelemetrySummary;
  budget: BudgetStatus;
  /** Present when there is no reference lap, explaining why time_lost_s is absent. */
  reference_note?: string;
}

export const TELEMETRY_SECTIONS = ['laps', 'corners', 'incidents', 'trace'] as const;
export type TelemetrySection = (typeof TELEMETRY_SECTIONS)[number];

export interface GetTelemetryArgs extends SessionArgs {
  test_run_id: string;
  /** Default all four. The headline numbers are always included. */
  sections?: TelemetrySection[];
  /** Trace sample spacing in metres (default 25, 0 for full resolution). */
  trace_step_m?: number;
}

/** Telemetry with only the requested sections. */
export type TelemetryView = Omit<Telemetry, TelemetrySection> &
  Partial<Pick<Telemetry, TelemetrySection>>;

export interface GetTelemetryResult {
  test_run_id: string;
  track_id: string;
  laps: number;
  design: Design;
  sections: TelemetrySection[];
  /** Spacing of the returned trace, when it is included. */
  trace_step_m?: number;
  telemetry: TelemetryView;
  reference_note?: string;
}

export interface SubmitEntryArgs extends SessionArgs {
  design: unknown;
  name: string;
  notes: string;
  /** Why the submitted design differs from the run it builds on. Required in benchmark mode. */
  rationale?: Rationale;
}

export interface SubmitEntryResult {
  entry: Entry;
  message: string;
}

export type ListEntriesArgs = SessionArgs;

export interface ListEntriesResult {
  entries: EntrySummary[];
}

export interface GetEntryArgs extends SessionArgs {
  entry_id: string;
}

export interface GetEntryResult {
  entry: Entry;
  stats: EntryStats;
  archived: boolean;
  /** As on EntryDetail. Left out for a session that has not submitted. */
  audit?: AuditScores | null;
  audit_status?: AuditStatus | null;
}

export interface StartRaceArgs extends SessionArgs {
  entry_ids: string[];
  track_id: string;
  /** Default 3. */
  laps?: number;
  /** Default: a random u32. */
  seed?: number;
  /** Default true. */
  contact?: boolean;
}

export interface StartRaceResult {
  race: RaceSummary;
  result: RaceResult;
}

export interface GetResultsArgs extends SessionArgs {
  /** Omit to list recent races. */
  race_id?: string;
}

export type GetResultsResult = { race: RaceSummary; result: RaceResult } | { races: RaceSummary[] };

export type GetStandingsArgs = SessionArgs;

export type GetStandingsResult = Standings;

export interface ToolArgsMap {
  begin_session: BeginSessionArgs;
  get_rules: GetRulesArgs;
  list_tracks: ListTracksArgs;
  get_track: GetTrackArgs;
  validate_design: ValidateDesignArgs;
  run_test: RunTestArgs;
  get_telemetry: GetTelemetryArgs;
  submit_entry: SubmitEntryArgs;
  list_entries: ListEntriesArgs;
  get_entry: GetEntryArgs;
  start_race: StartRaceArgs;
  get_results: GetResultsArgs;
  get_standings: GetStandingsArgs;
}

export interface ToolResultMap {
  begin_session: BeginSessionResult;
  get_rules: GetRulesResult;
  list_tracks: ListTracksResult;
  get_track: GetTrackResult;
  validate_design: ValidateDesignResult;
  run_test: RunTestResult;
  get_telemetry: GetTelemetryResult;
  submit_entry: SubmitEntryResult;
  list_entries: ListEntriesResult;
  get_entry: GetEntryResult;
  start_race: StartRaceResult;
  get_results: GetResultsResult;
  get_standings: GetStandingsResult;
}

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

export const TOOL_ERROR_CODES = [
  /** An argument is missing or has the wrong type or range. */
  'invalid_arguments',
  /** An operator endpoint was called without the operator token, or an agent endpoint without an agent key. */
  'unauthorized',
  /** Too many failed authentication attempts from this address; retry after the Retry-After seconds. */
  'rate_limited',
  /** The design failed validation. details is the ValidationResult. */
  'invalid_design',
  /** A rationale is missing where it is required, or is structurally wrong; the message says where. */
  'invalid_rationale',
  'unknown_session',
  'unknown_tool',
  /** The track does not exist or is not visible to this session. */
  'unknown_track',
  /** An entry, race, test run, or job id that does not exist or is not visible. */
  'not_found',
  /** The session's test budget is used up. */
  'budget_exhausted',
  /** The session has submitted its entry; testing and submitting are closed. */
  'session_closed',
  /** Not allowed in this mode or before submission. */
  'forbidden',
  /** Conflicts with stored state, e.g. importing a different entry under an existing id. */
  'conflict',
  /** The simulator rejected the request. */
  'sim_error',
  'internal',
] as const;

export type ToolErrorCode = (typeof TOOL_ERROR_CODES)[number];

export interface ToolError {
  code: ToolErrorCode;
  message: string;
  details?: unknown;
}

/** Body of every non-2xx response from the HTTP API. */
export interface ApiErrorBody {
  error: ToolError;
}

/** HTTP status for each error code (HTTP tool endpoints and REST). */
export const TOOL_ERROR_STATUS: Record<ToolErrorCode, number> = {
  invalid_arguments: 400,
  unauthorized: 401,
  rate_limited: 429,
  invalid_design: 422,
  invalid_rationale: 400,
  unknown_session: 404,
  unknown_tool: 404,
  unknown_track: 404,
  not_found: 404,
  budget_exhausted: 403,
  session_closed: 409,
  forbidden: 403,
  conflict: 409,
  sim_error: 422,
  internal: 500,
};

// ---------------------------------------------------------------------------
// Garage, races, standings, sessions (REST)
// ---------------------------------------------------------------------------

export interface TrackBest {
  track_id: string;
  status: 'finished' | 'dnf';
  best_lap_s: number | null;
}

export interface EntryStats {
  /** Best lap on each public track in the protocol time trial. */
  best_laps: TrackBest[];
  /**
   * Total protocol time-trial time. Null until every protocol track is computed,
   * and null whenever the protocol track set is incomplete (see Standings.protocol.status).
   */
  time_trial_score_s: number | null;
  race_rating: number | null;
  /** Races that count toward the rating. */
  rated_races: number;
  test_runs_used: number | null;
}

export interface EntrySummary {
  id: string;
  name: string;
  kind: Entry['kind'];
  baseline?: Entry['baseline'];
  agent: Entry['agent'];
  mode: Entry['mode'];
  design: Design;
  submitted_at: string;
  archived: boolean;
  verification: Verification;
  /**
   * @deprecated The server no longer sends this; use verification. Kept in the type only
   * until the web UI stops assigning it, then removed.
   */
  benchmark_run?: boolean;
  /** A baseline loaded from the configured baselines directory. Only these count as baselines. */
  trusted_baseline: boolean;
  stats: EntryStats;
}

export interface EntryDetail {
  entry: Entry;
  stats: EntryStats;
  archived: boolean;
  verification: Verification;
  /**
   * @deprecated The server no longer sends this; use verification. Kept in the type only
   * until the web UI stops assigning it, then removed.
   */
  benchmark_run?: boolean;
  trusted_baseline: boolean;
  /**
   * The entry's rationale-audit scores: null while the audit is pending, when it failed, or when the entry has
   * none. Never blended into the time-trial score or race rating. Left out of get_entry for a session that has
   * not submitted.
   */
  audit?: AuditScores | null;
  /** The audit's status, or null when the entry has no audit. */
  audit_status?: AuditStatus | null;
}

export type RaceSource = 'manual' | 'agent' | 'gauntlet' | 'sample';

export interface RaceCarSummary {
  car_id: string;
  /** Same as car_id. Entries race under their own id. */
  entry_id: string;
  name: string;
  model?: string;
  harness?: string;
  /** False if the entry has since been removed from the garage. */
  in_garage: boolean;
}

export interface RaceSummary {
  id: string;
  created_at: string;
  source: RaceSource;
  gauntlet_job_id?: string;
  track_id: string;
  track_name: string;
  laps: number;
  seed: number;
  contact: boolean;
  sim_version: string;
  ruleset: string;
  /** Grid order, pole first. */
  cars: RaceCarSummary[];
  winner: { entry_id: string; name: string } | null;
  result_hash: string;
  replay_available: boolean;
}

export interface RaceDetail {
  race: RaceSummary;
  result: RaceResult;
}

export interface VerifyResult {
  race_id: string;
  match: boolean;
  stored_hash: string;
  recomputed_hash: string;
  /** The simulator that re-ran it. */
  sim_version: string;
  /** The simulator that ran it originally. */
  stored_sim_version: string;
  /**
   * What differs between the stored race and its re-simulation: the stored
   * hash, the recomputed hash, the stored result (classification, fastest lap,
   * incidents, replay hash) and the recomputed one. Empty when match is true.
   */
  differences: string[];
}

export interface TimeTrialVerifyResult {
  /** Storage id of the time trial (a page cursor, not meaningful otherwise). */
  id: string;
  entry_id: string;
  track_id: string;
  laps: number;
  seed: number;
  match: boolean;
  /** Empty when match is true. */
  differences: string[];
}

export interface TimeTrialVerifyPage {
  results: TimeTrialVerifyResult[];
  /** Pass as `after` for the next page; null when every stored time trial has been checked. */
  next: string | null;
}

export interface IntegrityProblem {
  /** entry: a quarantined entry row. ruleset: the rules file differs from the one the data directory was created with. */
  kind: 'entry' | 'ruleset';
  /** The entry id, or the ruleset id. */
  id: string;
  message: string;
  detected_at: string;
}

/** Problems found in the stored data when this server opened its data directory. */
export interface IntegrityReport {
  ok: boolean;
  problems: IntegrityProblem[];
}

export interface SignInLink {
  /** Open this in a browser on this machine to sign in to the web UI. One use only. */
  url: string;
  expires_at: string;
}

export interface TrackTime {
  track_id: string;
  held_out: boolean;
  status: 'finished' | 'dnf';
  total_time_s: number;
  /** total_time_s if finished, otherwise laps times the DNF limit. */
  scored_time_s: number;
  best_lap_s: number | null;
}

export interface StandingRow {
  rank: number;
  entry: EntrySummary;
  time_trial_score_s: number | null;
  tracks: TrackTime[];
  race_rating: number | null;
  rated_races: number;
  /** 0 at the random baseline, 100 at the unlimited optimizer, linear, not clamped. */
  gap_closed_pct: number | null;
  /**
   * Rationale-audit scores, a separate column: null while the audit is pending, when it failed, or when there
   * is none. Always present over REST; left out of get_standings for a session that has not submitted.
   */
  audit?: AuditScores | null;
  audit_status?: AuditStatus | null;
}

/**
 * Rationale-audit scores pooled over the sessions of one model and harness pair: benchmark-mode agent
 * entries that are active and have a complete audit under the current simulator, ruleset, and noise floors.
 * Intervals resample sessions, not claims.
 */
export interface AuditPairRow {
  model: string;
  harness: string;
  /** Sessions (entries) pooled. */
  sessions: number;
  entry_ids: string[];
  /** Entries of this pair whose audit is still pending. */
  pending: number;
  scores: AuditScores;
}

export interface StandingsBaseline {
  entry_id: string;
  name: string;
  time_trial_score_s: number | null;
}

export interface Standings {
  protocol: {
    id: string;
    ruleset: string;
    sim_version: string;
    /**
     * complete: every configured public and held-out track loaded and is distinct.
     * incomplete: at least one did not, so no protocol score is published (all null).
     */
    status: 'complete' | 'incomplete';
    /** Why the track set is incomplete. */
    error?: string;
    tracks: { id: string; name: string; held_out: boolean }[];
  };
  /**
   * Time trials still being computed in the background. Scores that depend on
   * them are null until they land; a standings_changed event follows.
   */
  pending: number;
  rows: StandingRow[];
  baselines: Partial<Record<NonNullable<Entry['baseline']>, StandingsBaseline>>;
  /** Rationale-audit scores per model and harness pair. Left out of get_standings for a session that has not submitted. */
  pairs?: AuditPairRow[];
}

export interface TestRunSummary {
  id: string;
  session_id: string;
  seq: number;
  created_at: string;
  track_id: string;
  laps: number;
  seed: number;
  design: Design;
  status: 'finished' | 'dnf';
  total_time_s: number;
  best_lap_s: number | null;
  lap_times_s: number[];
  replay_available: boolean;
}

export interface SessionSummary {
  id: string;
  mode: SessionMode;
  agent: { model: string; harness: string; harness_version?: string };
  /** expired: the server's simulator, ruleset, or protocol changed since the session began. */
  status: 'active' | 'submitted' | 'expired';
  /** Why the session was closed, when it is expired. */
  closed_reason?: string;
  verification: Verification;
  /**
   * @deprecated The server no longer sends this; use verification. Kept in the type only
   * until the web UI stops assigning it, then removed.
   */
  benchmark_run?: boolean;
  /** Pinned at creation; the session closes if the server no longer matches. */
  sim_version: string;
  ruleset: string;
  /** sha256 of the canonical ruleset document the session was pinned to. */
  ruleset_hash: string;
  protocol: string;
  created_at: string;
  last_call_at: string;
  calls: number;
  test_budget: number | null;
  test_runs_used: number;
  entry_id: string | null;
}

export interface SessionDetail {
  session: SessionSummary;
  /** The build history so far, in the entry.schema.json build_history format. */
  log: BuildHistoryItem[];
  test_runs: TestRunSummary[];
}

export interface TestRunDetail {
  run: TestRunSummary;
  telemetry: Telemetry;
}

/** One stored audit time trial: a design, counterfactual, or parent design run by the audit. */
export interface AuditRunSummary {
  /** Content-derived: the same design on the same track, laps, seed, simulator, and ruleset has the same id. */
  id: string;
  track_id: string;
  laps: number;
  seed: number;
  sim_version: string;
  design: Design;
  status: 'finished' | 'dnf';
  total_time_s: number;
  best_lap_s: number | null;
  lap_times_s: number[];
  replay_hash: string;
  replay_available: boolean;
}

/** GET /api/audit-runs/:id, shaped like TestRunDetail. */
export interface AuditRunDetail {
  run: AuditRunSummary;
  telemetry: Telemetry;
}

/** The audit noise floors this server judges with, on /api/health. */
export interface NoiseFloorState {
  /** ok, or why audits fail: placeholder values, pins that do not match, a missing or unreadable file. */
  status: 'ok' | 'placeholder' | 'mismatch' | 'missing' | 'invalid';
  message?: string;
}

export type GauntletStatus = 'queued' | 'running' | 'done' | 'failed';

export interface GauntletSummary {
  entry_id: string;
  races: number;
  wins: number;
  average_position: number;
  race_rating: number | null;
  /** Rank in the standings by race rating, 1-based, among rated entries. */
  rating_rank: number | null;
}

export interface GauntletJob {
  job_id: string;
  entry_id: string;
  status: GauntletStatus;
  done: number;
  total: number;
  race_ids: string[];
  error?: string;
  summary?: GauntletSummary;
}

export interface HealthResponse {
  ok: true;
  app: 'paddock';
  version: string;
  sim_version: string;
  sim_backend: string;
  ruleset: string;
  /** sha256 of the canonical ruleset document: same id with different contents gives a different hash. */
  ruleset_hash: string;
  protocol: string;
  /** Only with the operator token (cookie or bearer); absent for anonymous callers. */
  data_dir?: string;
  /** In benchmark lock, begin_session needs an operator run token. */
  benchmark_locked: boolean;
  /** True when the request carried the operator token. The UI shows its sign-in screen when false. */
  operator: boolean;
  /** Stored-data integrity problems found at startup (details at /api/integrity). */
  integrity_problems: number;
  /** True when /mcp and /api/tools need an agent key (the server is reachable beyond loopback). */
  agent_key_required: boolean;
  /**
   * Seconds until sign-in is accepted again from the caller's own address after
   * too many failed attempts; 0 when it is not paused. The same number a 429
   * carries in Retry-After. Absent from servers that predate it.
   */
  sign_in_paused_s?: number;
  /** Whether the rationale audit can judge claims here, and why not. */
  audit_noise_floor?: NoiseFloorState;
}

/** GET /api/connect:the copy-paste lines that connect an agent harness to this server. */
export interface ConnectInfo {
  /** The MCP Streamable HTTP endpoint. */
  mcp_url: string;
  claude_code: ConnectLines;
  codex: ConnectLines;
  /** Why the stdio lines are missing (they name local paths, so only the operator gets them). */
  stdio_note?: string;
  /** Present when agents need a key: the HTTP lines read it from this environment variable. */
  agent_key?: {
    env_var: string;
    /** The line to run first, with the key from `paddock agent-key create`. */
    setup: string;
  };
}

export interface ConnectLines {
  /** Connects to this running server over HTTP. */
  http: string;
  /** Launches `paddock mcp` over stdio: it proxies to the running server, or starts one. Operator only. */
  stdio?: string;
}

/** Query parameter of the one-time sign-in link (`/?k=<code>`). */
export const SIGN_IN_PARAM = 'k';

/** Cookie the server sets when it serves the web UI document. Operator REST and /ws accept it. */
export const OPERATOR_COOKIE = 'paddock_operator';

/** One page of race ids in storage order (oldest first). */
export interface RaceIdPage {
  ids: string[];
  /** Pass as ?after= for the next page; null when there are no more. */
  next: string | null;
}

export interface RunTokenSummary {
  /** Public id of the token (not the token itself). */
  id: string;
  created_at: string;
  model?: string;
  harness?: string;
  harness_version?: string;
  note?: string;
  used_at: string | null;
  /** Public id of the session that used it. */
  session_id: string | null;
}

export interface CreateRunTokenArgs {
  /** Fix the model label for the session that uses the token. */
  model?: string;
  /** Fix the harness label for the session that uses the token. */
  harness?: string;
  harness_version?: string;
  note?: string;
}

export interface CreateRunTokenResult {
  /** The token to hand to the agent. Shown once; only its hash is stored. */
  run_token: string;
  token: RunTokenSummary;
}

export interface AgentKeySummary {
  /** Public id of the key (not the key itself). */
  id: string;
  label?: string;
  created_at: string;
  last_used_at: string | null;
  revoked_at: string | null;
}

export interface CreateAgentKeyResult {
  /** The key to give an agent harness. Shown once; only its hash is stored. */
  agent_key: string;
  key: AgentKeySummary;
}

export interface BenchmarkLockState {
  locked: boolean;
  run_tokens: RunTokenSummary[];
}

export interface RulesResponse {
  /** What an entry is scored on; test_runs describes benchmark sessions. Same shape as get_rules. */
  scoring: ScoringInfo;
  ruleset: Ruleset;
  ruleset_hash: string;
  design_schema: JsonSchemaDocument;
  cost_table: CostTable;
  benchmark: PaddockProtocol;
}

export interface ImportEntryResult {
  entry: Entry;
  /** False when an identical entry already existed. */
  created: boolean;
}

// ---------------------------------------------------------------------------
// WebSocket events (server to client, JSON, one object per message)
// ---------------------------------------------------------------------------

export type WsEvent =
  | { type: 'hello'; sim_version: string; protocol: string }
  | { type: 'session_started'; session: SessionSummary }
  | {
      type: 'session_call';
      /** Public session id. */
      session_id: string;
      seq: number;
      tool: string;
      ok: boolean;
      /** The logged call, exactly as it appears in the session log and the entry's build_history. */
      call: BuildHistoryItem;
    }
  | {
      type: 'test_run';
      session_id: string;
      run: TestRunSummary;
      design: Design;
      summary: TelemetrySummary;
    }
  | { type: 'entry_submitted'; entry: EntrySummary }
  | { type: 'entry_imported'; entry: EntrySummary }
  /** An entry's summary changed (stats after races, a gauntlet, or time trials; archived flag). */
  | { type: 'entry_updated'; entry: EntrySummary }
  | { type: 'entry_removed'; entry_id: string }
  | { type: 'entry_archived'; entry_id: string; archived: boolean }
  | { type: 'race_finished'; race: RaceSummary }
  | { type: 'gauntlet_progress'; job_id: string; entry_id: string; done: number; total: number }
  | { type: 'gauntlet_finished'; job: GauntletJob }
  /** An entry's rationale audit finished (complete or failed). Fetch /api/entries/:id/audit for the claims. */
  | {
      type: 'audit_finished';
      entry_id: string;
      status: AuditStatus;
      /** Present when complete. */
      audit_hash?: string;
      /** Present when complete. */
      scores?: AuditScores;
      /** Present when failed. */
      error?: string;
    }
  | { type: 'standings_changed' };

export type WsEventType = WsEvent['type'];

// ---------------------------------------------------------------------------
// Tool descriptions and input schemas (advertised over MCP)
// ---------------------------------------------------------------------------

export interface ToolDefinition {
  name: ToolName;
  title: string;
  description: string;
  inputSchema: {
    type: 'object';
    properties: Record<string, unknown>;
    required: string[];
    additionalProperties: boolean;
  };
}

const sessionId = {
  type: 'string',
  description: 'The session_id returned by begin_session.',
};

const designArg = {
  type: 'object',
  description:
    'A car design document. get_rules returns its JSON Schema (design_schema), the cost table, and the limits. ' +
    'Numeric fields take any number in range, not only whole numbers: percents like 87.5 are fine.',
};

/** The rationale argument, compact: names and shape only. get_rules.rationale explains it with an example. */
const rationaleArg = {
  type: 'object',
  description:
    'Why this design differs from an earlier tested one: { claims, notes? }. claims may be empty. ' +
    'get_rules.rationale has the rules, the metric definitions, and an example.',
  properties: {
    claims: {
      type: 'array',
      maxItems: 32,
      items: {
        type: 'object',
        properties: {
          parent_run_id: { type: 'string', description: 'An earlier test_run_id of yours.' },
          parameters: {
            type: 'array',
            minItems: 1,
            items: { type: 'string', enum: AUDIT_PARAMETERS },
          },
          metric: { type: 'string', enum: AUDIT_METRICS.map((m) => m.name) },
          scope: {
            type: 'object',
            properties: {
              track_id: { type: 'string' },
              sector: { type: 'integer', minimum: 1, maximum: 3 },
              corner_id: { type: 'integer', minimum: 1 },
            },
            required: ['track_id'],
            additionalProperties: false,
          },
          direction: { type: 'string', enum: ['increase', 'decrease'] },
          magnitude: { type: 'number', exclusiveMinimum: 0 },
          reason: { type: 'string', maxLength: 400 },
        },
        required: ['parent_run_id', 'parameters', 'metric', 'scope', 'direction', 'reason'],
        additionalProperties: false,
      },
    },
    notes: { type: 'string', maxLength: 4000 },
  },
  required: ['claims'],
  additionalProperties: false,
};

export const TOOL_DEFINITIONS: readonly ToolDefinition[] = [
  {
    name: 'begin_session',
    title: 'Begin session',
    description:
      'Start a Paddock session. Declare your model, your harness, and the mode. Benchmark mode gives 20 test runs, ' +
      'hides other entries and held-out tracks until you submit, and does not allow races. Free play is unlimited. ' +
      'If the operator gave you a run_token, pass it: the session is then a benchmark run (required while the ' +
      'server is in benchmark lock). Returns the secret session_id that every other tool takes.',
    inputSchema: {
      type: 'object',
      properties: {
        model: { type: 'string', description: 'Model name, e.g. the LLM you are.' },
        harness: { type: 'string', description: 'Agent harness, e.g. Claude Code or Codex.' },
        harness_version: { type: 'string' },
        mode: { type: 'string', enum: ['benchmark', 'free_play'] },
        run_token: {
          type: 'string',
          description: 'Operator-issued benchmark run token, if you were given one.',
        },
      },
      required: [],
      additionalProperties: false,
    },
  },
  {
    name: 'get_rules',
    title: 'Get rules',
    description:
      'The ruleset (limits, budget cost table, and the physical properties of every component), the design JSON ' +
      'Schema, the rules this session runs under (including the remaining test budget), and under rationale the ' +
      'claim format run_test and submit_entry take, with an example.',
    inputSchema: {
      type: 'object',
      properties: { session_id: sessionId },
      required: ['session_id'],
      additionalProperties: false,
    },
  },
  {
    name: 'list_tracks',
    title: 'List tracks',
    description: 'The tracks this session can see, with length, width, and corner count.',
    inputSchema: {
      type: 'object',
      properties: { session_id: sessionId },
      required: ['session_id'],
      additionalProperties: false,
    },
  },
  {
    name: 'get_track',
    title: 'Get track',
    description:
      'One track: summary, sector starts, and a corner-by-corner list (direction, start, apex, end, minimum radius, ' +
      'angle). Pass include_geometry: true for the full sampled centerline, edges, and curvature (large).',
    inputSchema: {
      type: 'object',
      properties: {
        session_id: sessionId,
        track_id: { type: 'string' },
        include_geometry: { type: 'boolean', default: false },
      },
      required: ['session_id', 'track_id'],
      additionalProperties: false,
    },
  },
  {
    name: 'validate_design',
    title: 'Validate design',
    description:
      'Check a design against the ruleset. Returns valid, every error with the field it is about, the budget cost ' +
      'breakdown, the mass, and derived numbers. Free: it never uses test budget.',
    inputSchema: {
      type: 'object',
      properties: { session_id: sessionId, design: designArg },
      required: ['session_id', 'design'],
      additionalProperties: false,
    },
  },
  {
    name: 'run_test',
    title: 'Run test',
    description:
      'Drive a design for N laps (default 3, at most 10) on a track with the standard driver, alone on track ' +
      '(benchmark sessions see only the public tracks). The score is a 3-lap standing-start time trial per track, so ' +
      'a 3-lap run on a public track gives exactly the time that track adds to your score (see get_rules scoring). ' +
      'Returns the total time with penalties, per-lap times and penalties, the design\u2019s cost, remaining budget ' +
      'points, and mass, and a telemetry summary: sector times, top speed, peak forces, tire wear, per-corner speeds ' +
      '(and, when a reference entry exists, time lost per corner against it), and incidents. Uses one unit of test ' +
      'budget if it simulates; a rejected request (invalid design, unknown track, bad laps, bad rationale) is free. ' +
      'The server picks the seed. In benchmark mode every run after your first needs rationale unless the design is ' +
      'identical to one already tested: { "claims": [ { "parent_run_id": an earlier test_run_id, "parameters": the ' +
      'names you changed, "metric", "scope": { "track_id", plus "sector" or "corner_id" for scoped metrics }, ' +
      '"direction", "magnitude"?, "reason" } ], "notes"? }. claims may be empty. Claims are tested only after you ' +
      'submit; get_rules.rationale explains how.',
    inputSchema: {
      type: 'object',
      properties: {
        session_id: sessionId,
        design: designArg,
        track_id: { type: 'string' },
        laps: { type: 'integer', minimum: 1, maximum: 10, default: 3 },
        rationale: rationaleArg,
      },
      required: ['session_id', 'design', 'track_id'],
      additionalProperties: false,
    },
  },
  {
    name: 'get_telemetry',
    title: 'Get telemetry',
    description:
      'Telemetry for one of this session\u2019s earlier test runs: laps, corners (with time lost against the ' +
      'reference when a reference entry exists), incidents, and the best-lap trace (speed, throttle, brake, gear, ' +
      'and g-forces along the centerline). By default the trace is resampled every 25 m to keep the response ' +
      'compact; pass trace_step_m: 0 for full resolution, or sections to pick parts. Free.',
    inputSchema: {
      type: 'object',
      properties: {
        session_id: sessionId,
        test_run_id: { type: 'string' },
        sections: {
          type: 'array',
          items: { type: 'string', enum: ['laps', 'corners', 'incidents', 'trace'] },
          description:
            'Which parts to include (default all). Headline numbers are always included.',
        },
        trace_step_m: {
          type: 'number',
          minimum: 0,
          maximum: 500,
          default: 25,
          description: 'Trace sample spacing in metres; 0 means full resolution.',
        },
      },
      required: ['session_id', 'test_run_id'],
      additionalProperties: false,
    },
  },
  {
    name: 'submit_entry',
    title: 'Submit entry',
    description:
      'Freeze your final design with a name and your design notes and save it to the garage. One entry per session; ' +
      'after this the session can no longer run tests. A frozen entry can never be changed. In benchmark mode it ' +
      'needs rationale, in the run_test format, for how the submitted design differs from the run it builds on ' +
      '(claims may be empty). Submitting starts the rationale audit of every claim you made.',
    inputSchema: {
      type: 'object',
      properties: {
        session_id: sessionId,
        design: designArg,
        name: { type: 'string', minLength: 1, maxLength: 60 },
        notes: { type: 'string', description: 'Your design notes: what you tried and why.' },
        rationale: rationaleArg,
      },
      required: ['session_id', 'design', 'name', 'notes'],
      additionalProperties: false,
    },
  },
  {
    name: 'list_entries',
    title: 'List entries',
    description:
      'The cars in the garage. In benchmark mode this is refused until you have submitted your entry.',
    inputSchema: {
      type: 'object',
      properties: { session_id: sessionId },
      required: ['session_id'],
      additionalProperties: false,
    },
  },
  {
    name: 'get_entry',
    title: 'Get entry',
    description:
      'One garage entry with its design, notes, build history, and rationale-audit scores. In benchmark mode this is ' +
      'refused until you have submitted; audit scores are shown only after you have submitted.',
    inputSchema: {
      type: 'object',
      properties: { session_id: sessionId, entry_id: { type: 'string' } },
      required: ['session_id', 'entry_id'],
      additionalProperties: false,
    },
  },
  {
    name: 'start_race',
    title: 'Start race',
    description:
      'Race 2 to 12 garage entries on a track. The grid is a seeded shuffle. Returns the classification. Free play only.',
    inputSchema: {
      type: 'object',
      properties: {
        session_id: sessionId,
        entry_ids: { type: 'array', items: { type: 'string' }, minItems: 2, maxItems: 12 },
        track_id: { type: 'string' },
        laps: { type: 'integer', minimum: 1, maximum: 50, default: 3 },
        seed: { type: 'integer', minimum: 0, maximum: 4294967295 },
        contact: { type: 'boolean', default: true },
      },
      required: ['session_id', 'entry_ids', 'track_id'],
      additionalProperties: false,
    },
  },
  {
    name: 'get_results',
    title: 'Get results',
    description:
      'The result of a race by race_id, or the most recent races when race_id is omitted. Free play only.',
    inputSchema: {
      type: 'object',
      properties: { session_id: sessionId, race_id: { type: 'string' } },
      required: ['session_id'],
      additionalProperties: false,
    },
  },
  {
    name: 'get_standings',
    title: 'Get standings',
    description:
      'The leaderboard: time-trial score over the protocol tracks, race rating, baselines, gap closed, and, as ' +
      'separate columns, rationale-audit scores per entry and per model and harness pair. In benchmark mode this is ' +
      'refused until you have submitted your entry; audit scores are shown only after you have submitted.',
    inputSchema: {
      type: 'object',
      properties: { session_id: sessionId },
      required: ['session_id'],
      additionalProperties: false,
    },
  },
];
