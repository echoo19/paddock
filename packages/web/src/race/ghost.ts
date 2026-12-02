// Ghost overlay: a design run and its counterfactual merged into one two-car replay. Each run
// gets a fixed time shift so both reach the claim's section on the best lap together; the gap
// that opens through it is the claim's effect.
import {
  CH,
  STICKY_FLAGS as STICKY,
  gapSeconds,
  interpolateCar,
  type Replay,
  type TrackGeometry,
} from '@gt3/shared';
import type { Claim } from '../data/inspection-types';

export const DESIGN_CAR = 0;
export const REVERTED_CAR = 1;

/** Along the centerline from the start line, m. */
export interface GhostSection {
  fromM: number;
  toM: number;
  label: string;
}

export interface GhostPair {
  replay: Replay;
  /** Seconds each run is delayed on the shared timeline: [design, reverted]. */
  shift: [number, number];
  section: GhostSection | null;
  /** When the cars are level: the section entry on the measured lap. */
  syncAt: number;
  startAt: number;
  /** "T4 entry, lap 2". */
  syncLabel: string;
}

const BRAKING_APPROACH_M = 120;

export const LEAD_IN_S = 2.5;

/** Null for a whole-lap or whole-run metric. */
export function claimSection(claim: Claim, track: TrackGeometry): GhostSection | null {
  const { sector, corner_id } = claim.scope;
  if (sector !== undefined) {
    const starts = track.sector_starts_m;
    const from = starts[sector - 1];
    if (from === undefined) return null;
    const to = starts[sector] ?? track.length_m;
    return { fromM: from, toM: to, label: `Sector ${sector}` };
  }
  if (corner_id !== undefined) {
    const c = track.corners.find((x) => x.id === corner_id);
    if (!c) return null;
    // A braking zone is on the approach: from a little before the corner to its apex.
    if (claim.metric === 'braking_distance') {
      const from = (c.start_m - BRAKING_APPROACH_M + track.length_m) % track.length_m;
      return { fromM: from, toM: c.apex_m, label: `T${corner_id} approach` };
    }
    return { fromM: c.start_m, toM: c.end_m, label: `T${corner_id}` };
  }
  return null;
}

export function bestLapOf(replay: Replay): { lap: number; time: number } | null {
  let best: { lap: number; time: number } | null = null;
  for (const e of replay.events) {
    if (e.type !== 'lap' || e.car !== 0 || e.lap === undefined || e.time_s === undefined) continue;
    if (!best || e.time_s < best.time) best = { lap: e.lap, time: e.time_s };
  }
  return best;
}

function progressAt(replay: Replay, t: number): number {
  return interpolateCar(replay, 0, t).progress_cm;
}

/** Interpolated; null if car 0 never gets there. */
export function timeAtProgress(replay: Replay, cm: number): number | null {
  const stride = replay.channels.length;
  const len = replay.track.length_m * 100;
  const frames = replay.frames[0] ?? [];
  const prog = (f: number) =>
    (frames[f * stride + CH.lap] ?? 0) * len + (frames[f * stride + CH.s_cm] ?? 0);
  let prev = prog(0);
  if (prev >= cm) return 0;
  for (let f = 1; f < replay.frame_count; f++) {
    const p = prog(f);
    if (p >= cm) {
      const u = p > prev ? (cm - prev) / (p - prev) : 0;
      return (f - 1 + u) * replay.dt_s;
    }
    prev = p;
  }
  return null;
}

function syncPoint(
  replay: Replay,
  claim: Claim,
  section: GhostSection | null,
): { t: number; label: string } {
  const len = replay.track.length_m * 100;
  const best = bestLapOf(replay);
  if (claim.metric === 'top_speed' || claim.metric === 'tire_wear' || !best) {
    return { t: 0, label: 'the start' };
  }
  const lapStart = (best.lap - 1) * len;
  if (!section) {
    const t = timeAtProgress(replay, lapStart);
    return { t: t ?? 0, label: `lap ${best.lap} start` };
  }
  // A corner that spans the line begins at the end of the lap before.
  const fromCm = section.fromM * 100 + (section.fromM > section.toM ? lapStart - len : lapStart);
  const t = timeAtProgress(replay, fromCm);
  return { t: t ?? 0, label: `${section.label} entry, lap ${best.lap}` };
}

const round = (v: number) => Math.round(v);

/** Frames are resampled with interpolateCar, so a run with no shift keeps its frames exactly. */
export function ghostPair(design: Replay, reverted: Replay, claim: Claim): GhostPair {
  const section = claimSection(claim, design.track);
  const sd = syncPoint(design, claim, section);
  const sr = syncPoint(reverted, claim, section);
  const syncAt = Math.max(sd.t, sr.t);
  const shift: [number, number] = [syncAt - sd.t, syncAt - sr.t];
  const dt = design.dt_s;
  const durOf = (r: Replay) => Math.max(0, (r.frame_count - 1) * r.dt_s);
  const duration = Math.max(durOf(design) + shift[0], durOf(reverted) + shift[1]);
  const frameCount = Math.floor(duration / dt + 1e-9) + 1;
  const stride = design.channels.length;
  const len = design.track.length_m * 100;

  const resample = (src: Replay, by: number): number[] => {
    const out = new Array<number>(frameCount * stride);
    const srcDur = durOf(src);
    const srcFrames = src.frames[0] ?? [];
    let lastSrc = -1;
    for (let f = 0; f < frameCount; f++) {
      const tau = Math.min(srcDur, Math.max(0, f * dt - by));
      const o = f * stride;
      // On a recorded frame, copy it exactly: no rounding drift, gear and flags intact.
      const x = tau / src.dt_s;
      const xi = Math.round(x);
      if (Math.abs(x - xi) < 1e-6) {
        for (let k = 0; k < stride; k++) out[o + k] = srcFrames[xi * stride + k] ?? 0;
        if (CH.flags < stride) {
          let sticky = 0;
          for (let i = lastSrc + 1; i <= xi; i++) sticky |= srcFrames[i * stride + CH.flags] ?? 0;
          if (xi > lastSrc) lastSrc = xi;
          out[o + CH.flags] =
            ((srcFrames[xi * stride + CH.flags] ?? 0) & ~STICKY) | (sticky & STICKY);
        }
        continue;
      }
      const s = interpolateCar(src, 0, tau);
      const lap = Math.floor(s.progress_cm / len);
      out[o + CH.x_cm] = round(s.x_cm);
      out[o + CH.y_cm] = round(s.y_cm);
      out[o + CH.heading_mrad] = round(s.heading_mrad);
      out[o + CH.speed_cms] = round(s.speed_cms);
      out[o + CH.steer_mrad] = round(s.steer_mrad);
      out[o + CH.throttle_pct] = round(s.throttle_pct);
      out[o + CH.brake_pct] = round(s.brake_pct);
      out[o + CH.gear] = s.gear;
      out[o + CH.lap] = lap;
      out[o + CH.s_cm] = round(s.progress_cm - lap * len);
      out[o + CH.wear_permille] = round(s.wear_permille);
      // Sticky effect bits carry over from every source frame passed since the last output.
      const i1 = Math.floor(tau / src.dt_s + 1e-6);
      let sticky = 0;
      for (let i = lastSrc + 1; i <= i1; i++) sticky |= srcFrames[i * stride + CH.flags] ?? 0;
      if (i1 > lastSrc) lastSrc = i1;
      out[o + CH.flags] = (s.flags & ~STICKY) | (sticky & STICKY);
    }
    return out;
  };

  const shiftEvents = (r: Replay, car: number, by: number) =>
    r.events
      .filter((e) => e.car === 0 && e.type !== 'fastest_lap' && e.type !== 'overtake')
      .map((e) => ({ ...e, car, t_s: Math.round((e.t_s + by) * 1000) / 1000 }));

  const carOf = (r: Replay, id: string, name: string) => ({
    ...r.cars[0]!,
    car_id: id,
    name,
  });

  const replay: Replay = {
    ...design,
    frame_count: frameCount,
    cars: [carOf(design, 'design', 'Design'), carOf(reverted, 'reverted', 'Reverted')],
    frames: [resample(design, shift[0]), resample(reverted, shift[1])],
    events: [
      ...shiftEvents(design, DESIGN_CAR, shift[0]),
      ...shiftEvents(reverted, REVERTED_CAR, shift[1]),
    ]
      .filter((e) => e.t_s <= duration)
      .sort((a, b) => a.t_s - b.t_s || a.car - b.car),
  };
  return {
    replay,
    shift,
    section,
    syncAt,
    startAt: Math.max(0, syncAt - LEAD_IN_S),
    syncLabel: sd.label,
  };
}

export interface GhostGap {
  /** Null when level. */
  ahead: number | null;
  /** How long ago the car ahead was where the other is now, s. */
  seconds: number | null;
  meters: number;
}

const finishCache = new WeakMap<Replay, [number | undefined, number | undefined]>();
function finishTimes(replay: Replay): [number | undefined, number | undefined] {
  let f = finishCache.get(replay);
  if (!f) {
    const at = (car: number) =>
      replay.events.find((e) => e.type === 'finish' && e.car === car)?.t_s;
    f = [at(DESIGN_CAR), at(REVERTED_CAR)];
    finishCache.set(replay, f);
  }
  return f;
}

export function ghostGap(replay: Replay, t: number): GhostGap {
  const p0 = interpolateCar(replay, DESIGN_CAR, t).progress_cm;
  const p1 = interpolateCar(replay, REVERTED_CAR, t).progress_cm;
  const meters = Math.abs(p0 - p1) / 100;
  // Once both have finished, the gap is the one at the line.
  const [f0, f1] = finishTimes(replay);
  if (f0 !== undefined && f1 !== undefined && t >= Math.max(f0, f1)) {
    const d = f1 - f0;
    if (Math.abs(d) < 0.0005) return { ahead: null, seconds: 0, meters: 0 };
    return { ahead: d > 0 ? DESIGN_CAR : REVERTED_CAR, seconds: Math.abs(d), meters };
  }
  // Level when the readout would show 0.0 m.
  if (meters < 0.05) return { ahead: null, seconds: 0, meters: 0 };
  const ahead = p0 > p1 ? DESIGN_CAR : REVERTED_CAR;
  const behind = ahead === DESIGN_CAR ? REVERTED_CAR : DESIGN_CAR;
  const g = gapSeconds(replay, behind, ahead, t);
  return { ahead, seconds: g && 'seconds' in g ? g.seconds : null, meters };
}

export { progressAt as ghostProgressAt };
