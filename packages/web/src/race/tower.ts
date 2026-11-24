/**
 * Timing tower: running order and gaps at a playback time, following the
 * "Replay playback" rules in schemas/SIM_API.md.
 *
 * Order: cars that have taken the flag rank by laps completed, then by when
 * they crossed the line; everyone else ranks by race progress (lap * length +
 * s). A retired car keeps the progress it had when it stopped. Ties fall back
 * to grid order. This matches the official classification once the race ends.
 *
 * Gaps use gapSeconds() from @paddock/shared: the time since the car ahead was
 * where this car is now, or a lap deficit. Finished cars show the difference in
 * total race time to the winner, exactly as the result does.
 */
import { gapSeconds } from '@paddock/shared';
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
  /** Total race time once the car has taken the flag. */
  finishTime?: number;
}

interface Standing {
  car: number;
  progress: number;
  finish: FinishInfo | undefined;
  retired: boolean;
  grid: boolean;
}

function standingsAt(index: ReplayIndex, t: number): Standing[] {
  return index.cars.map((_, car) => {
    const finish = finishedBy(index, car, t);
    const retired = !finish && isRetired(index, car, t);
    const raw = poseAt(index, car, retired ? (index.retiredAt[car] ?? t) : t).progressCm;
    return {
      car,
      progress: finish ? finish.lap * index.lengthCm : raw,
      finish,
      retired,
      grid: raw < 0,
    };
  });
}

function compareStanding(a: Standing, b: Standing): number {
  if (a.progress !== b.progress) return b.progress - a.progress;
  if (a.finish && b.finish) return a.finish.t - b.finish.t;
  if (a.finish) return -1;
  if (b.finish) return 1;
  return a.car - b.car;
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

function gapBetween(index: ReplayIndex, behind: Standing, ahead: Standing, t: number): GapDisplay {
  if (behind.retired) return { kind: 'out' };
  if (behind.finish && ahead.finish) {
    const laps = ahead.finish.lap - behind.finish.lap;
    if (laps > 0) return { kind: 'laps', laps };
    // The result's gaps come from unrounded times, so prefer them when known.
    const gb = index.officialGap[behind.car];
    const ga = index.officialGap[ahead.car] ?? (gb !== undefined ? 0 : undefined);
    if (gb !== undefined && ga !== undefined)
      return { kind: 'seconds', seconds: Math.max(0, gb - ga) };
    return {
      kind: 'seconds',
      seconds: Math.max(0, behind.finish.totalTime - ahead.finish.totalTime),
    };
  }
  if (behind.finish) return { kind: 'none' };
  const g = gapSeconds(index.replay, behind.car, ahead.car, t);
  if (g === null) return { kind: 'none' };
  if ('laps' in g) return g.laps > 0 ? { kind: 'laps', laps: g.laps } : { kind: 'none' };
  return { kind: 'seconds', seconds: Math.max(0, g.seconds) };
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
  return sorted.map((s, i) => {
    const ahead = sorted[i - 1];
    const status: CarStatus = s.finish
      ? 'finished'
      : s.retired
        ? 'retired'
        : s.grid && t <= 0
          ? 'grid'
          : 'running';
    const lap = Math.min(
      index.laps,
      Math.max(
        1,
        Math.floor((s.finish ? s.finish.lap * index.lengthCm - 1 : s.progress) / index.lengthCm) +
          1,
      ),
    );
    return {
      car: s.car,
      position: i + 1,
      status,
      gap: i === 0 || !leader ? { kind: 'leader' } : gapBetween(index, s, leader, t),
      interval: i === 0 || !ahead ? { kind: 'leader' } : gapBetween(index, s, ahead, t),
      lap,
      progressCm: s.progress,
      hasFastestLap: fastest?.car === s.car,
      ...(s.finish ? { finishTime: s.finish.totalTime } : {}),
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
  const raw = lead ? Math.floor(lead.progress / index.lengthCm) + 1 : 1;
  const lap = Math.min(index.laps, Math.max(1, raw));
  return { lap, laps: index.laps, finished, finalLap: !finished && lap === index.laps };
}

/** The exact text in a tower row's gap column. */
export function towerGapText(row: TowerRow, singleCar: boolean): string {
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
      return 'Out';
    case 'none':
      return '';
  }
}
