/**
 * Lookups over a replay that playback needs every frame: per-car finish and
 * retirement times, fastest-lap events, car geometry, and a cheap position
 * sampler. Built once per replay. Everything here reads recorded data; nothing
 * is simulated.
 */
import {
  CH,
  FLAG,
  interpolateCar,
  type ClassificationRow,
  type RaceResult,
  type Replay,
  type ReplayEvent,
} from '@gt3/shared';
import { TIRE_WIDTH_M, wheelGeometry, type CarBody } from './car-art';

export interface CarInfo {
  index: number;
  carId: string;
  name: string;
  model?: string;
  harness?: string;
  primary: string;
  secondary: string;
  accent: string;
  number?: number;
  wheelbase: number;
  /** Distance between the left and right wheel centers as drawn, m. */
  trackWidth: number;
  tireWidth: number;
  /** Front and rear axle offsets from the replay position along the heading, m (+ forward). */
  axleFront: number;
  axleRear: number;
  /** The contact rectangle from the replay, when it carries one. */
  body?: CarBody;
  driven: 'front' | 'rear' | 'all';
}

export interface FinishInfo {
  t: number;
  lap: number;
  totalTime: number;
}

export interface ReplayIndex {
  replay: Replay;
  cars: CarInfo[];
  lengthCm: number;
  duration: number;
  finish: (FinishInfo | undefined)[];
  /** First time each car's retired flag is set, from frames or retire events. */
  retiredAt: (number | undefined)[];
  fastestLaps: ReplayEvent[];
  /** Track-limits penalty events, in time order. */
  penalties: ReplayEvent[];
  laps: number;
  isRace: boolean;
  /** The official classification row for each car, when the race result is known. */
  official: (ClassificationRow | undefined)[];
  /** Laps completed by the official winner, when the result is known. */
  winnerLaps: number | undefined;
  /**
   * When each car stopped racing: its finish event, the first frame carrying
   * the finished flag (a car flagged at its first crossing has no finish
   * event), or its retirement.
   */
  settledAt: (number | undefined)[];
  /**
   * A car drawn over the race as a ghost (the lab's standard driver of the same race): drawn and
   * labelled, never in the running order, the tower, the lap count or the leader camera. Null for
   * none.
   */
  ghost: number | null;
}

export { TIRE_WIDTH_M };

function carInfo(car: Replay['cars'][number], index: number): CarInfo {
  const d = car.design;
  const c = d.cosmetic ?? {};
  const wheels = wheelGeometry(d, car.body);
  return {
    index,
    carId: car.car_id,
    name: car.name,
    ...(car.model !== undefined ? { model: car.model } : {}),
    ...(car.harness !== undefined ? { harness: car.harness } : {}),
    primary: c.primary_color ?? '#e2e8f0',
    secondary: c.secondary_color ?? '#1e293b',
    accent: c.accent_color ?? '#f472b6',
    ...(c.number !== undefined ? { number: c.number } : {}),
    wheelbase: d.chassis.wheelbase_m,
    trackWidth: wheels.track,
    tireWidth: TIRE_WIDTH_M[d.tires.width],
    axleFront: wheels.front,
    axleRear: wheels.rear,
    ...(car.body ? { body: car.body } : {}),
    driven:
      d.powertrain.drivetrain === 'FWD'
        ? 'front'
        : d.powertrain.drivetrain === 'RWD'
          ? 'rear'
          : 'all',
  };
}

export function buildReplayIndex(
  replay: Replay,
  result?: RaceResult,
  ghost: number | null = null,
): ReplayIndex {
  const n = replay.cars.length;
  const finish: (FinishInfo | undefined)[] = new Array<FinishInfo | undefined>(n).fill(undefined);
  const retiredAt: (number | undefined)[] = new Array<number | undefined>(n).fill(undefined);
  const fastestLaps: ReplayEvent[] = [];
  const penalties: ReplayEvent[] = [];
  for (const e of replay.events) {
    if (e.type === 'penalty') {
      penalties.push(e);
      continue;
    }
    if (e.type === 'finish' && finish[e.car] === undefined) {
      finish[e.car] = { t: e.t_s, lap: e.lap ?? replay.laps, totalTime: e.time_s ?? e.t_s };
    } else if (e.type === 'retire' && retiredAt[e.car] === undefined) {
      retiredAt[e.car] = e.t_s;
    } else if (e.type === 'fastest_lap') {
      fastestLaps.push(e);
    }
  }
  const stride = replay.channels.length;
  for (let car = 0; car < n; car++) {
    if (retiredAt[car] !== undefined) continue;
    const frames = replay.frames[car] ?? [];
    for (let f = 0; f < replay.frame_count; f++) {
      if (((frames[f * stride + CH.flags] ?? 0) & FLAG.retired) !== 0) {
        retiredAt[car] = f * replay.dt_s;
        break;
      }
    }
  }
  const settledAt: (number | undefined)[] = settledTimes(replay, finish, retiredAt, stride);
  return {
    replay,
    cars: replay.cars.map(carInfo),
    lengthCm: replay.track.length_m * 100,
    duration: Math.max(0, (replay.frame_count - 1) * replay.dt_s),
    finish,
    penalties,
    retiredAt,
    fastestLaps,
    laps: replay.laps,
    isRace: replay.kind === 'race',
    official: replay.cars.map((c) => result?.classification.find((r) => r.car_id === c.car_id)),
    ghost: ghost !== null && ghost >= 0 && ghost < n ? ghost : null,
    winnerLaps: result?.classification[0]?.laps_completed,
    settledAt,
  };
}

/** Car pose in meters and radians at time t. */
export interface Pose {
  x: number;
  y: number;
  heading: number;
  speed: number;
  progressCm: number;
}

export function poseAt(index: ReplayIndex, car: number, t: number): Pose {
  const s = interpolateCar(index.replay, car, t);
  return {
    x: s.x_cm / 100,
    y: s.y_cm / 100,
    heading: s.heading_mrad / 1000,
    speed: s.speed_cms / 100,
    progressCm: s.progress_cm,
  };
}

export function frameAt(index: ReplayIndex, t: number): number {
  const last = Math.max(0, index.replay.frame_count - 1);
  return Math.min(last, Math.max(0, Math.floor(t / index.replay.dt_s + 1e-9)));
}

/** Raw channel value of a recorded frame. */
export function frameChannel(index: ReplayIndex, car: number, frame: number, ch: number): number {
  return index.replay.frames[car]?.[frame * index.replay.channels.length + ch] ?? 0;
}

export function isRetired(index: ReplayIndex, car: number, t: number): boolean {
  const r = index.retiredAt[car];
  return r !== undefined && r <= t;
}

export function finishedBy(index: ReplayIndex, car: number, t: number): FinishInfo | undefined {
  const f = index.finish[car];
  return f !== undefined && f.t <= t ? f : undefined;
}

/** World positions of the four wheels (FL, FR, RL, RR), in meters. */
export function wheelPositions(
  car: Pick<CarInfo, 'axleFront' | 'axleRear' | 'trackWidth'>,
  x: number,
  y: number,
  heading: number,
): [number, number][] {
  const fx = Math.cos(heading);
  const fy = Math.sin(heading);
  // Right-hand side in screen coordinates (y down, heading clockwise).
  const rx = -fy;
  const ry = fx;
  const a = car.axleFront;
  const r = car.axleRear;
  const b = car.trackWidth / 2;
  return [
    [x + fx * a - rx * b, y + fy * a - ry * b],
    [x + fx * a + rx * b, y + fy * a + ry * b],
    [x + fx * r - rx * b, y + fy * r - ry * b],
    [x + fx * r + rx * b, y + fy * r + ry * b],
  ];
}

function settledTimes(
  replay: Replay,
  finish: (FinishInfo | undefined)[],
  retiredAt: (number | undefined)[],
  stride: number,
): (number | undefined)[] {
  return replay.cars.map((_, car) => {
    let flagged: number | undefined;
    const frames = replay.frames[car] ?? [];
    for (let f = 0; f < replay.frame_count; f++) {
      if (((frames[f * stride + CH.flags] ?? 0) & FLAG.finished) !== 0) {
        flagged = f * replay.dt_s;
        break;
      }
    }
    const times = [finish[car]?.t, flagged, retiredAt[car]].filter(
      (x): x is number => x !== undefined,
    );
    return times.length ? Math.min(...times) : undefined;
  });
}
