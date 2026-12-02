// schemas/SIM_API.md as TypeScript. Everything talks to the simulator through SimEngine.
import type {
  Command,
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
  /** Shifts the standing start slightly. Only for measuring noise floors. */
  start_offset?: StartOffset;
  /** Absent means the standard driver. */
  driver?: InstinctDriver;
}

export interface StartOffset {
  /** 0..=5 */
  back_m?: number;
  /** -1..=1, positive to the right */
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
  /** > 0. Stop at the first step at or after this time and return a RaceStatus instead of a result. */
  stop_at_s?: number;
}

/** A car driven by the instinct network. At most one per race. */
export interface InstinctDriver {
  kind: 'instinct';
  /** t_s strictly increasing. Before the first call "balanced" is in force. */
  radio: RadioCall[];
  /** A `gt3-instinct-2` weights file. Absent means the built-in network. */
  network?: string;
}

export interface RadioCall {
  /** >= 0. Takes effect at the first step at or after t_s. */
  t_s: number;
  command: Command;
}

export interface RaceStatusCar {
  car_id: string;
  /** 1-based, by progress */
  position: number;
  /** laps completed */
  lap: number;
  /** lap * length + distance into the lap */
  progress_m: number;
  /** to the car one place ahead, null for the leader */
  gap_ahead_s: number | null;
  /** to the car one place behind, null for the last car */
  gap_behind_s: number | null;
  last_lap_s: number | null;
  best_lap_s: number | null;
  /** 0-100, mean of the axle's two tires */
  tire_wear_pct: { front: number; rear: number };
  finished: boolean;
  retired: boolean;
  incidents: { contact: number; spin: number; off_track: number; penalty: number };
  /** the instinct car only */
  command?: Command;
}

/** Every car at stop_at_s, in grid order. */
export interface RaceStatus {
  t_s: number;
  cars: RaceStatusCar[];
}

export type RaceStatusRequest = RaceRequest & { stop_at_s: number };

export interface RaceStatusResponse {
  status: RaceStatus;
}

/** Debug export: one car, no driver, scripted inputs. Never exposed to agents. */
export interface ScriptedRequest {
  design: Design;
  ruleset: Ruleset;
  /** starts on the line, on the centerline, facing along it */
  track: Track;
  /** u32 */
  seed: number;
  /** 0 < duration_s <= 600 */
  duration_s: number;
  /** default 0, finite, >= 0 */
  initial_speed_ms?: number;
  /** t_s non-decreasing; each holds until the next (later wins a tie). Inputs are 0 before the first. */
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
   * 0..=600, default 0. Added to total time like track-limits time, with one
   * `penalty` replay event at t = 0. Absent or 0 leaves output byte-identical.
   */
  penalty_s?: number;
  /** Absent means the standard driver. */
  driver?: InstinctDriver;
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

/** `run_race` with `stop_at_s` (SIM_API.md "Stopping early"). */
export function raceStatusOf(sim: SimEngine, req: RaceStatusRequest): RaceStatus {
  const out: Partial<RaceStatusResponse> = sim.runRace(req);
  if (!out || typeof out !== 'object' || !out.status || !Array.isArray(out.status.cars))
    throw new SimError(
      'not_implemented',
      'This simulator build gives no race status for stop_at_s. Rebuild it with scripts/build-wasm.sh.',
    );
  return out.status;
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

export type SimEnvelope<T> =
  { ok: true; value: T } | { ok: false; error: { code: SimErrorCode; message: string } };

/** Synchronous and typed. Methods throw SimError with the envelope's code. */
export interface SimEngine {
  /** The stub returns `0.0.0-stub`. */
  version(): string;
  /** An invalid design is a normal result with `valid: false`, not an error. */
  validateDesign(design: unknown, ruleset: Ruleset): ValidationResult;
  trackGeometry(track: Track): TrackGeometry;
  generateTrack(seed: number): Track;
  theoreticalLap(req: TheoreticalLapRequest): TheoreticalLapResponse;
  runTimeTrial(req: TimeTrialRequest): TimeTrialResponse;
  runRace(req: RaceStatusRequest): RaceStatusResponse;
  runRace(req: RaceRequest): RaceResponse;
  /** The stub throws `not_implemented`. */
  runScripted(req: ScriptedRequest): ScriptedResponse;
}
