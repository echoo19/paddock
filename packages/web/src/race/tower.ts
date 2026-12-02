// Timing tower order and gaps at a playback time, per "Replay playback" in schemas/SIM_API.md.
// Stopped cars take the official classification when the stage has it, since the replay alone
// cannot order two cars retired on the same lap.
import { gapSeconds, type ClassificationRow } from '@gt3/shared';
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
  gap: GapDisplay;
  /** Gap to the car one place ahead. */
  interval: GapDisplay;
  /** 1-based, clamped to the race distance. */
  lap: number;
  progressCm: number;
  hasFastestLap: boolean;
  /** All penalty seconds given so far, or the official total once settled. */
  penaltyS: number;
  /** The stewards' share of penaltyS; the rest is track limits. */
  stewardsS: number;
  finishTime?: number;
  official?: ClassificationRow;
  /** Both this row and the official winner in P1 are settled, so the official gap text applies. */
  officialText?: true;
}

interface Standing {
  car: number;
  /** Race progress, or laps completed times length once stopped. */
  key: number;
  progress: number;
  finish: FinishInfo | undefined;
  retired: boolean;
  stoppedAt: number | undefined;
  /** After the flag a running car is flagged at its next crossing, so one more than now. */
  classLaps: number;
  /**
   * Classification time with penalties. A running car after the flag is projected to its
   * flag line from its gap to the first car across. Undefined for running cars before the flag.
   */
  total: number | undefined;
  official: ClassificationRow | undefined;
  grid: boolean;
}

function flagAt(
  index: ReplayIndex,
  t: number,
): { car: number; t: number; laps: number } | undefined {
  let best: { car: number; t: number; laps: number } | undefined;
  index.finish.forEach((f, car) => {
    if (f && f.t <= t && (!best || f.t < best.t)) best = { car, t: f.t, laps: f.lap };
  });
  return best;
}

function nextLine(index: ReplayIndex, car: number, decided: number): number {
  const p = poseAt(index, car, decided).progressCm;
  return (Math.floor(p / index.lengthCm) + 1) * index.lengthCm;
}

function standingsAt(index: ReplayIndex, t: number): Standing[] {
  const atEnd = t >= index.duration;
  const flag = flagAt(index, t);
  const penalties = penaltiesAt(index, t);
  const L = index.lengthCm;
  return index.cars.map((_, car) => {
    const finish = finishedBy(index, car, t);
    const retired = !finish && isRetired(index, car, t);
    const settled = index.settledAt[car];
    const stopped = settled !== undefined && settled <= t;
    const row = index.official[car];
    const official = row && (stopped || atEnd) ? row : undefined;
    const rawT = retired ? (index.retiredAt[car] ?? t) : stopped ? (settled ?? t) : t;
    const raw = poseAt(index, car, rawT).progressCm;
    const penalty = penalties[car] ?? 0;
    let key = raw;
    let total: number | undefined;
    let classLaps = Math.max(0, Math.floor(raw / L));
    // Clamp a running car to its flag line. Event times are rounded, so without this a car
    // can look past the line for an instant and outrank cars that already finished.
    const flagLine = Math.min(
      index.laps * L,
      flag === undefined ? Infinity : nextLine(index, car, flag.t),
    );
    if (official) {
      key = official.laps_completed * L;
      classLaps = official.laps_completed;
      total = official.total_time_s;
    } else if (finish) {
      key = finish.lap * L;
      classLaps = finish.lap;
      total = finish.t + penalty;
    } else if (!retired && !stopped && raw >= flagLine) {
      key = flagLine;
      classLaps = Math.round(flagLine / L);
      total = (classLaps > 0 ? crossingTime(index, car, flagLine) : 0) + penalty;
    } else if (stopped || retired) {
      key = classLaps * L;
      total = (classLaps > 0 ? crossingTime(index, car, key) : 0) + penalty;
    } else if (flag) {
      // Projected: as long to the line as the first car across took from the same point.
      classLaps = Math.round(flagLine / L);
      if (classLaps === 0) total = penalty;
      else {
        const same = raw + (flag.laps - classLaps) * L;
        total = t + (flag.t - crossingTime(index, flag.car, same)) + penalty;
      }
    }
    return {
      car,
      key,
      progress: raw,
      finish,
      retired: official ? official.status === 'dnf' : retired,
      stoppedAt: stopped || retired ? (settled ?? index.retiredAt[car]) : undefined,
      classLaps,
      total,
      official,
      grid: raw < 0,
    };
  });
}

/**
 * Before the flag: order on the road, and penalties move nobody. From the flag: the
 * classification as it stands (laps, total with penalties, progress, grid), so the tower
 * ends as the result.
 */
function compareStanding(a: Standing, b: Standing, decided: boolean): number {
  if (a.official && b.official) return a.official.position - b.official.position;
  if (decided && a.total !== undefined && b.total !== undefined) {
    if (a.classLaps !== b.classLaps) return b.classLaps - a.classLaps;
    if (a.total !== b.total) return a.total - b.total;
    if (a.progress !== b.progress) return b.progress - a.progress;
    return a.car - b.car;
  }
  if (a.key !== b.key) return b.key - a.key;
  if (a.official) return -1;
  if (b.official) return 1;
  if (a.total !== undefined && b.total !== undefined) {
    if (a.total !== b.total) return a.total - b.total;
    if (a.progress !== b.progress) return b.progress - a.progress;
    return a.car - b.car;
  }
  if (a.stoppedAt !== undefined && !a.retired && b.stoppedAt === undefined) return -1;
  if (b.stoppedAt !== undefined && !b.retired && a.stoppedAt === undefined) return 1;
  return a.car - b.car;
}

function sortedAt(index: ReplayIndex, t: number): Standing[] {
  const decided = flagAt(index, t) !== undefined;
  // A ghost is drawn, never placed.
  return standingsAt(index, t)
    .filter((s) => s.car !== index.ghost)
    .sort((a, b) => compareStanding(a, b, decided));
}

/** Interpolated between frames. */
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

/** Car indices, leader first. */
export function orderAt(index: ReplayIndex, t: number): number[] {
  return sortedAt(index, t).map((s) => s.car);
}

export function leaderAt(index: ReplayIndex, t: number): number {
  return orderAt(index, t)[0] ?? 0;
}

/**
 * The highest-placed car still racing, so the camera shows each car to the line. Once all
 * have stopped, the last to stop, so the replay does not end on a whip pan.
 */
export function leadSubjectAt(index: ReplayIndex, t: number): number {
  const sorted = sortedAt(index, t);
  const racing = sorted.find((s) => s.stoppedAt === undefined && !s.retired && !s.finish);
  if (racing) return racing.car;
  let last: Standing | undefined;
  for (const s of sorted) if (!last || (s.stoppedAt ?? 0) > (last.stoppedAt ?? 0)) last = s;
  return last?.car ?? 0;
}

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

function gapBetween(
  index: ReplayIndex,
  behind: Standing,
  ahead: Standing,
  t: number,
  decided: boolean,
): GapDisplay {
  if (behind.official && ahead.official) return officialGap(index, behind.official, ahead.official);
  if (behind.retired) return { kind: 'out' };
  if (decided || behind.stoppedAt !== undefined) {
    const laps = ahead.classLaps - behind.classLaps;
    if (laps > 0) return { kind: 'laps', laps };
    if (behind.total !== undefined && ahead.total !== undefined && !ahead.retired)
      return { kind: 'seconds', seconds: Math.max(0, behind.total - ahead.total) };
    return { kind: 'none' };
  }
  const g = gapSeconds(index.replay, behind.car, ahead.car, t);
  if (g === null) return { kind: 'none' };
  if ('laps' in g) return g.laps > 0 ? { kind: 'laps', laps: g.laps } : { kind: 'none' };
  return { kind: 'seconds', seconds: Math.max(0, g.seconds) };
}

/** An event without a source is track limits. */
export type PenaltySource = 'track_limits' | 'stewards';
export const sourceOf = (e: { source?: PenaltySource }): PenaltySource =>
  e.source ?? 'track_limits';

export function penaltiesAt(index: ReplayIndex, t: number, only?: PenaltySource): number[] {
  const out = new Array<number>(index.cars.length).fill(0);
  for (const e of index.penalties) {
    if (e.t_s > t) break;
    if (only && sourceOf(e) !== only) continue;
    out[e.car] = (out[e.car] ?? 0) + (e.time_s ?? 0);
  }
  return out;
}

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

/** How long a lower-third moment stays up, replay seconds. */
export const MOMENT_S = 4.5;

export interface PenaltyMoment {
  car: number;
  lap: number;
  time: number;
  at: number;
  source: PenaltySource;
}

/** Oldest first. Penalties come in bunches, so each is listed and leaves on its own clock. */
export function penaltiesShownAt(index: ReplayIndex, t: number): PenaltyMoment[] {
  const out: PenaltyMoment[] = [];
  for (const e of index.penalties) {
    if (e.t_s > t) break;
    if (t - e.t_s < MOMENT_S)
      out.push({
        car: e.car,
        lap: e.lap ?? 0,
        time: e.time_s ?? 0,
        at: e.t_s,
        source: sourceOf(e),
      });
  }
  return out;
}

export function penaltyLabel(
  totalS: number,
  stewardsS: number,
  fmt: (s: number) => string,
): string {
  const track = Math.round((totalS - stewardsS) * 1000) / 1000;
  if (stewardsS > 0 && track > 0)
    return `Penalties ${fmt(totalS)}: steward penalty ${fmt(stewardsS)}, track limits ${fmt(track)}`;
  if (stewardsS > 0) return `Steward penalty ${fmt(totalS)}`;
  return `Track-limits penalty ${fmt(totalS)}`;
}

/** Simulator contact intensity, 0-1. */
export const CONTACT_MOMENT_INTENSITY = 0.25;

export interface ContactMoment {
  /** The car that did the hitting. */
  car: number;
  other: number;
  /** First touch. */
  at: number;
  /** Latest touch. */
  last: number;
}

/**
 * The latest strong touch, or one involving `focus`. Touches between the same two cars each
 * within MOMENT_S of the last are one moment, so leaning on a car is named once.
 */
export function contactMomentAt(
  index: ReplayIndex,
  t: number,
  focus: number | null = null,
): ContactMoment | undefined {
  let cur: ContactMoment | undefined;
  for (const e of index.replay.events) {
    if (e.t_s > t) break;
    if (e.type !== 'contact' || e.other_car === undefined) continue;
    const strong = (e.intensity ?? 0) >= CONTACT_MOMENT_INTENSITY;
    const mine = focus !== null && (e.car === focus || e.other_car === focus);
    if (!strong && !mine) continue;
    const same =
      cur &&
      e.t_s - cur.last < MOMENT_S &&
      ((cur.car === e.car && cur.other === e.other_car) ||
        (cur.car === e.other_car && cur.other === e.car));
    if (same && cur) cur.last = e.t_s;
    else cur = { car: e.car, other: e.other_car, at: e.t_s, last: e.t_s };
  }
  return cur && t - cur.last < MOMENT_S ? cur : undefined;
}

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
  const sorted = sortedAt(index, t);
  const decided = flagAt(index, t) !== undefined;
  const leader = sorted[0];
  const fastest = fastestLapAt(index, t);
  const penalties = penaltiesAt(index, t);
  const stewards = penaltiesAt(index, t, 'stewards');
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
        : !s.official && s.total !== undefined && s.key > 0
          ? s.total
          : undefined;
    return {
      car: s.car,
      position: i + 1,
      status,
      // When every car is out, nobody won and P1 reads DNF too.
      gap:
        i === 0 || !leader
          ? s.retired
            ? { kind: 'out' }
            : { kind: 'leader' }
          : gapBetween(index, s, leader, t, decided),
      interval: i === 0 || !ahead ? { kind: 'leader' } : gapBetween(index, s, ahead, t, decided),
      lap,
      progressCm: s.progress,
      hasFastestLap: fastest?.car === s.car,
      penaltyS:
        Math.round((s.official ? (s.official.penalty_s ?? 0) : (penalties[s.car] ?? 0)) * 1000) /
        1000,
      stewardsS: Math.round((stewards[s.car] ?? 0) * 1000) / 1000,
      ...(finishTime !== undefined && status === 'finished' ? { finishTime } : {}),
      ...(s.official ? { official: s.official } : {}),
      ...(s.official && leader?.official?.position === 1 ? { officialText: true as const } : {}),
    };
  });
}

export interface LapCounter {
  lap: number;
  laps: number;
  finished: boolean;
  finalLap: boolean;
}

export function lapCounterAt(index: ReplayIndex, t: number): LapCounter {
  const order = sortedAt(index, t);
  const lead = order[0];
  const finished = index.finish.some((f) => f !== undefined && f.t <= t);
  const raw = lead ? Math.floor(lead.key / index.lengthCm) + 1 : 1;
  const lap = Math.min(index.laps, Math.max(1, raw));
  return { lap, laps: index.laps, finished, finalLap: !finished && lap === index.laps };
}

/** Shared by the results panel and settled tower rows, so they agree. */
export function resultGapText(row: ClassificationRow, winnerLaps: number): string {
  if (row.status === 'dnf') return 'DNF';
  if (row.position === 1)
    return row.laps_completed > 0 ? formatLapTime(row.total_time_s) : 'Leader';
  if (row.gap_s !== undefined) return `+${row.gap_s.toFixed(3)}`;
  const laps = winnerLaps - row.laps_completed;
  return laps > 0 ? `+${laps} ${laps === 1 ? 'Lap' : 'Laps'}` : '';
}

export function towerGapText(row: TowerRow, singleCar: boolean, winnerLaps?: number): string {
  if (row.official && (row.officialText || row.official.status === 'dnf') && !singleCar) {
    return resultGapText(row.official, winnerLaps ?? row.official.laps_completed);
  }
  if (row.position === 1 && row.finishTime !== undefined && !singleCar)
    return formatLapTime(row.finishTime);
  return gapLabel(row.gap, singleCar ? '' : 'Leader');
}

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
