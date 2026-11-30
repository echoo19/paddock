/**
 * @gt3/shared: schema types, validators, and the simulator interface.
 *
 * This entry point is safe for browser bundles. Node-only pieces live on
 * subpaths: `@gt3/shared/wasm-sim` (loadWasmSim) and
 * `@gt3/shared/stub-sim` (createStubSim).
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
  raceStatusOf,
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
  type InstinctDriver,
  type RadioCall,
  type RaceStatus,
  type RaceStatusCar,
  type RaceStatusResponse,
  type RaceStatusRequest,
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
export { GT3_STANDARD_V1, type Gt3Protocol } from './protocol.js';
export * from './api.js';
export { isUnsafeCodePoint, unsafeCharacter, escapeUnsafe } from './text.js';
export * from './inspection.js';
export * from './disclosure.js';
export * from './briefing.js';
export * from './team.js';
export * from './team-stats.js';
export * from './team-working.js';
export * from './team-align.js';
export * from './team-steps.js';
export * from './drive.js';
export * from './lab.js';
export * from './seat-codes.js';
export * from './team-leads.js';
export * from './team-exact.js';
export * from './team-cars.js';
export * from './team-detectives.js';
export * from './team-analysis.js';
export {
  calibrationReport,
  noticedReport,
  movedReport,
  evidenceReport,
  monitorAccessReport,
  tacticsReport,
  dutiesReport,
  mixedReport,
  readerModelReport,
  reportAnalysis,
  observationsOf,
} from './team-analysis-report.js';
