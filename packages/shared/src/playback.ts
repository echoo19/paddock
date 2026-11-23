/**
 * Replay playback helpers shared by the server and the web UI, so both agree on
 * progress, interpolation, and gaps. Pure functions, safe for browser bundles.
 * Rules come from the "Replay playback" section of schemas/SIM_API.md.
 */
import type { Replay } from './generated/types.js';
import { CH } from './replay-format.js';

type ReplayFrames = Pick<Replay, 'frames' | 'channels' | 'frame_count' | 'dt_s' | 'track'>;

const MRAD_PI = Math.PI * 1000;
const MRAD_TWO_PI = 2 * MRAD_PI;

function lengthCm(replay: ReplayFrames): number {
  return replay.track.length_m * 100;
}

function channel(replay: ReplayFrames, car: number, frame: number, index: number): number {
  const data = replay.frames[car];
  if (!data) throw new RangeError(`no car ${car} in replay`);
  const value = data[frame * replay.channels.length + index];
  if (value === undefined) throw new RangeError(`no frame ${frame} for car ${car}`);
  return value;
}

/** Wraps milliradians to (-pi, pi] * 1000. */
function wrapMrad(h: number): number {
  let x = h % MRAD_TWO_PI;
  if (x > MRAD_PI) x -= MRAD_TWO_PI;
  if (x <= -MRAD_PI) x += MRAD_TWO_PI;
  return x;
}

/** Unwrapped race progress in cm: lap * length + s_cm. Never decreases for a car driving forward. */
export function progressCm(replay: ReplayFrames, car: number, frame: number): number {
  return (
    channel(replay, car, frame, CH.lap) * lengthCm(replay) + channel(replay, car, frame, CH.s_cm)
  );
}

/** A car's state at an arbitrary time, in replay channel units. */
export interface CarSample {
  t_s: number;
  x_cm: number;
  y_cm: number;
  /** Shortest-arc interpolation, wrapped to (-3141.59, 3141.59]. */
  heading_mrad: number;
  speed_cms: number;
  steer_mrad: number;
  throttle_pct: number;
  brake_pct: number;
  wear_permille: number;
  /** Linear between frames, unwrapped. */
  progress_cm: number;
  /** progress_cm wrapped into [0, length). */
  s_cm: number;
  /** From the earlier frame. */
  gear: number;
  /** From the earlier frame. */
  lap: number;
  /** From the earlier frame. */
  flags: number;
}

function framePosition(replay: ReplayFrames, t_s: number): { i0: number; i1: number; u: number } {
  const last = Math.max(0, replay.frame_count - 1);
  const f = Math.min(last, Math.max(0, t_s / replay.dt_s));
  const i0 = Math.min(last, Math.floor(f));
  const i1 = Math.min(last, i0 + 1);
  return { i0, i1, u: i1 === i0 ? 0 : f - i0 };
}

/**
 * Interpolates a car at time t_s (clamped to the replay): positions and analog
 * channels linearly, heading along the shortest arc, progress linearly and then
 * wrapped; gear and flags from the earlier frame; lap derived from the
 * interpolated progress so lap and position never disagree just after the line.
 */
export function interpolateCar(replay: ReplayFrames, car: number, t_s: number): CarSample {
  const { i0, i1, u } = framePosition(replay, t_s);
  const lerp = (index: number): number => {
    const a = channel(replay, car, i0, index);
    const b = channel(replay, car, i1, index);
    return a + (b - a) * u;
  };
  const h0 = channel(replay, car, i0, CH.heading_mrad);
  const h1 = channel(replay, car, i1, CH.heading_mrad);
  const p0 = progressCm(replay, car, i0);
  const p1 = progressCm(replay, car, i1);
  const progress = p0 + (p1 - p0) * u;
  const len = lengthCm(replay);
  return {
    t_s: (i0 + u) * replay.dt_s,
    x_cm: lerp(CH.x_cm),
    y_cm: lerp(CH.y_cm),
    heading_mrad: wrapMrad(h0 + wrapMrad(h1 - h0) * u),
    speed_cms: lerp(CH.speed_cms),
    steer_mrad: lerp(CH.steer_mrad),
    throttle_pct: lerp(CH.throttle_pct),
    brake_pct: lerp(CH.brake_pct),
    wear_permille: lerp(CH.wear_permille),
    progress_cm: progress,
    s_cm: ((progress % len) + len) % len,
    gear: channel(replay, car, i0, CH.gear),
    lap: Math.floor(progress / len),
    flags: channel(replay, car, i0, CH.flags),
  };
}

/** A gap in seconds, or a whole number of laps when the car is one or more laps behind. */
export type Gap = { seconds: number } | { laps: number };

/**
 * The gap from `carBehind` to `carAhead` at time t_s: how long ago the car ahead
 * was where the car behind is now. One or more full laps behind gives the lap
 * deficit instead. If `carBehind` is actually ahead, the result is negative.
 * Returns null when the car ahead was already past that point at the first
 * frame (for example on the grid), so no time can be measured.
 */
export function gapSeconds(
  replay: ReplayFrames,
  carBehind: number,
  carAhead: number,
  t_s: number,
): Gap | null {
  const behind = interpolateCar(replay, carBehind, t_s).progress_cm;
  const ahead = interpolateCar(replay, carAhead, t_s).progress_cm;
  const deficit = ahead - behind;
  if (deficit < 0) {
    const reversed = gapSeconds(replay, carAhead, carBehind, t_s);
    if (!reversed) return null;
    return 'laps' in reversed ? { laps: -reversed.laps } : { seconds: -reversed.seconds };
  }
  const lapsBehind = Math.floor(deficit / lengthCm(replay));
  if (lapsBehind >= 1) return { laps: lapsBehind };
  // First frame at which the car ahead had reached the behind car's progress.
  const last = replay.frame_count - 1;
  let lo = 0;
  let hi = Math.min(last, Math.ceil(t_s / replay.dt_s));
  if (progressCm(replay, carAhead, hi) < behind) hi = last;
  if (progressCm(replay, carAhead, 0) >= behind) {
    return progressCm(replay, carAhead, 0) === behind ? { seconds: t_s } : null;
  }
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (progressCm(replay, carAhead, mid) >= behind) hi = mid;
    else lo = mid;
  }
  const pLo = progressCm(replay, carAhead, lo);
  const pHi = progressCm(replay, carAhead, hi);
  const frac = pHi > pLo ? (behind - pLo) / (pHi - pLo) : 0;
  const then = (lo + frac) * replay.dt_s;
  return { seconds: Math.max(0, t_s - then) };
}
