/**
 * The simulator API from schemas/SIM_API.md, as TypeScript. The server, CLI,
 * and baselines talk to the simulator only through SimEngine.
 */
import type {
  Design,
  RaceResult,
  Replay,
  Ruleset,
  Telemetry,
  Track,
  TrackGeometry,
  ValidationResult,
} from './generated/types.js';

export interface TheoreticalLapRequest {
  design: Design;
  ruleset: Ruleset;
  track: Track;
}

export interface TimeTrialRequest {
  design: Design;
  ruleset: Ruleset;
  track: Track;
  /** 1..=50 */
  laps: number;
  /** u32 */
  seed: number;
  /** default true */
  record_replay?: boolean;
  /** default "car" */
  car_id?: string;
  /** default design.cosmetic.name or "Car" */
  name?: string;
}

export interface RaceRequest {
  /** 2..=12, in grid order, pole first */
  cars: RaceCar[];
  ruleset: Ruleset;
  track: Track;
  /** 1..=50 */
  laps: number;
  /** u32 */
  seed: number;
  /** default true. false means ghost cars */
  contact?: boolean;
  /** default true */
  record_replay?: boolean;
}

export interface RaceCar {
  /** unique within the race */
  car_id: string;
  name: string;
  design: Design;
  /** copied into the replay for badges */
  model?: string;
  harness?: string;
}

export interface TheoreticalLapResponse {
  lap_time_s: number;
}

export interface TimeTrialResponse {
  telemetry: Telemetry;
  replay?: Replay;
}

export interface RaceResponse {
  result: RaceResult;
  replay?: Replay;
}

/** Error codes of the envelope `{ ok: false, error: { code, message } }`. */
export const simErrorCodes = [
  'invalid_request',
  'invalid_design',
  'invalid_track',
  'invalid_ruleset',
  'not_implemented',
  'internal',
] as const;

export type SimErrorCode = (typeof simErrorCodes)[number];

export function isSimErrorCode(value: unknown): value is SimErrorCode {
  return typeof value === 'string' && (simErrorCodes as readonly string[]).includes(value);
}

/** Thrown by every SimEngine method when the simulator returns `ok: false`. */
export class SimError extends Error {
  readonly code: SimErrorCode;
  constructor(code: SimErrorCode, message: string) {
    super(message);
    this.name = 'SimError';
    this.code = code;
  }
}

/** What every simulator export returns, before unwrapping. */
export type SimEnvelope<T> =
  { ok: true; value: T } | { ok: false; error: { code: SimErrorCode; message: string } };

/**
 * Typed, synchronous interface over the simulator exports. Methods return parsed
 * objects and throw SimError with the envelope's code.
 */
export interface SimEngine {
  /** Simulator semver, e.g. `0.1.0`. The stub returns `0.0.0-stub`. */
  version(): string;
  /** Accepts any value as the design. An invalid design is a normal result with `valid: false`. */
  validateDesign(design: unknown, ruleset: Ruleset): ValidationResult;
  trackGeometry(track: Track): TrackGeometry;
  /** Returns a Track with `kind: "generated"`. */
  generateTrack(seed: number): Track;
  theoreticalLap(req: TheoreticalLapRequest): TheoreticalLapResponse;
  runTimeTrial(req: TimeTrialRequest): TimeTrialResponse;
  runRace(req: RaceRequest): RaceResponse;
}
