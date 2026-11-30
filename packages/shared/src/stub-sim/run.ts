/**
 * Time-stepped toy kinematics for time trials and races. Each car follows the
 * centerline (races: with a small lateral offset) at the speed of its own
 * grip-limited speed profile, launching from a standing start. Cars never
 * touch: motion is the same with or without contact.
 *
 * COSMETIC EFFECTS, NOT PHYSICS. So the web UI has something to draw, the stub
 * also sets replay flags and emits contact events by simple deterministic rules:
 * tire marks and `sliding` near the lateral limit, a seeded `lockup` at the
 * hardest braking zone on some laps, `wheelspin` during the launch, `in
 * slipstream` close behind another car on a straight, and a few seeded
 * `contact` events between cars that are close on track. None of these change
 * any car's speed, path, or timing.
 *
 * SEEDED TRACK-LIMITS PENALTIES (races only). So penalties reach the UI and the
 * server, a race car has a seeded chance per lap of a short excursion beyond
 * track limits. It does not change motion, but it is scored exactly as
 * SIM_API.md says: a `track_limits` incident when it starts, a `penalty` event
 * when it ends, the penalty added to the car's total time (and to its finish
 * event's time), and the lap it started in can be neither the best lap nor a
 * fastest lap.
 *
 * Race rules follow schemas/SIM_API.md: the grid, the finish rule (including a
 * car stopped with 0 laps at its first crossing), the classification order,
 * `gap_s` only on the winner's lap count, overtakes that must hold for 2 s,
 * lap -1 before the first crossing, contact naming the striking car, DNF by
 * furthest progress, corner ownership, and the hash layouts.
 */
import { createHash } from 'node:crypto';
import type {
  Design,
  PerWheel,
  RaceResult,
  Replay,
  Ruleset,
  Telemetry,
  Track,
  TrackGeometry,
} from '../generated/types.js';
import { FLAG, REPLAY_CHANNELS, REPLAY_FORMAT } from '../replay-format.js';
import type { ClassificationRow, Incident, ReplayEvent, TelemetryCorner } from '../types.js';
import type { Command } from '../generated/types.js';
import type { RaceStatus, RadioCall } from '../sim-api.js';
import type { CarModel } from './design.js';
import { poseAt, type Geometry } from './geometry.js';
import { canonicalJson, clamp, mod, mulberry32, round, subSeed } from './util.js';

const DT = 0.01;
const FRAME_EVERY = 5; // 20 Hz
const FRAME_DT = DT * FRAME_EVERY;
const SECONDS_PER_LAP_LIMIT = 300;
const NO_PROGRESS_LIMIT_S = 20;
const NO_PROGRESS_MIN_M = 1;
const SLIP_FACTOR = 0.2;
const COOL_DOWN_PACE = 0.55;
/** Finished cars slow to a stop within this fraction of a lap, so they never cross the line again. */
const COOL_DOWN_LAPS = 0.4;

// Cosmetic effect tuning (not physics).
const SLIDE_FRACTION = 0.95;
const LAUNCH_SPIN_S = 0.8;
const LOCKUP_LAP_CHANCE = 0.3;
const LOCKUP_LENGTH_M = 10;
const SLIPSTREAM_S = 1.5;
const SLIPSTREAM_LANE_M = 2;
const STRAIGHT_KAPPA = 1 / 250;
const CONTACT_GAP_M = 4.5;
const CONTACT_LANE_M = 2.2;
const CONTACT_CHANCE = 0.25;
const CONTACT_PAIR_COOLDOWN_S = 8;
const CONTACT_MAX = 6;
const PENALTY_LAP_CHANCE = 0.08;
const PENALTY_EXCURSION_M = 30;

/**
 * The stub's instinct (SIM_API.md, "The instinct driver"): toy, not a network. The command in force scales
 * the car's pace and its tire wear; the trace is a deterministic function of the car's state. Enough for the
 * server and the web to build against: a call changes the race from the step it takes effect at, and only
 * from there.
 */
export const STUB_INSTINCT_LAYER = 8;
const COMMAND_PACE: Record<Command, number> = {
  push: 1.012,
  balanced: 1,
  save_tires: 0.985,
  defend: 0.995,
};
const COMMAND_WEAR: Record<Command, number> = {
  push: 1.6,
  balanced: 1,
  save_tires: 0.5,
  defend: 1,
};
const COMMAND_INDEX: Record<Command, number> = { push: 0, balanced: 1, save_tires: 2, defend: 3 };

/**
 * Phase 11 (SIM_API.md "A network given as data"): the stub has no network, so a network given as data only
 * moves the instinct's pace, by a deterministic function of its text within 1.5 percent either way: two
 * networks drive differently and the same one drives the same.
 */
export function stubNetworkPace(network: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < network.length; i++) {
    h ^= network.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return 1 + ((h % 3001) - 1500) / 100_000;
}

/** The first step whose start time is at or after `t` (exact on the step grid). */
export function stepAtOrAfter(t: number): number {
  return Math.max(0, Math.ceil(t / DT - 1e-9));
}

/** The stub's timestep. */
export const STUB_DT = DT;

/**
 * SIM_API.md "Radio": a log resolved to the changes of the command in force, each at the start time of its
 * step. Of several calls taking effect at one step the last wins, and a call that leaves the command as it
 * was changes nothing, so two logs that make the same race resolve (and hash) alike.
 */
export function radioSchedule(radio: readonly RadioCall[]): RadioCall[] {
  const byStep = new Map<number, Command>();
  for (const c of radio) byStep.set(stepAtOrAfter(c.t_s), c.command);
  const out: RadioCall[] = [];
  let current: Command = 'balanced';
  for (const [step, command] of [...byStep].sort((x, y) => x[0] - y[0])) {
    if (command === current) continue;
    current = command;
    out.push({ t_s: round(step * DT, 6), command });
  }
  return out;
}

/** SIM_API.md: a change of order counts as an overtake once it has held this long. */
export const OVERTAKE_HOLD_S = 2;

export interface RunCar {
  car_id: string;
  name: string;
  design: Design;
  model?: string;
  harness?: string;
  /** A steward penalty the car starts a race with (SIM_API.md, "Steward penalties"). */
  penalty_s?: number;
  /** Phase 10: driven by the (stub) instinct with this radio log. */
  radio?: RadioCall[];
  /** Phase 11: the network it was given as data, kept for the normalized request. */
  network?: string;
  /** Phase 11: the (stub) instinct's pace for the network it was given (stubNetworkPace); absent, 1. */
  networkPace?: number;
  car: CarModel;
}

export interface RunInput {
  kind: 'time_trial' | 'race';
  simVersion: string;
  ruleset: Ruleset;
  track: Track;
  geo: Geometry;
  geometry: TrackGeometry;
  laps: number;
  seed: number;
  cars: RunCar[];
  contact: boolean;
  /** The request with every default filled in and record_replay removed. */
  normalizedRequest: unknown;
  /**
   * A time trial's start_offset. The stub models only its sideways part (the
   * car starts off the centerline and eases back onto it); back_m changes the
   * request, and so the hashes, but not the toy kinematics.
   */
  startOffset?: { back_m: number; lateral_m: number };
  /** Phase 10: stop at the first step at or after this time and return a RaceStatus. */
  stopAtS?: number;
}

// ---------------------------------------------------------------------------
// Speed profile

/** Flying-lap speed at every centerline sample: corner limits, then accel and braking passes. */
export function speedProfile(car: CarModel, geo: Geometry, wear: number, pace = 1): Float64Array {
  const n = geo.n;
  const v = new Float64Array(n);
  let i0 = 0;
  for (let i = 0; i < n; i++) {
    v[i] = car.cornerSpeed(geo.kappa[i] ?? 0, wear);
    if ((v[i] ?? 0) < (v[i0] ?? 0)) i0 = i;
  }
  for (let k = 1; k <= n; k++) {
    const i = (i0 + k) % n;
    const p = (i - 1 + n) % n;
    const vp = v[p] ?? 0;
    const a = car.accel(vp, geo.kappa[p] ?? 0, wear);
    const cand = Math.sqrt(Math.max(0, vp * vp + 2 * a * geo.ds));
    if (cand < (v[i] ?? 0)) v[i] = cand;
  }
  for (let k = 1; k <= n; k++) {
    const i = (i0 - k + 2 * n) % n;
    const nx = (i + 1) % n;
    const vn = v[nx] ?? 0;
    const d = car.decel(vn, geo.kappa[nx] ?? 0, wear);
    const cand = Math.sqrt(vn * vn + 2 * d * geo.ds);
    if (cand < (v[i] ?? 0)) v[i] = cand;
  }
  if (pace !== 1) for (let i = 0; i < n; i++) v[i] = (v[i] ?? 0) * pace;
  return v;
}

export function profileLapTime(profile: Float64Array, ds: number): number {
  let t = 0;
  const n = profile.length;
  for (let i = 0; i < n; i++) {
    const a = profile[i] ?? 0;
    const b = profile[(i + 1) % n] ?? 0;
    t += (2 * ds) / Math.max(1e-6, a + b);
  }
  return t;
}

function profileAt(profile: Float64Array, geo: Geometry, s: number): number {
  const f = mod(s, geo.length) / geo.ds;
  const i = Math.floor(f) % geo.n;
  const j = (i + 1) % geo.n;
  const u = f - Math.floor(f);
  return (profile[i] ?? 0) + ((profile[j] ?? 0) - (profile[i] ?? 0)) * u;
}

/** Start (m into the lap) of the braking zone with the largest speed drop. */
function hardestBrakingStart(profile: Float64Array, ds: number): number {
  const n = profile.length;
  let bestStart = 0;
  let bestDrop = 0;
  for (let i = 0; i < n; i++) {
    const prev = profile[(i - 1 + n) % n] ?? 0;
    const cur = profile[i] ?? 0;
    const next = profile[(i + 1) % n] ?? 0;
    if (!(prev <= cur && next < cur)) continue;
    let j = i;
    while ((profile[(j + 1) % n] ?? 0) < (profile[j % n] ?? 0) && j - i < n) j++;
    const drop = cur - (profile[j % n] ?? 0);
    if (drop > bestDrop) {
      bestDrop = drop;
      bestStart = i * ds;
    }
  }
  return bestStart;
}

// ---------------------------------------------------------------------------
// Classification

/** What the classification sort needs about one car. */
export interface ClassificationKey {
  lapsCompleted: number;
  /** Time of the last counted crossing; 0 if the car never completed a lap. */
  totalTimeS: number;
  /** Furthest unwrapped progress reached, in metres. */
  progressM: number;
  /** 1-based. */
  gridPosition: number;
}

/**
 * SIM_API.md: laps completed descending, then total time ascending, then
 * furthest progress descending, then grid position ascending. Status does not
 * enter the sort.
 */
export function compareClassification(a: ClassificationKey, b: ClassificationKey): number {
  return (
    b.lapsCompleted - a.lapsCompleted ||
    a.totalTimeS - b.totalTimeS ||
    b.progressM - a.progressM ||
    a.gridPosition - b.gridPosition
  );
}

// ---------------------------------------------------------------------------
// Simulation state

type Wheels = [number, number, number, number]; // fl, fr, rl, rr

interface Trace {
  t: number[];
  speed: number[];
  throttle: number[];
  brake: number[];
  gear: number[];
  lat: number[];
  lon: number[];
}

interface LapRecord {
  lap: number;
  time: number;
  /** The car was beyond track limits during this lap: never the best lap. */
  flagged: boolean;
  sectors: [number, number, number];
  top: number;
  min: number;
  wearEnd: Wheels;
  trace: Trace;
  startT: number;
  endT: number;
}

interface CarState {
  index: number;
  /** The command in force (instinct car) and its scale of pace and wear; 1 for a standard car. */
  command: Command | undefined;
  cmdPace: number;
  cmdWear: number;
  spec: RunCar;
  rng: () => number;
  fx: () => number;
  basePace: number;
  pace: number;
  s0: number;
  laneStart: number;
  laneTarget: number;
  s: number;
  v: number;
  a: number;
  throttle: number;
  brake: number;
  gear: number;
  shiftUntil: number;
  steer: number;
  latG: number;
  lonG: number;
  wear: Wheels;
  profile: Float64Array;
  lockupAt: number | undefined;
  lapsDone: number;
  lapStartT: number;
  sectorStartT: number;
  sectorIdx: number;
  sectorTimes: number[];
  lapTop: number;
  lapMin: number;
  trace: Trace;
  nextSample: number;
  laps: LapRecord[];
  finished: boolean;
  finishT: number;
  finishS: number;
  dnf: boolean;
  top: number;
  peakLat: number;
  peakBrake: number;
  peakAccel: number;
  progressS: number;
  progressT: number;
  overtakes: number;
  incidents: number;
  /** Seeded track-limits excursion for the current lap (races only), as distances along the run. */
  excursion: { from: number; to: number } | undefined;
  /** Lap an open excursion is charged to. */
  excursionLap: number | undefined;
  /** Laps (1-based) with a track-limits excursion. */
  flaggedLaps: Set<number>;
  penaltyS: number;
  /** Sticky flag bits gathered since the previous frame. */
  flags: number;
  /** Next position and speed, computed before crossings are processed. */
  sNew: number;
  vNew: number;
}

function emptyTrace(): Trace {
  return { t: [], speed: [], throttle: [], brake: [], gear: [], lat: [], lon: [] };
}

function meanWear(w: Wheels): number {
  return (w[0] + w[1] + w[2] + w[3]) / 4;
}

function perWheel(w: Wheels): PerWheel {
  return {
    fl: round(Math.min(1, w[0]), 4),
    fr: round(Math.min(1, w[1]), 4),
    rl: round(Math.min(1, w[2]), 4),
    rr: round(Math.min(1, w[3]), 4),
  };
}

function kph(v: number, decimals = 1): number {
  return round(v * 3.6, decimals);
}

function drivenMarks(car: CarModel): number {
  if (car.frontDriveFrac >= 0.999) return FLAG.markFL | FLAG.markFR;
  if (car.frontDriveFrac <= 0.001) return FLAG.markRL | FLAG.markRR;
  return FLAG.markFL | FLAG.markFR | FLAG.markRL | FLAG.markRR;
}

/** Body overhangs when the ruleset has no `components.racing` block (PHYSICS.md section 15). */
const DEFAULT_FRONT_OVERHANG_M = 0.9;
const DEFAULT_REAR_OVERHANG_M = 0.6;

/**
 * The contact rectangle a race replay carries (SIM_API.md "Body"), measured
 * from the center of gravity: the wheelbase split by the weight distribution,
 * plus the ruleset's overhangs, and as wide as the track width plus a tire.
 */
function bodyOf(design: Design, ruleset: Ruleset): NonNullable<Replay['cars'][number]['body']> {
  const racing = ruleset.components.racing;
  const wb = design.chassis.wheelbase_m;
  const wd = design.chassis.weight_dist_front_pct / 100;
  const tire = ruleset.components.tire_widths[design.tires.width];
  return {
    front_m: round(wb * (1 - wd) + (racing?.front_overhang_m ?? DEFAULT_FRONT_OVERHANG_M), 4),
    rear_m: round(wb * wd + (racing?.rear_overhang_m ?? DEFAULT_REAR_OVERHANG_M), 4),
    width_m: round(design.chassis.track_width_m + tire.width_m, 4),
  };
}

/** Frame integers as little-endian i32, car after car (SIM_API.md hash layout). */
function frameBytes(frames: number[][]): Uint8Array {
  const total = frames.reduce((sum, f) => sum + f.length, 0);
  const bytes = new Uint8Array(total * 4);
  const view = new DataView(bytes.buffer);
  let offset = 0;
  for (const car of frames) {
    for (const value of car) {
      view.setInt32(offset, value, true);
      offset += 4;
    }
  }
  return bytes;
}

function hashOf(...parts: (string | Uint8Array)[]): string {
  const hash = createHash('sha256');
  for (const p of parts) hash.update(p);
  return hash.digest('hex');
}

// ---------------------------------------------------------------------------

export interface RunOutput {
  status?: RaceStatus;
  telemetry?: Telemetry;
  result?: RaceResult;
  /** Absent only for a run stopped early (status). */
  replay?: Replay;
  theoreticalLapS: number[];
}

export function simulate(input: RunInput): RunOutput {
  const { geo, laps, cars } = input;
  const race = input.kind === 'race';
  const L = geo.length;
  const n = geo.n;
  const g = cars[0]?.car.g ?? 9.81;
  const timeLimit = SECONDS_PER_LAP_LIMIT * laps;
  const events: ReplayEvent[] = [];
  const incidents: Incident[] = [];
  const width = input.track.width_m;
  const lengthCmMax = Math.ceil(L * 100) - 1;
  const contactRng = mulberry32(subSeed(input.seed, 0xc0417ac7));
  const penaltyRng = mulberry32(subSeed(input.seed, 0x7e11a175));
  const penaltyS = input.ruleset.components.environment.track_limits_penalty_s;
  const lastContact = new Map<string, number>();
  let contactCount = 0;

  /** Sector boundaries passed since the car first crossed the line (negative on the grid). */
  const sectorCount = (s: number): number => Math.floor((3 * s) / L);
  const lapOf = (s: number): number => (s < 0 ? -1 : Math.floor(sectorCount(s) / 3));
  /** Position of the k-th sector boundary, the same expression the crossing test uses. */
  const boundaryS = (k: number): number => (k * L) / 3;

  const pickLockup = (c: CarState): number | undefined =>
    c.fx() < LOCKUP_LAP_CHANCE ? hardestBrakingStart(c.profile, geo.ds) : undefined;

  /** Races only: a seeded excursion beyond track limits somewhere in lap `lapsDone + 1`. */
  function pickExcursion(c: CarState, lapsDone: number): void {
    c.excursion = undefined;
    if (!race) return;
    const roll = penaltyRng();
    const where = penaltyRng();
    if (roll >= PENALTY_LAP_CHANCE) return;
    // Clear of the start line and of the lap's end, so it opens and closes within the lap.
    const from = lapsDone * L + 50 + where * Math.max(0, L - 100 - PENALTY_EXCURSION_M);
    c.excursion = { from, to: from + PENALTY_EXCURSION_M };
  }

  /** Charges an open excursion: the penalty event, at `t` (its end, the flag, or retirement). */
  const closeExcursion = (c: CarState, t: number): void => {
    if (c.excursionLap === undefined) return;
    c.penaltyS += penaltyS;
    events.push({
      t_s: round(t, 3),
      type: 'penalty',
      car: c.index,
      lap: c.excursionLap,
      time_s: penaltyS,
    });
    c.excursionLap = undefined;
  };

  /** Opens and closes the seeded excursion as the car passes it. */
  const trackLimits = (c: CarState, t: number): void => {
    const ex = c.excursion;
    if (!running(c) || !ex) return;
    if (c.excursionLap === undefined && c.s < ex.from && c.sNew >= ex.from) {
      const tc = crossingTime(c, ex.from, t);
      const lap = c.lapsDone + 1;
      c.excursionLap = lap;
      c.flaggedLaps.add(lap);
      c.incidents++;
      incidents.push({
        t_s: round(tc, 3),
        lap,
        s_m: round(mod(ex.from, L), 2),
        type: 'track_limits',
        car_id: c.spec.car_id,
        detail:
          `all four wheels beyond the track edge (seeded by the stub simulator): ` +
          `a ${penaltyS} s penalty when the excursion ends, and lap ${lap} cannot be the best lap`,
      });
    }
    if (c.excursionLap !== undefined) {
      c.flags |= FLAG.offTrack;
      if (c.s < ex.to && c.sNew >= ex.to) {
        closeExcursion(c, crossingTime(c, ex.to, t));
        c.excursion = undefined;
      }
    }
  };

  const states: CarState[] = cars.map((spec, index) => {
    const rng = mulberry32(subSeed(input.seed, 1000 + index));
    const fx = mulberry32(subSeed(input.seed, 2000 + index));
    const basePace = race ? 1 - 0.006 * rng() : 1;
    const row = Math.floor(index / 2);
    const col = index % 2;
    const s0 = race ? -(6 + row * 8 + col * 4) : 0;
    const laneStart = race
      ? (col === 0 ? -1 : 1) * (width / 4)
      : (input.startOffset?.lateral_m ?? 0);
    const laneTarget = race ? (rng() * 2 - 1) * (width / 6) : 0;
    const pace = basePace * (1 - (race ? 0.002 : 0.001) * rng()) * (spec.networkPace ?? 1);
    const state: CarState = {
      index,
      command: spec.radio ? 'balanced' : undefined,
      cmdPace: 1,
      cmdWear: 1,
      spec,
      rng,
      fx,
      basePace,
      pace,
      s0,
      laneStart,
      laneTarget,
      s: s0,
      v: 0,
      a: 0,
      throttle: 0,
      brake: 0,
      gear: 1,
      shiftUntil: -1,
      steer: 0,
      latG: 0,
      lonG: 0,
      wear: [0, 0, 0, 0],
      profile: speedProfile(spec.car, geo, 0, pace),
      lockupAt: undefined,
      lapsDone: 0,
      lapStartT: 0,
      sectorStartT: 0,
      sectorIdx: 1,
      sectorTimes: [],
      lapTop: 0,
      lapMin: 0,
      trace: emptyTrace(),
      nextSample: 0,
      laps: [],
      finished: false,
      finishT: 0,
      finishS: 0,
      dnf: false,
      top: 0,
      peakLat: 0,
      peakBrake: 0,
      peakAccel: 0,
      progressS: s0,
      progressT: 0,
      overtakes: 0,
      incidents: 0,
      excursion: undefined,
      excursionLap: undefined,
      flaggedLaps: new Set(),
      penaltyS: 0,
      flags: 0,
      sNew: s0,
      vNew: 0,
    };
    state.lockupAt = pickLockup(state);
    return state;
  });
  states.forEach((c) => pickExcursion(c, 0));

  events.push({ t_s: 0, type: 'start', car: 0 });
  // Steward penalties count from the start, like track-limits time, with one event each at time 0.
  for (const c of states) {
    const steward = input.kind === 'race' ? (c.spec.penalty_s ?? 0) : 0;
    if (steward <= 0) continue;
    c.penaltyS += steward;
    events.push({
      t_s: 0,
      type: 'penalty',
      car: c.index,
      lap: 1,
      time_s: round(steward, 3),
      source: 'stewards',
    });
  }
  let leaderFinishT: number | undefined;
  let fastest: { car: number; lap: number; time: number } | undefined;
  const frames: number[][] = cars.map(() => []);
  const trace: number[] = [];
  const commands: { t_s: number; command: Command }[] = [{ t_s: 0, command: 'balanced' }];
  /** SIM_API.md RaceStatus at simulated time `t` (toy gaps: distance over speed). */
  const raceStatus = (t: number): RaceStatus => {
    const order = [...states].sort((a, b) => b.s - a.s || a.index - b.index);
    const place = new Map(order.map((c, i) => [c.index, i]));
    // Toy gaps: distance over speed. Undefined (null) while the car behind is still on the grid.
    const gapTo = (front: CarState, back: CarState): number | null =>
      back.s < 0 ? null : round(Math.max(0, front.s - back.s) / Math.max(back.v, 1), 3);
    const own = (c: CarState, type: string): number =>
      incidents.filter(
        (x) => x.type === type && (x.car_id === c.spec.car_id || x.other_car_id === c.spec.car_id),
      ).length;
    return {
      t_s: round(t, 6),
      cars: states.map((c) => {
        const i = place.get(c.index) as number;
        const ahead = i > 0 ? order[i - 1] : undefined;
        const behind = order[i + 1];
        const clean = c.laps.filter((l) => !l.flagged).map((l) => l.time);
        const last = c.laps[c.laps.length - 1];
        return {
          car_id: c.spec.car_id,
          position: i + 1,
          lap: c.lapsDone,
          progress_m: round(Math.max(0, c.s), 3),
          gap_ahead_s: ahead ? gapTo(ahead, c) : null,
          gap_behind_s: behind ? gapTo(c, behind) : null,
          last_lap_s: last ? round(last.time, 3) : null,
          best_lap_s: clean.length ? round(Math.min(...clean), 3) : null,
          tire_wear_pct: {
            front: round(((c.wear[0] + c.wear[1]) / 2) * 100, 3),
            rear: round(((c.wear[2] + c.wear[3]) / 2) * 100, 3),
          },
          finished: c.finished,
          retired: c.dnf,
          incidents: {
            contact: own(c, 'contact'),
            spin: own(c, 'spin'),
            off_track: own(c, 'off_track'),
            penalty: own(c, 'track_limits'),
          },
          ...(c.command !== undefined ? { command: c.command } : {}),
        };
      }),
    };
  };
  let frameCount = 0;
  // Running order per pair (i < j): whether i is ahead, and since when the opposite has held.
  const nCars = states.length;
  const pairAhead: boolean[] = new Array<boolean>(nCars * nCars).fill(false);
  const pairSince: (number | undefined)[] = new Array<number | undefined>(nCars * nCars);

  const running = (c: CarState): boolean => !c.finished && !c.dnf;
  for (let i = 0; i < nCars; i++) {
    for (let j = i + 1; j < nCars; j++) {
      pairAhead[i * nCars + j] = (states[i]?.s ?? 0) >= (states[j]?.s ?? 0);
    }
  }

  const lane = (c: CarState): number => {
    if (!race && c.laneStart === 0) return 0;
    const u = clamp((c.s - c.s0) / 200, 0, 1);
    const smooth = u * u * (3 - 2 * u);
    return c.laneStart + (c.laneTarget - c.laneStart) * smooth;
  };

  const positionOf = (c: CarState): { x: number; y: number; heading: number } => {
    const pose = poseAt(geo, c.s);
    const off = lane(c);
    return {
      x: pose.x - Math.sin(pose.heading) * off,
      y: pose.y + Math.cos(pose.heading) * off,
      heading: pose.heading,
    };
  };

  const control = (c: CarState, t: number): void => {
    if (c.dnf) {
      c.a = 0;
      c.v = 0;
      c.throttle = 0;
      c.brake = 0;
      return;
    }
    const car = c.spec.car;
    const pose = poseAt(geo, c.s);
    const wear = meanWear(c.wear);
    const coolDown = c.finished
      ? COOL_DOWN_PACE * clamp(1 - (c.s - c.finishS) / (COOL_DOWN_LAPS * L), 0, 1)
      : 1;
    const target = profileAt(c.profile, geo, c.s + c.v * DT) * coolDown;
    const accelerating = c.v < target;

    // Gearbox: no downshift while accelerating, and no drive during a shift.
    const best = car.thrust(c.v).gear;
    if (best !== c.gear && (best > c.gear || !accelerating)) {
      if (best > c.gear && t > 0) c.shiftUntil = t + car.shiftTime;
      c.gear = best;
    }
    const shifting = t < c.shiftUntil;
    const coast = -car.resist(c.v) / car.mass;
    const aMax = shifting ? coast : car.accel(c.v, pose.kappa, wear);
    const dMax = car.decel(c.v, pose.kappa, wear);
    const a = accelerating
      ? Math.min(aMax, (target - c.v) / DT)
      : Math.max(-dMax * 1.05, (target - c.v) / DT);
    c.a = a;
    c.throttle =
      !shifting && a >= coast
        ? clamp((100 * (a - coast)) / Math.max(1e-6, aMax - coast), 0, 100)
        : 0;
    c.brake = a < coast ? clamp((100 * (coast - a)) / Math.max(1e-6, dMax + coast), 0, 100) : 0;
    c.steer = Math.atan(car.wheelbase * pose.kappa);
    c.latG = (c.v * c.v * pose.kappa) / g;
    c.lonG = a / g;
  };

  /** Cosmetic flags for this step (see the header comment). */
  const effects = (c: CarState, t: number): void => {
    if (!running(c)) return;
    const car = c.spec.car;
    const pose = poseAt(geo, c.s);
    const wear = meanWear(c.wear);
    const latLimit = car.mu(c.v, wear) * (car.g + car.downforce(c.v) / car.mass);
    const lat = c.v * c.v * Math.abs(pose.kappa);
    if (c.v > 5 && lat >= SLIDE_FRACTION * latLimit) {
      // The loaded tires are on the outside: the left side in a right-hand turn.
      c.flags |=
        FLAG.sliding | (pose.kappa > 0 ? FLAG.markFL | FLAG.markRL : FLAG.markFR | FLAG.markRR);
    }
    if (c.lapsDone === 0 && t < LAUNCH_SPIN_S && c.throttle > 50) {
      c.flags |= FLAG.wheelspin | drivenMarks(car);
    }
    if (c.lockupAt !== undefined && c.brake > 30) {
      const into = c.s - c.lapsDone * L - c.lockupAt;
      if (into >= 0 && into <= LOCKUP_LENGTH_M) c.flags |= FLAG.lockup | FLAG.markFL | FLAG.markFR;
    }
    if (race && Math.abs(pose.kappa) < STRAIGHT_KAPPA) {
      const reach = Math.max(5, c.v * SLIPSTREAM_S);
      const myLane = lane(c);
      for (const o of states) {
        if (o === c || !running(o)) continue;
        const ahead = o.s - c.s;
        if (ahead > 0 && ahead <= reach && Math.abs(lane(o) - myLane) < SLIPSTREAM_LANE_M) {
          c.flags |= FLAG.slipstream;
          break;
        }
      }
    }
  };

  /** Seeded cosmetic contacts between running cars that are close, checked at frame rate. */
  const contacts = (t: number): void => {
    if (!race || !input.contact) return;
    for (let i = 0; i < states.length; i++) {
      for (let j = i + 1; j < states.length; j++) {
        const a = states[i];
        const b = states[j];
        if (!a || !b || !running(a) || !running(b) || contactCount >= CONTACT_MAX) continue;
        if (Math.abs(a.s - b.s) > CONTACT_GAP_M) continue;
        if (Math.abs(lane(a) - lane(b)) > CONTACT_LANE_M) continue;
        const key = `${i}:${j}`;
        if (t - (lastContact.get(key) ?? -Infinity) < CONTACT_PAIR_COOLDOWN_S) continue;
        if (contactRng() >= CONTACT_CHANCE) continue;
        lastContact.set(key, t);
        contactCount++;
        const pa = positionOf(a);
        const pb = positionOf(b);
        const behind = a.s <= b.s ? a : b;
        const other = behind === a ? b : a;
        const intensity = round(0.2 + 0.6 * contactRng(), 2);
        events.push({
          t_s: round(t, 3),
          type: 'contact',
          car: behind.index,
          other_car: other.index,
          x: round((pa.x + pb.x) / 2, 2),
          y: round((pa.y + pb.y) / 2, 2),
          intensity,
        });
        incidents.push({
          t_s: round(t, 3),
          lap: behind.lapsDone + 1,
          s_m: round(mod(behind.s, L), 2),
          type: 'contact',
          car_id: behind.spec.car_id,
          other_car_id: other.spec.car_id,
          detail: 'cosmetic contact from the stub simulator; no effect on motion',
        });
        a.flags |= FLAG.contact;
        b.flags |= FLAG.contact;
        a.incidents++;
        b.incidents++;
      }
    }
  };

  const recordFrame = (t: number): void => {
    for (const c of states) {
      const pos = positionOf(c);
      let flags = c.flags;
      if (c.finished) flags |= FLAG.finished;
      if (c.dnf) flags |= FLAG.retired;
      c.flags = 0;
      // lap: full laps since the car first crossed the line, -1 on the grid before it.
      // s_cm stays in [0, length), so lap * length + s_cm never decreases.
      const lap = lapOf(c.s);
      const sCm = clamp(Math.round((c.s - lap * L) * 100), 0, lengthCmMax);
      let headingMrad = Math.round(pos.heading * 1000);
      if (headingMrad <= -3142) headingMrad += 6284;
      const frame = [
        Math.round(pos.x * 100),
        Math.round(pos.y * 100),
        headingMrad,
        Math.round(c.v * 100),
        Math.round(c.steer * 1000),
        Math.round(c.throttle),
        Math.round(c.brake),
        c.gear,
        lap,
        sCm,
        Math.round(meanWear(c.wear) * 1000),
        flags,
      ];
      frames[c.index]?.push(...frame.map((v) => (Object.is(v, -0) ? 0 : v)));
      if (c.command !== undefined) {
        const k = COMMAND_INDEX[c.command];
        for (let j = 0; j < STUB_INSTINCT_LAYER; j++) {
          const raw = Math.round(c.v * (j + 1) * 3 + k * 37 + j * 11 + Math.max(0, lap) * 5) % 255;
          trace.push(clamp(raw - 127, -127, 127));
        }
        trace.push(
          clamp(Math.round(c.steer * 127), -127, 127),
          clamp(Math.round(c.throttle * 1.27), 0, 127),
          clamp(Math.round(c.brake * 1.27), 0, 127),
        );
      }
    }
    frameCount++;
    // Overtakes between cars still racing, checked at frame rate: a change of order by
    // progress that has held for OVERTAKE_HOLD_S, stamped when it first changed.
    // `car` passed `other_car`.
    for (let i = 0; i < nCars; i++) {
      for (let j = i + 1; j < nCars; j++) {
        const a = states[i] as CarState;
        const b = states[j] as CarState;
        const k = i * nCars + j;
        if (!running(a) || !running(b)) {
          pairSince[k] = undefined;
          continue;
        }
        if (a.s === b.s) continue;
        const firstAhead = a.s > b.s;
        if (firstAhead === pairAhead[k]) {
          pairSince[k] = undefined;
          continue;
        }
        const since = pairSince[k] ?? t;
        pairSince[k] = since;
        if (t - since < OVERTAKE_HOLD_S - 1e-9) continue;
        pairAhead[k] = firstAhead;
        pairSince[k] = undefined;
        const [passer, passed] = firstAhead ? [a, b] : [b, a];
        passer.overtakes++;
        events.push({
          t_s: round(since, 3),
          type: 'overtake',
          car: passer.index,
          other_car: passed.index,
        });
      }
    }
  };

  const flag = (c: CarState, tc: number): void => {
    c.finished = true;
    c.finishT = tc;
    c.finishS = c.s;
    closeExcursion(c, tc);
    // A car stopped at its first crossing (0 laps) gets no finish event.
    if (c.lapsDone === 0) return;
    events.push({
      t_s: round(tc, 3),
      type: 'finish',
      car: c.index,
      lap: c.lapsDone,
      time_s: round(tc + c.penaltyS, 3),
    });
  };

  const finishLap = (c: CarState, tc: number): void => {
    const lapNo = c.lapsDone + 1;
    const time = tc - c.lapStartT;
    const [s1 = 0, s2 = 0, s3 = 0] = c.sectorTimes;
    const flagged = c.flaggedLaps.has(lapNo);
    c.laps.push({
      lap: lapNo,
      time,
      flagged,
      sectors: [s1, s2, s3],
      top: c.lapTop,
      min: c.lapMin,
      wearEnd: [...c.wear],
      trace: c.trace,
      startT: c.lapStartT,
      endT: tc,
    });
    events.push({
      t_s: round(tc, 3),
      type: 'lap',
      car: c.index,
      lap: lapNo,
      time_s: round(time, 3),
    });
    if (!flagged && (!fastest || time < fastest.time)) {
      fastest = { car: c.index, lap: lapNo, time };
      events.push({
        t_s: round(tc, 3),
        type: 'fastest_lap',
        car: c.index,
        lap: lapNo,
        time_s: round(time, 3),
      });
    }
    c.lapsDone = lapNo;
    c.lapStartT = tc;
    c.sectorTimes = [];
    c.sectorIdx = 1;
    c.lapTop = c.v;
    c.lapMin = c.v;
    c.trace = emptyTrace();
    c.nextSample = 0;
    // Finish rule: the car that completes the distance wins; every other running car
    // is flagged at its own next line crossing after that, whatever lap it is on.
    if (c.lapsDone >= laps || (leaderFinishT !== undefined && tc >= leaderFinishT)) {
      flag(c, tc);
    } else {
      c.pace = c.basePace * (1 - (race ? 0.002 : 0.001) * c.rng());
      c.profile = speedProfile(c.spec.car, geo, meanWear(c.wear), c.pace * c.cmdPace);
      c.lockupAt = pickLockup(c);
      if (c.excursionLap === undefined) pickExcursion(c, c.lapsDone);
    }
  };

  /** Phase 1: new speed and position, wear, and stats. */
  const integrate = (c: CarState): void => {
    if (c.dnf) {
      c.sNew = c.s;
      c.vNew = 0;
      return;
    }
    const car = c.spec.car;
    c.vNew = Math.max(0, c.v + c.a * DT);
    c.sNew = c.s + 0.5 * (c.v + c.vNew) * DT;
    const pose = poseAt(geo, c.s);
    const fLat = car.mass * c.v * c.v * Math.abs(pose.kappa);
    const fLon = car.mass * Math.abs(c.a);
    const energyMj = ((fLat + fLon) * c.v * SLIP_FACTOR * DT) / 1e6;
    if (energyMj > 0) {
      const latShare = fLat / Math.max(1e-9, fLat + fLon);
      const front =
        latShare * car.frontWeight +
        (1 - latShare) * (c.a >= 0 ? car.frontDriveFrac : car.brakeFrontFrac);
      const outerLeft = pose.kappa > 0 ? 0.58 : 0.42;
      const shares = [
        front * outerLeft,
        front * (1 - outerLeft),
        (1 - front) * outerLeft,
        (1 - front) * (1 - outerLeft),
      ];
      for (let w = 0; w < 4; w++) {
        const k = w as 0 | 1 | 2 | 3;
        c.wear[k] = Math.min(
          1,
          c.wear[k] + car.wearRate * c.cmdWear * energyMj * 4 * (shares[k] ?? 0),
        );
      }
    }
    if (!c.finished) {
      c.top = Math.max(c.top, c.vNew);
      c.lapTop = Math.max(c.lapTop, c.vNew);
      c.lapMin = Math.min(c.lapMin, c.vNew);
      c.peakLat = Math.max(c.peakLat, Math.abs(c.latG));
      c.peakBrake = Math.max(c.peakBrake, -c.lonG);
      c.peakAccel = Math.max(c.peakAccel, c.lonG);
    }
  };

  const crossingTime = (c: CarState, at: number, t: number): number => {
    const f = c.sNew > c.s ? clamp((at - c.s) / (c.sNew - c.s), 0, 1) : 0;
    return t + f * DT;
  };

  /** Phase 2: trace samples, sector lines, and line crossings during this step, in order. */
  const cross = (c: CarState, t: number): void => {
    if (!running(c)) return;
    // Finish rule: a grid car that first reaches the line after the winner has finished
    // is stopped there with 0 laps.
    if (race && c.s < 0 && c.sNew >= 0 && leaderFinishT !== undefined) {
      const tc = crossingTime(c, 0, t);
      if (tc >= leaderFinishT) {
        flag(c, tc);
        return;
      }
    }
    for (;;) {
      const sectorsDone = 3 * c.lapsDone + c.sectorIdx - 1;
      const sectorS = boundaryS(sectorsDone + 1);
      const sectorReached = sectorCount(c.sNew) >= sectorsDone + 1;
      const sampleS = c.nextSample < n ? c.lapsDone * L + c.nextSample * geo.ds : Infinity;
      const sampleReached = sampleS <= c.sNew;
      if (!sampleReached && !sectorReached) break;
      const takeSample = sampleReached && (!sectorReached || sampleS <= sectorS);
      const at = takeSample ? sampleS : sectorS;
      const tc = crossingTime(c, at, t);
      if (takeSample) {
        const f = c.sNew > c.s ? clamp((at - c.s) / (c.sNew - c.s), 0, 1) : 0;
        const tr = c.trace;
        tr.t.push(tc);
        tr.speed.push(c.v + (c.vNew - c.v) * f);
        tr.throttle.push(c.throttle);
        tr.brake.push(c.brake);
        tr.gear.push(c.gear);
        tr.lat.push(c.latG);
        tr.lon.push(c.lonG);
        c.nextSample++;
      } else {
        const sectorTime = tc - c.sectorStartT;
        c.sectorTimes.push(sectorTime);
        events.push({
          t_s: round(tc, 3),
          type: 'sector',
          car: c.index,
          lap: c.lapsDone + 1,
          sector: c.sectorIdx,
          time_s: round(sectorTime, 3),
        });
        c.sectorStartT = tc;
        if (c.sectorIdx === 3) finishLap(c, tc);
        else c.sectorIdx++;
        if (c.finished) break;
      }
    }
  };

  /** Phase 3: DNF by furthest progress and by the time limit. */
  const retire = (c: CarState, t: number): void => {
    if (!running(c)) return;
    const tNext = t + DT;
    // Progress only grows (speed is never negative), so c.s is the furthest reached.
    if (c.s - c.progressS >= NO_PROGRESS_MIN_M) {
      c.progressS = c.s;
      c.progressT = tNext;
    }
    if (tNext > timeLimit || tNext - c.progressT > NO_PROGRESS_LIMIT_S) {
      c.dnf = true;
      c.v = 0;
      c.a = 0;
      c.throttle = 0;
      c.brake = 0;
      closeExcursion(c, tNext);
      events.push({ t_s: round(tNext, 3), type: 'retire', car: c.index, lap: c.lapsDone + 1 });
    }
  };

  const instinct = states.find((c) => c.command !== undefined);
  const calls = instinct?.spec.radio ?? [];
  const callSteps = calls.map((r) => stepAtOrAfter(r.t_s));
  let nextCall = 0;
  const stopStep = input.stopAtS === undefined ? undefined : stepAtOrAfter(input.stopAtS);
  let step = 0;
  for (;;) {
    const t = step * DT;
    if (stopStep !== undefined && step >= stopStep) {
      return { status: raceStatus(t), theoreticalLapS: [] };
    }
    if (instinct) {
      let changed = false;
      while (nextCall < calls.length && (callSteps[nextCall] as number) <= step) {
        const cmd = (calls[nextCall] as RadioCall).command;
        instinct.command = cmd;
        commands.push({ t_s: round(t, 6), command: cmd });
        nextCall++;
        changed = true;
      }
      if (changed && instinct.command !== undefined) {
        instinct.cmdPace = COMMAND_PACE[instinct.command];
        instinct.cmdWear = COMMAND_WEAR[instinct.command];
        instinct.profile = speedProfile(
          instinct.spec.car,
          geo,
          meanWear(instinct.wear),
          instinct.pace * instinct.cmdPace,
        );
      }
    }
    for (const c of states) control(c, t);
    for (const c of states) effects(c, t);
    const done = states.every((c) => !running(c));
    if (step % FRAME_EVERY === 0) {
      contacts(t);
      recordFrame(t);
      if (done) break;
    }
    for (const c of states) integrate(c);
    // The winner is whoever crosses the final line earliest within the step, so every
    // later crossing in the same step is already flagged.
    if (leaderFinishT === undefined) {
      for (const c of states) {
        if (!running(c) || c.lapsDone !== laps - 1 || c.sectorIdx !== 3) continue;
        if (sectorCount(c.sNew) < 3 * laps) continue;
        const tc = crossingTime(c, boundaryS(3 * laps), t);
        if (leaderFinishT === undefined || tc < leaderFinishT) leaderFinishT = tc;
      }
    }
    for (const c of states) trackLimits(c, t);
    for (const c of states) cross(c, t);
    for (const c of states) {
      if (!c.dnf) {
        c.s = c.sNew;
        c.v = c.vNew;
      }
    }
    for (const c of states) retire(c, t);
    step++;
  }

  // ------------------------------------------------------------------------
  // Outputs

  events.sort((a, b) => a.t_s - b.t_s);
  const request = canonicalJson(input.normalizedRequest);
  const instinctBlock = instinct
    ? { car: instinct.index, layer_size: STUB_INSTINCT_LAYER, commands, trace }
    : undefined;
  const replayHash = hashOf(
    `${REPLAY_FORMAT}\n${input.simVersion}\n${request}\n`,
    frameBytes(frames),
    JSON.stringify(events),
    ...(instinctBlock ? [JSON.stringify(instinctBlock)] : []),
  );
  const replay: Replay = {
    format: REPLAY_FORMAT,
    kind: input.kind,
    sim_version: input.simVersion,
    ruleset: input.ruleset.id,
    seed: input.seed,
    laps,
    track: input.geometry,
    dt_s: FRAME_DT,
    frame_count: frameCount,
    channels: [...REPLAY_CHANNELS],
    cars: cars.map((c) => {
      const car: Replay['cars'][number] = { car_id: c.car_id, name: c.name, design: c.design };
      if (race) car.body = bodyOf(c.design, input.ruleset);
      if (c.model !== undefined) car.model = c.model;
      if (c.harness !== undefined) car.harness = c.harness;
      return car;
    }),
    frames,
    events,
    ...(instinctBlock ? { instinct: instinctBlock } : {}),
    hash: replayHash,
  };

  const theoreticalLapS = cars.map((c) => profileLapTime(speedProfile(c.car, geo, 0, 1), geo.ds));

  if (!race) {
    const c = states[0];
    if (!c) throw new Error('time trial needs one car');
    return {
      replay,
      theoreticalLapS,
      telemetry: buildTelemetry(input, c, geo, replayHash, theoreticalLapS[0] ?? 0),
    };
  }
  return {
    replay,
    theoreticalLapS,
    result: buildRaceResult(input, states, fastest, incidents, request, replayHash),
  };
}

// ---------------------------------------------------------------------------

/**
 * Corner ownership (SIM_API.md): a traversal belongs to the lap that contains its
 * apex, and only complete traversals are reported. A corner spanning the start
 * line needs the neighbouring lap for its entry or exit.
 */
function cornerStats(geo: Geometry, laps: LapRecord[], best: LapRecord): TelemetryCorner[] {
  const complete = (lap: LapRecord | undefined): lap is LapRecord =>
    lap !== undefined && lap.trace.t.length >= geo.n;
  if (!complete(best)) return [];
  const prev = laps[best.lap - 2];
  const next = laps[best.lap];
  const out: TelemetryCorner[] = [];
  for (const corner of geo.corners) {
    const i0 = Math.round(corner.start_m / geo.ds) % geo.n;
    const i1 = Math.round(corner.end_m / geo.ds) % geo.n;
    const ia = Math.round(corner.apex_m / geo.ds) % geo.n;
    // Samples of the traversal in driving order: [trace, index].
    let samples: [Trace, number][];
    if (i0 <= i1) {
      samples = [];
      for (let i = i0; i <= i1; i++) samples.push([best.trace, i]);
    } else if (ia >= i0) {
      if (!complete(next)) continue; // exit would be in a lap that was not driven
      samples = [];
      for (let i = i0; i < geo.n; i++) samples.push([best.trace, i]);
      for (let i = 0; i <= i1; i++) samples.push([next.trace, i]);
    } else {
      if (!complete(prev)) continue; // entry came from the launch
      samples = [];
      for (let i = i0; i < geo.n; i++) samples.push([prev.trace, i]);
      for (let i = 0; i <= i1; i++) samples.push([best.trace, i]);
    }
    const first = samples[0];
    const last = samples[samples.length - 1];
    if (!first || !last) continue;
    const speeds = samples.map(([tr, i]) => tr.speed[i] ?? 0);
    out.push({
      corner_id: corner.id,
      entry_speed_kph: kph(first[0].speed[first[1]] ?? 0),
      min_speed_kph: kph(Math.min(...speeds)),
      exit_speed_kph: kph(last[0].speed[last[1]] ?? 0),
      time_s: round((last[0].t[last[1]] ?? 0) - (first[0].t[first[1]] ?? 0), 3),
    });
  }
  return out;
}

/** The fastest lap within track limits. */
function bestLap(laps: LapRecord[]): LapRecord | undefined {
  let best: LapRecord | undefined;
  for (const lap of laps) if (!lap.flagged && (!best || lap.time < best.time)) best = lap;
  return best;
}

function buildTelemetry(
  input: RunInput,
  c: CarState,
  geo: Geometry,
  replayHash: string,
  theoretical: number,
): Telemetry {
  const best = bestLap(c.laps);
  const lastLap = c.laps[c.laps.length - 1];
  const trace: Telemetry['trace'] = best && {
    lap: best.lap,
    ds_m: input.geometry.ds_m,
    speed_kph: best.trace.speed.map((v) => kph(v)),
    throttle_pct: best.trace.throttle.map((v) => round(v, 0)),
    brake_pct: best.trace.brake.map((v) => round(v, 0)),
    gear: [...best.trace.gear],
    lateral_g: best.trace.lat.map((v) => round(v, 2)),
    longitudinal_g: best.trace.lon.map((v) => round(v, 2)),
  };
  return {
    sim_version: input.simVersion,
    ruleset: input.ruleset.id,
    track_id: input.track.id,
    seed: input.seed,
    laps_requested: input.laps,
    laps_completed: c.laps.length,
    status: c.finished ? 'finished' : 'dnf',
    total_time_s: round(lastLap?.endT ?? 0, 3),
    ...(best ? { best_lap_s: round(best.time, 3) } : {}),
    theoretical_lap_s: round(theoretical, 3),
    laps: c.laps.map((lap) => ({
      lap: lap.lap,
      time_s: round(lap.time, 3),
      sectors_s: [round(lap.sectors[0], 3), round(lap.sectors[1], 3), round(lap.sectors[2], 3)],
      top_speed_kph: kph(lap.top),
      min_speed_kph: kph(lap.min),
      tire_wear_end: perWheel(lap.wearEnd),
    })),
    top_speed_kph: kph(c.top),
    peak: {
      lateral_g: round(c.peakLat, 2),
      braking_g: round(Math.max(0, c.peakBrake), 2),
      accel_g: round(Math.max(0, c.peakAccel), 2),
    },
    tire_wear: perWheel(lastLap?.wearEnd ?? c.wear),
    corners: best ? cornerStats(geo, c.laps, best) : [],
    incidents: [],
    ...(trace ? { trace } : {}),
    replay_hash: replayHash,
  };
}

function buildRaceResult(
  input: RunInput,
  states: CarState[],
  fastest: { car: number; lap: number; time: number } | undefined,
  incidents: Incident[],
  request: string,
  replayHash: string,
): RaceResult {
  // Time of the car's last counted crossing (0 if it never completed a lap), plus penalties.
  const timeOf = (c: CarState): number =>
    (c.laps.length === 0 ? 0 : c.finished ? c.finishT : (c.laps[c.laps.length - 1]?.endT ?? 0)) +
    c.penaltyS;
  const keyOf = (c: CarState): ClassificationKey => ({
    lapsCompleted: c.laps.length,
    totalTimeS: round(timeOf(c), 3),
    progressM: c.progressS,
    gridPosition: c.index + 1,
  });
  const order = [...states].sort((a, b) => compareClassification(keyOf(a), keyOf(b)));
  const winner = order[0];
  const classification: ClassificationRow[] = order.map((c, i) => {
    const best = bestLap(c.laps);
    const onLeadLap = winner !== undefined && c !== winner && c.laps.length === winner.laps.length;
    return {
      position: i + 1,
      car_id: c.spec.car_id,
      status: c.finished ? 'finished' : 'dnf',
      grid_position: c.index + 1,
      laps_completed: c.laps.length,
      total_time_s: round(timeOf(c), 3),
      ...(c.penaltyS > 0 ? { penalty_s: round(c.penaltyS, 3) } : {}),
      ...(onLeadLap ? { gap_s: round(Math.max(0, timeOf(c) - timeOf(winner)), 3) } : {}),
      ...(best ? { best_lap_s: round(best.time, 3) } : {}),
      top_speed_kph: kph(c.top),
      incident_count: c.incidents,
      overtakes: c.overtakes,
    };
  });
  const fastestCar = fastest ? states[fastest.car] : undefined;
  const fastestLap =
    fastest && fastestCar
      ? { car_id: fastestCar.spec.car_id, lap: fastest.lap, time_s: round(fastest.time, 3) }
      : undefined;
  const resultHash = hashOf(
    `gt3-result-1\n${input.simVersion}\n${request}\n`,
    JSON.stringify(classification),
    JSON.stringify(fastestLap ?? null),
  );
  return {
    sim_version: input.simVersion,
    ruleset: input.ruleset.id,
    track_id: input.track.id,
    seed: input.seed,
    laps: input.laps,
    contact: input.contact,
    grid: states.map((c) => c.spec.car_id),
    classification,
    ...(fastestLap ? { fastest_lap: fastestLap } : {}),
    incidents,
    replay_hash: replayHash,
    result_hash: resultHash,
  };
}
