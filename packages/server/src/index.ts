/**
 * @paddock/server: the only place results are computed. Sessions and agent
 * tools, garage storage, races, gauntlet, ratings, standings, and the HTTP,
 * WebSocket, and MCP front ends.
 */
export { simBackendFromEnv, createSim, resolveSim, SIM_BACKEND_ENV } from './sim.js';
export type { SimBackend, ResolvedSim } from './sim.js';
export { resolvePaths, repoRoot, DEFAULT_PORT, DEFAULT_HOST } from './config.js';
export type { PathsConfig, PathOverrides } from './config.js';
export { Paddock, PADDOCK_VERSION, scoredTime } from './paddock.js';
export type { PaddockOptions, TimeTrialOutcome } from './paddock.js';
export { callTool, callToolTyped } from './tools.js';
export type { ToolOutcome } from './tools.js';
export { ToolFailure, toToolError } from './errors.js';
export { computeRatings, DEFAULT_RATING_PARAMS } from './ratings.js';
export type { RatedRace, RatingParams, EntryRating } from './ratings.js';
export { gauntletSchedule, seededGrid, DEFAULT_GAUNTLET_PARAMS } from './gauntlet.js';
export type { GauntletParams, ScheduledRace } from './gauntlet.js';
export { listSessions, getSessionDetail, getTestRunDetail, getTestRunReplay } from './sessions.js';
export { EventBus } from './events.js';
export { TrackCatalog } from './tracks.js';
export type { LoadedTrack, Logger } from './tracks.js';
export { startServer } from './http.js';
export type { RunningServer, StartServerOptions } from './http.js';
export { createMcpServer, runStdioMcp, httpToolCaller, inProcessToolCaller } from './mcp.js';
export type { ToolCaller } from './mcp.js';
