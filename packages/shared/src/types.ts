/**
 * Generated schema types plus short names for the nested shapes that other
 * packages pass around. Every alias here is derived from a generated type.
 */
import type {
  Entry,
  RaceResult,
  Replay,
  Telemetry,
  TrackGeometry,
  ValidationResult,
} from './generated/types.js';

export type * from './generated/types.js';

export type BuildHistoryItem = Entry['build_history'][number];
export type EntryAgent = Entry['agent'];
export type ClassificationRow = RaceResult['classification'][number];
export type FastestLap = NonNullable<RaceResult['fastest_lap']>;
export type ReplayCar = Replay['cars'][number];
export type ReplayEvent = Replay['events'][number];
export type ReplayEventType = ReplayEvent['type'];
export type TelemetryLap = Telemetry['laps'][number];
export type TelemetryCorner = Telemetry['corners'][number];
export type TelemetryTrace = NonNullable<Telemetry['trace']>;
export type TrackCorner = TrackGeometry['corners'][number];
export type DesignError = ValidationResult['errors'][number];
export type DesignErrorCode = DesignError['code'];
export type CostLine = ValidationResult['cost']['breakdown'][number];
