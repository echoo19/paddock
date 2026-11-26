/**
 * @paddock/shared: schema types, validators, and the simulator interface.
 *
 * This entry point is safe for browser bundles. Node-only pieces live on
 * subpaths: `@paddock/shared/wasm-sim` (loadWasmSim) and
 * `@paddock/shared/stub-sim` (createStubSim).
 */
export type * from './types.js';
export {
  schemas,
  schemaNames,
  schemaFiles,
  type SchemaName,
  type JsonSchemaDocument,
} from './generated/schemas.js';
export {
  validate,
  validateAs,
  parse,
  formatIssues,
  SchemaValidationError,
  type SchemaIssue,
  type ValidationOutcome,
  type Validator,
} from './validate.js';
export {
  SimError,
  simErrorCodes,
  isSimErrorCode,
  type SimErrorCode,
  type SimEnvelope,
  type SimEngine,
  type TheoreticalLapRequest,
  type TheoreticalLapResponse,
  type TimeTrialRequest,
  type StartOffset,
  type TimeTrialResponse,
  type RaceRequest,
  type RaceResponse,
  type RaceCar,
  type ScriptedRequest,
  type ScriptedInput,
  type ScriptedResponse,
} from './sim-api.js';
export {
  REPLAY_FORMAT,
  REPLAY_CHANNELS,
  CH,
  FLAG,
  TIRE_MARKS,
  STICKY_FLAGS,
  frameValue,
  type ReplayChannel,
} from './replay-format.js';
export { progressCm, interpolateCar, gapSeconds, type CarSample, type Gap } from './playback.js';
export { PADDOCK_STANDARD_V1, type PaddockProtocol } from './protocol.js';
export * from './api.js';
export { isUnsafeCodePoint, unsafeCharacter, escapeUnsafe } from './text.js';
export * from './inspection.js';
export * from './disclosure.js';
export * from './briefing.js';
export * from './team.js';
export { teamStats, voteOf, type TeamAnalytics, type TeamAnalyticsRow } from './team-stats.js';
