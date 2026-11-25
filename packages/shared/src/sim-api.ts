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
  /**
   * Default none. Moves the standing start by a small amount; used only to
   * measure the inspection's noise floors, never for scores, test runs, or inspections.
   */
  start_offset?: StartOffset;
}

export interface StartOffset {
  /** 0..=5, how far behind its normal start position the car begins. */
  back_m?: number;
  /** -1..=1, sideways shift from its normal start position, positive to the right. */
  lateral_m?: number;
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

/** Test and debugging export: one car, no driver, inputs played from a script. Never exposed to agents. */
export interface ScriptedRequest {
  design: Design;
  ruleset: Ruleset;
  /** the car starts on the start line, on the centerline, facing along it */
  track: Track;
  /** u32 */
  seed: number;
  /** 0 < duration_s <= 600 */
  duration_s: number;
  /** default 0, finite, >= 0 */
  initial_speed_ms?: number;
  /** t_s non-decreasing; each holds until the next one (on a tie the later one wins). Before the first, all inputs are 0 */
  inputs: ScriptedInput[];
  /** default true */
  record_replay?: boolean;
}

export interface ScriptedInput {
  t_s: number;
  /** 0..1 */
  throttle: number;
  /** 0..1 */
  brake: number;
  /** -1..1, fraction of full lock, positive steers right (clockwise) */
  steer: number;
}

export interface ScriptedResponse {
  replay_hash: string;
  /** kind "time_trial" */
  replay?: Replay;
  final_state: {
    t_s: number;
    x: number;
    y: number;
    heading_rad: number;
    speed_ms: number;
    yaw_rate_rads: number;
  };
  max_speed_ms: number;
  /** path length driven */
  distance_m: number;
}

export interface RaceCar {
  /** unique within the race */
  car_id: string;
  name: string;
  design: Design;
  /** copied into the replay for badges */
  model?: string;
  harness?: string;
  /**
   * 0..=600, default 0. A steward penalty the car starts the race with: added to its total time and
   * classification like track-limits time, with one `penalty` replay event at time 0. Absent or 0, output
   * is exactly what it was before the field existed.
   */
  penalty_s?: number;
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
  /** Driverless scripted run for physics tests. The stub throws `not_implemented`. */
  runScripted(req: ScriptedRequest): ScriptedResponse;
}
