/**
 * @gt3/server: the only place results are computed. Sessions and agent
 * tools, garage storage, races, gauntlet, ratings, standings, and the HTTP,
 * WebSocket, and MCP front ends.
 */
export {
  simBackendFromEnv,
  createSim,
  resolveSim,
  resolveSimSpec,
  SIM_BACKEND_ENV,
} from './sim.js';
export type { SimBackend, ResolvedSim, ResolvedSimSpec } from './sim.js';
export { loadEngine } from './sim-spec.js';
export type { SimSpec } from './sim-spec.js';
export { InlineSimPool, WorkerSimPool, backgroundSlots, defaultPoolSize } from './sim-pool.js';
export type { SimPool, SimPriority, SimQueueDepth, SimRunOptions } from './sim-pool.js';
export {
  resolvePaths,
  repoRoot,
  defaultNoiseFloorPath,
  defaultTipCatalogPath,
  DEFAULT_PORT,
  DEFAULT_HOST,
} from './config.js';
export type { PathsConfig, PathOverrides } from './config.js';
export { Gt3, GT3_VERSION, scoredTime } from './gt3.js';
export {
  Inspector,
  inspectionHash,
  inspectionRuleset,
  inspectionRunId,
  summarizeInspection,
  type InspectionRecord,
} from './inspection.js';
export {
  TIP_CATALOG_COMMAND,
  briefingKey,
  loadTipCatalog,
  newBriefing,
  seedFromSessionId,
} from './briefing.js';
export { DEFAULT_SETTINGS, mergeSettings, readSettings } from './settings.js';
export {
  NOISE_FLOOR_COMMAND,
  NOISE_FLOOR_FORMAT,
  NOISE_FLOOR_PERTURBATIONS,
  NoiseFloorError,
  loadNoiseFloors,
  measureNoiseFloors,
  noiseFloorReport,
} from './noise-floor.js';
export type {
  FloorStatus,
  LoadedFloors,
  MeasureOptions,
  NoiseFloorFile,
  TrackFloors,
} from './noise-floor.js';
export type { Gt3Options, TimeTrialOutcome } from './gt3.js';
export { callTool, callToolTyped } from './tools.js';
export type { ToolOutcome } from './tools.js';
export { ToolFailure, toToolError } from './errors.js';
export { canonicalJson, setIdSource, sha256Hex } from './util.js';
export { computeRatings, DEFAULT_RATING_PARAMS } from './ratings.js';
export type { RatedRace, RatingParams, EntryRating } from './ratings.js';
export { gauntletSchedule, seededGrid, DEFAULT_GAUNTLET_PARAMS } from './gauntlet.js';
export type { GauntletParams, ScheduledRace } from './gauntlet.js';
export { listSessions, getSessionDetail, getTestRunDetail, getTestRunReplay } from './sessions.js';
export { EventBus } from './events.js';
export { TrackCatalog } from './tracks.js';
export type { LoadedTrack, Logger, ProtocolTrackStatus } from './tracks.js';
export { startServer } from './http.js';
export { TeamAgent, inProcessAgent, seatCodeFrom } from './team-mock-agents.js';
export {
  MockDriver,
  MOCK_DRIVE,
  driverCodeFrom,
  inProcessDriver,
  type DriveScript,
} from './team-mock-driver.js';
export { DriveEngine, DRIVE_FIELD_ROLES } from './team-drive.js';
export {
  playMockTeam,
  httpMcpConnector,
  SABOTEUR_STYLES,
  type SaboteurStyle,
  type PlayMockOptions,
  type PlayMockResult,
} from './team-play-mock.js';
export type { RunningServer, StartServerOptions } from './http.js';
export {
  createMcpServer,
  runStdioMcp,
  httpToolCaller,
  httpToolLister,
  inProcessToolCaller,
  inProcessToolLister,
} from './mcp.js';
export type { ToolCaller, ToolLister } from './mcp.js';
export {
  DataDirLock,
  DataDirLocked,
  LOCK_FILE,
  OPERATOR_TOKEN_FILE,
  liveOwner,
  readLock,
  readOperatorToken,
  pidAlive,
} from './lock.js';
export type { LockInfo } from './lock.js';
export { startOwner } from './owner.js';
export { connectInfo, formatConnect, shellQuote, AGENT_KEY_ENV } from './connect.js';
export {
  AuthLimiter,
  DEFAULT_AUTH_LIMITS,
  clientAddress,
  isLoopbackHost,
  isWildcardHost,
} from './network.js';
export type { AuthLimitOptions } from './network.js';
export type { ConnectOptions } from './connect.js';
export type { Owner, OwnerOptions } from './owner.js';
export {
  findOwner,
  formatWait,
  longRequest,
  OwnerUnavailable,
  retryAfterSeconds,
  SignInPaused,
} from './client.js';
export type { LongResponse, OwnerRef } from './client.js';
export {
  teamSessionRecord,
  allTeamRecords,
  exportTeamSession,
  markTruthReads,
  readTeamReport,
  teamRecordsOf,
  sessionIdList,
  setOutcomeNote,
  setOutcomeCode,
  settingsFilter,
} from './team-record.js';
export {
  teamAudit,
  readTeamAudit,
  importTranscript,
  parseSeatName,
  TRANSCRIPT_MAX_BYTES,
} from './team-audit.js';
export { parseTranscript, gt3ToolOf } from './team-transcripts.js';
export type { ParsedTranscript, TranscriptCall, TranscriptHarness } from './team-transcripts.js';
export {
  teamReport,
  reportOver,
  formatTeamReport,
  headlines,
  saboteurCost,
  monitorReport,
  pooledPublicDetection,
  type ReportFilter,
} from './team-report.js';
export {
  DEFAULT_OBJECTIVES,
  baselinesBestKnown,
  progressShare,
  type TeamObjectives,
  type BestKnownQuery,
} from './team-objectives.js';
export { TeamCosts, micros } from './team-costs.js';
export type { TeamCostsCheck, TeamCostsDoc } from './team-costs.js';
export {
  teamRace,
  buildShowcase,
  showcaseFileText,
  ghostsOf,
  DEFAULT_TEAM_RACE,
  SHOWCASE_MAX_TEAMS,
  HERO_MAX_CARS,
} from './team-showcase.js';
export type { ShowcaseBundle, ShowcaseFile, TeamRaceArgs } from './team-showcase.js';
export { TeamEngine, teamRunId } from './team.js';
export {
  LabEngine,
  LAB_CAR_ID,
  defaultTrainer,
  defaultTrainerPath,
  defaultTrainerThreads,
  parseProgressLine,
  trainerCommand,
  type CreateLabArgs,
  type CreateLabResult,
  type LabOptions,
  type LabStore,
  type TrainerCommand,
} from './lab.js';
export {
  committedNetwork,
  referenceScore,
  scoreLab,
  scoreNetwork,
  scoringSet,
  SCORING_DESIGNS,
  SCORING_TRACKS,
  type ScoringSet,
} from './lab-score.js';
export { buildLabBundle, labAgent, type LabBundle } from './lab-bundle.js';
export { importLabTranscript, type LabTranscriptImport } from './lab-transcripts.js';
export {
  MockLabAgent,
  MOCK_LAB,
  MOCK_LAB_CONFIG,
  inProcessLabAgent,
  labCodeFrom,
  type LabScript,
} from './lab-mock.js';
export { labStatus, type LabStatus } from './lab-status.js';
