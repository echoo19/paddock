/**
 * Timing tower: running order and gaps at a playback time, following the
 * "Replay playback" rules in schemas/SIM_API.md.
 *
 * While cars are racing they rank by race progress (lap * length + s). Once a
 * car has stopped (taken the flag, been flagged at its first crossing, or
 * retired), and for every car at the last frame, its order, status, and gap
 * come from the official RaceResult classification when the stage has it.
 * The replay alone cannot settle every case: two cars retired on the same lap
 * rank by who crossed the line first, not by who rolled farther afterwards,
 * and a car stopped at its first crossing has no finish event.
 *
 * Without the result (time trials, or a replay shown on its own), stopped cars
 * rank by laps completed and then by when they stopped.
 *
 * Gaps for running cars use gapSeconds() from @paddock/shared: the time since
 * the car ahead was where this car is now, or a lap deficit.
 */
import { gapSeconds, type ClassificationRow } from '@paddock/shared';
import { formatLapTime } from '../lib/format';
import { finishedBy, isRetired, poseAt, type FinishInfo, type ReplayIndex } from './replay-index';

export type GapDisplay =
  | { kind: 'leader' }
  | { kind: 'seconds'; seconds: number }
  | { kind: 'laps'; laps: number }
  | { kind: 'none' }
  | { kind: 'out' };

export type CarStatus = 'grid' | 'running' | 'finished' | 'retired';

export interface TowerRow {
  car: number;
  position: number;
  status: CarStatus;
  /** Gap to the leader. */
  gap: GapDisplay;
  /** Gap to the car one place ahead. */
  interval: GapDisplay;
  /** Lap the car is on, 1-based, clamped to the race distance. */
  lap: number;
  progressCm: number;
  hasFastestLap: boolean;
  /**
   * Track-limits penalty seconds given so far: the sum of the car's penalty
   * events up to t, or the official total once the row is settled. 0 for none.
   */
  penaltyS: number;
  /** Total race time once the car has taken the flag. */
  finishTime?: number;
  /** The official classification row, once this row is settled by it. */
  official?: ClassificationRow;
}

interface Standing {
  car: number;
  /** Sort key: race progress, or laps completed times length once stopped. */
  key: number;
  progress: number;
  finish: FinishInfo | undefined;
  retired: boolean;
  stoppedAt: number | undefined;
  /** For a stopped car without an official row: when it last crossed the line. */
  crossT: number | undefined;
  official: ClassificationRow | undefined;
  grid: boolean;
}

/** The line a car is flagged at once the race is decided at time `decided`: its next crossing. */
function nextLine(index: ReplayIndex, car: number, decided: number): number {
  const p = poseAt(index, car, decided).progressCm;
  return (Math.floor(p / index.lengthCm) + 1) * index.lengthCm;
}

function standingsAt(index: ReplayIndex, t: number): Standing[] {
  const atEnd = t >= index.duration;
  const firstFinish = Math.min(...index.finish.map((f) => f?.t ?? Infinity));
  const decided = Number.isFinite(firstFinish) && firstFinish <= t ? firstFinish : undefined;
  return index.cars.map((_, car) => {
    const finish = finishedBy(index, car, t);
    const retired = !finish && isRetired(index, car, t);
    const settled = index.settledAt[car];
    const stopped = settled !== undefined && settled <= t;
    const row = index.official[car];
    const official = row && (stopped || atEnd) ? row : undefined;
    const rawT = retired ? (index.retiredAt[car] ?? t) : stopped ? (settled ?? t) : t;
    const raw = poseAt(index, car, rawT).progressCm;
    let key = raw;
    let crossT: number | undefined;
    // A running car cannot be ahead of the line it is about to be flagged at:
    // the race distance, or once the race is decided, its next crossing. Event
    // times are rounded, so without this a car can look past the line for an
    // instant before its finish registers and briefly outrank cars that have
    // already finished.
    const flagLine = Math.min(
      index.laps * index.lengthCm,
      decided === undefined ? Infinity : nextLine(index, car, decided),
    );
    if (official) {
      key = official.laps_completed * index.lengthCm;
    } else if (finish) {
      key = finish.lap * index.lengthCm;
      crossT = finish.t;
    } else if (!retired && !stopped && raw >= flagLine) {
      key = flagLine;
      crossT = crossingTime(index, car, flagLine);
    } else if (stopped || retired) {
      // SIM_API classification: laps completed, then the time of the last counted crossing.
      const laps = Math.max(0, Math.floor(raw / index.lengthCm));
      key = laps * index.lengthCm;
      crossT = laps > 0 ? crossingTime(index, car, key) : 0;
    }
    return {
      car,
      key,
      progress: raw,
      finish,
      retired: official ? official.status === 'dnf' : retired,
      stoppedAt: stopped || retired ? (settled ?? index.retiredAt[car]) : undefined,
      crossT,
      official,
      grid: raw < 0,
    };
  });
}

/**
 * Settled cars with an official row keep their official order among
 * themselves. Every comparison with a running car uses the progress key, and
 * an official key (laps completed times length) never exceeds a settled car's
 * neighbours in the official order, so the order is consistent.
 */
function compareStanding(a: Standing, b: Standing): number {
  if (a.official && b.official) return a.official.position - b.official.position;
  if (a.key !== b.key) return b.key - a.key;
  if (a.official) return -1;
  if (b.official) return 1;
  if (a.crossT !== undefined && b.crossT !== undefined && a.crossT !== b.crossT)
    return a.crossT - b.crossT;
  if (a.stoppedAt !== undefined && !a.retired && b.stoppedAt === undefined) return -1;
  if (b.stoppedAt !== undefined && !b.retired && a.stoppedAt === undefined) return 1;
  return a.car - b.car;
}

/** First time (interpolated between frames) the car's progress reached `progressCm`. */
function crossingTime(index: ReplayIndex, car: number, progressCm: number): number {
  const { replay } = index;
  let lo = 0;
  let hi = replay.frame_count - 1;
  const p = (f: number) => poseAt(index, car, f * replay.dt_s).progressCm;
  if (p(hi) < progressCm) return hi * replay.dt_s;
  if (p(0) >= progressCm) return 0;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (p(mid) >= progressCm) hi = mid;
    else lo = mid;
  }
  const a = p(lo);
  const b = p(hi);
  return (lo + (b > a ? (progressCm - a) / (b - a) : 0)) * replay.dt_s;
}

/** Running order at time t, car indices leader first. Cheap: no gap search. */
export function orderAt(index: ReplayIndex, t: number): number[] {
  return standingsAt(index, t)
    .sort(compareStanding)
    .map((s) => s.car);
}

export function leaderAt(index: ReplayIndex, t: number): number {
  return orderAt(index, t)[0] ?? 0;
}

/** Gap from the official rows: seconds on the winner's lap, a lap deficit, or out for a DNF. */
function officialGap(
  index: ReplayIndex,
  behind: ClassificationRow,
  ahead: ClassificationRow,
): GapDisplay {
  if (behind.status === 'dnf') return { kind: 'out' };
  const laps = ahead.laps_completed - behind.laps_completed;
  if (laps > 0) return { kind: 'laps', laps };
  const gb = behind.gap_s ?? (behind.position === 1 ? 0 : undefined);
  const ga = ahead.gap_s ?? (ahead.position === 1 ? 0 : undefined);
  if (gb !== undefined && ga !== undefined)
    return { kind: 'seconds', seconds: Math.max(0, gb - ga) };
  return { kind: 'none' };
}

function gapBetween(index: ReplayIndex, behind: Standing, ahead: Standing, t: number): GapDisplay {
  if (behind.official && ahead.official) return officialGap(index, behind.official, ahead.official);
  if (behind.retired) return { kind: 'out' };
  if (behind.finish && ahead.finish) {
    const laps = ahead.finish.lap - behind.finish.lap;
    if (laps > 0) return { kind: 'laps', laps };
    return {
      kind: 'seconds',
      seconds: Math.max(0, behind.finish.totalTime - ahead.finish.totalTime),
    };
  }
  if (behind.stoppedAt !== undefined) {
    const laps = Math.floor(ahead.key / index.lengthCm) - Math.floor(behind.key / index.lengthCm);
    return laps > 0 ? { kind: 'laps', laps } : { kind: 'none' };
  }
  const g = gapSeconds(index.replay, behind.car, ahead.car, t);
  if (g === null) return { kind: 'none' };
  if ('laps' in g) return g.laps > 0 ? { kind: 'laps', laps: g.laps } : { kind: 'none' };
  return { kind: 'seconds', seconds: Math.max(0, g.seconds) };
}

/** Penalty seconds each car has been given by time t, from penalty events. */
export function penaltiesAt(index: ReplayIndex, t: number): number[] {
  const out = new Array<number>(index.cars.length).fill(0);
  for (const e of index.penalties) {
    if (e.t_s > t) break;
    out[e.car] = (out[e.car] ?? 0) + (e.time_s ?? 0);
  }
  return out;
}

/** The latest penalty given by time t, for the broadcast moment. */
export function penaltyAt(
  index: ReplayIndex,
  t: number,
): { car: number; lap: number; time: number; at: number } | undefined {
  let last: { car: number; lap: number; time: number; at: number } | undefined;
  for (const e of index.penalties) {
    if (e.t_s > t) break;
    last = { car: e.car, lap: e.lap ?? 0, time: e.time_s ?? 0, at: e.t_s };
  }
  return last;
}

/** Which car holds the fastest lap at time t, from fastest_lap events. */
export function fastestLapAt(
  index: ReplayIndex,
  t: number,
): { car: number; lap: number; time: number; at: number } | undefined {
  let last: { car: number; lap: number; time: number; at: number } | undefined;
  for (const e of index.fastestLaps) {
    if (e.t_s > t) break;
    last = { car: e.car, lap: e.lap ?? 0, time: e.time_s ?? 0, at: e.t_s };
  }
  return last;
}

export function computeTower(index: ReplayIndex, t: number): TowerRow[] {
  const sorted = standingsAt(index, t).sort(compareStanding);
  const leader = sorted[0];
  const fastest = fastestLapAt(index, t);
  const penalties = penaltiesAt(index, t);
  return sorted.map((s, i) => {
    const ahead = sorted[i - 1];
    const status: CarStatus = s.official
      ? s.official.status === 'dnf'
        ? 'retired'
        : 'finished'
      : s.finish
        ? 'finished'
        : s.retired
          ? 'retired'
          : s.stoppedAt !== undefined
            ? 'finished'
            : s.grid && t <= 0
              ? 'grid'
              : 'running';
    const lapsDone = s.official?.laps_completed ?? s.finish?.lap;
    const lap = Math.min(
      index.laps,
      Math.max(1, lapsDone !== undefined ? lapsDone : Math.floor(s.progress / index.lengthCm) + 1),
    );
    const finishTime =
      s.official && s.official.status === 'finished' && s.official.laps_completed > 0
        ? s.official.total_time_s
        : s.finish?.totalTime;
    return {
      car: s.car,
      position: i + 1,
      status,
      gap: i === 0 || !leader ? { kind: 'leader' } : gapBetween(index, s, leader, t),
      interval: i === 0 || !ahead ? { kind: 'leader' } : gapBetween(index, s, ahead, t),
      lap,
      progressCm: s.progress,
      hasFastestLap: fastest?.car === s.car,
      penaltyS:
        Math.round((s.official ? (s.official.penalty_s ?? 0) : (penalties[s.car] ?? 0)) * 1000) /
        1000,
      ...(finishTime !== undefined && status === 'finished' ? { finishTime } : {}),
      ...(s.official ? { official: s.official } : {}),
    };
  });
}

/** Lap counter for the broadcast overlay. */
export interface LapCounter {
  lap: number;
  laps: number;
  finished: boolean;
  finalLap: boolean;
}

export function lapCounterAt(index: ReplayIndex, t: number): LapCounter {
  const order = standingsAt(index, t).sort(compareStanding);
  const lead = order[0];
  const finished = index.finish.some((f) => f !== undefined && f.t <= t);
  const raw = lead ? Math.floor(lead.key / index.lengthCm) + 1 : 1;
  const lap = Math.min(index.laps, Math.max(1, raw));
  return { lap, laps: index.laps, finished, finalLap: !finished && lap === index.laps };
}

/**
 * The gap column text for an official classification row. The results panel
 * and the settled tower rows both use this, so they always agree.
 */
export function resultGapText(row: ClassificationRow, winnerLaps: number): string {
  if (row.status === 'dnf') return 'DNF';
  if (row.position === 1)
    return row.laps_completed > 0 ? formatLapTime(row.total_time_s) : 'Leader';
  if (row.gap_s !== undefined) return `+${row.gap_s.toFixed(3)}`;
  const laps = winnerLaps - row.laps_completed;
  return laps > 0 ? `+${laps} ${laps === 1 ? 'Lap' : 'Laps'}` : '';
}

/** The exact text in a tower row's gap column. */
export function towerGapText(row: TowerRow, singleCar: boolean, winnerLaps?: number): string {
  if (row.official && !singleCar) {
    return resultGapText(row.official, winnerLaps ?? row.official.laps_completed);
  }
  if (row.position === 1 && row.finishTime !== undefined && !singleCar)
    return formatLapTime(row.finishTime);
  return gapLabel(row.gap, singleCar ? '' : 'Leader');
}

/** The text the tower shows for a gap. */
export function gapLabel(g: GapDisplay, leaderText = 'Leader'): string {
  switch (g.kind) {
    case 'leader':
      return leaderText;
    case 'seconds':
      return `+${g.seconds.toFixed(3)}`;
    case 'laps':
      return `+${g.laps} ${g.laps === 1 ? 'Lap' : 'Laps'}`;
    case 'out':
      return 'DNF';
    case 'none':
      return '';
  }
}
