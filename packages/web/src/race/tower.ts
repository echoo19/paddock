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
 * rank as the classification does: laps completed, then the time of their
 * last counted crossing plus the penalties they were given, then progress,
 * then grid.
 *
 * Penalties are given when the excursion ends (the penalty event) and show in
 * the row from then on. Before the flag running cars rank on the road and a
 * penalty moves nobody. From the flag on the tower is the classification as it
 * stands: a running car is projected to its flag line from its gap on the road
 * to the first car across, plus its penalties (DESIGN.md, "Provisional
 * order").
 *
 * Before the flag, gaps for running cars use gapSeconds() from @gt3/shared:
 * the time since the car ahead was where this car is now, or a lap deficit.
 * Otherwise gaps are differences of total time, penalties included, and only
 * between cars classified on the same lap count.
 */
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
  /**
   * Of those, the stewards' (the penalty a car starts the race with, `source:
   * "stewards"`): the rest are track limits. A penalty is named by its source.
   */
  stewardsS: number;
  /** Total race time once the car has taken the flag. */
  finishTime?: number;
  /** The official classification row, once this row is settled by it. */
  official?: ClassificationRow;
  /**
   * The gap column reads the official text: this row is settled and so is the
   * official winner at the top of the tower, so the official gap is measured
   * from the car shown in P1.
   */
  officialText?: true;
}

interface Standing {
  car: number;
  /** Before the flag, the sort key: race progress, or laps completed times length once stopped. */
  key: number;
  progress: number;
  finish: FinishInfo | undefined;
  retired: boolean;
  stoppedAt: number | undefined;
  /**
   * Laps the car is classified with: laps completed once it has stopped; once
   * the flag is out, a running car is flagged at its next crossing, so one
   * more than it has now.
   */
  classLaps: number;
  /**
   * Classification time (SIM_API "Classification order"), penalties included:
   * for a stopped car the time of its last counted crossing (0 if it completed
   * no lap) plus its penalties; once the flag is out, for a running car the
   * time it would cross its flag line if it holds its gap to the first car
   * across, plus the penalties it has been given. Undefined before the flag
   * for running cars.
   */
  total: number | undefined;
  official: ClassificationRow | undefined;
  grid: boolean;
}

/** The first car across the line and when, once the flag is out at t. */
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

/** The line a car is flagged at once the race is decided at time `decided`: its next crossing. */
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
    // A running car cannot be ahead of the line it is about to be flagged at:
    // the race distance, or once the race is decided, its next crossing. Event
    // times are rounded, so without this a car can look past the line for an
    // instant before its finish registers and briefly outrank cars that have
    // already finished.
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
      // SIM_API classification: laps completed, then the time of the last
      // counted crossing (0 for no lap) plus penalties.
      key = classLaps * L;
      total = (classLaps > 0 ? crossingTime(index, car, key) : 0) + penalty;
    } else if (flag) {
      // Running after the flag: flagged at the next crossing. It needs as long
      // to get there as the first car across took from the same point of its
      // lap, so it crosses at t plus that.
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
 * Before the flag the tower is the order on the road: race progress, a
 * stopped car at the laps it completed. Pending penalties show in the rows
 * but move nobody.
 *
 * From the flag on it is the classification as it stands (SIM_API
 * "Classification order"): laps the car is classified with, then total time
 * with penalties, then progress, then grid. A stopped car's total is known; a
 * running car's is projected from its gap on the road to the first car
 * across, plus its penalties. So at the flag a penalised car drops behind the
 * cars that are within its penalty, and the tower ends as the result.
 * Official rows keep their official order among themselves.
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
  // A race ghost is drawn, never placed.
  return standingsAt(index, t)
    .filter((s) => s.car !== index.ghost)
    .sort((a, b) => compareStanding(a, b, decided));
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
  return sortedAt(index, t).map((s) => s.car);
}

export function leaderAt(index: ReplayIndex, t: number): number {
  return orderAt(index, t)[0] ?? 0;
}

/**
 * The car the leader camera follows: the highest-placed car still racing, so
 * once the leader has taken the flag and pulled off to park, the camera stays
 * with the race and shows each car to the line. When every car has stopped it
 * stays on the last one to stop, so the replay does not end on a whip pan.
 */
export function leadSubjectAt(index: ReplayIndex, t: number): number {
  const sorted = sortedAt(index, t);
  const racing = sorted.find((s) => s.stoppedAt === undefined && !s.retired && !s.finish);
  if (racing) return racing.car;
  let last: Standing | undefined;
  for (const s of sorted) if (!last || (s.stoppedAt ?? 0) > (last.stoppedAt ?? 0)) last = s;
  return last?.car ?? 0;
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
    // Classified on the same lap: the difference in total time, penalties included.
    if (behind.total !== undefined && ahead.total !== undefined && !ahead.retired)
      return { kind: 'seconds', seconds: Math.max(0, behind.total - ahead.total) };
    return { kind: 'none' };
  }
  const g = gapSeconds(index.replay, behind.car, ahead.car, t);
  if (g === null) return { kind: 'none' };
  if ('laps' in g) return g.laps > 0 ? { kind: 'laps', laps: g.laps } : { kind: 'none' };
  return { kind: 'seconds', seconds: Math.max(0, g.seconds) };
}

/** Who gave a penalty event: absent means track limits (SIM_API.md, "Steward penalties"). */
export type PenaltySource = 'track_limits' | 'stewards';
export const sourceOf = (e: { source?: PenaltySource }): PenaltySource =>
  e.source ?? 'track_limits';

/** Penalty seconds each car has been given by time t, from penalty events (of one source, if given). */
export function penaltiesAt(index: ReplayIndex, t: number, only?: PenaltySource): number[] {
  const out = new Array<number>(index.cars.length).fill(0);
  for (const e of index.penalties) {
    if (e.t_s > t) break;
    if (only && sourceOf(e) !== only) continue;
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

/** How long a lower-third moment stays up, in replay seconds (DESIGN.md 2.7). */
export const MOMENT_S = 4.5;

export interface PenaltyMoment {
  car: number;
  lap: number;
  time: number;
  at: number;
  source: PenaltySource;
}

/**
 * Every penalty given in the last MOMENT_S at time t, oldest first. Penalties
 * often come in bunches (a pack runs wide together), so the lower third lists
 * them all and each leaves on its own clock.
 */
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

/** A penalty in words, by its source: "Steward penalty +2 s", "Track-limits penalty +5 s". */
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

/** Contact strong enough to name in the lower third, as the simulator rates it (0-1). */
export const CONTACT_MOMENT_INTENSITY = 0.25;

export interface ContactMoment {
  /** The car that did the hitting. */
  car: number;
  /** The car it hit. */
  other: number;
  /** When the moment began: its first touch. */
  at: number;
  /** Its latest touch so far. */
  last: number;
}

/**
 * The contact the lower third names at time t: the latest touch that is
 * strong, or that involves the followed car. Touches between the same two
 * cars, each within MOMENT_S of the one before, are one moment, so a car
 * leaning on another is named once and not flashed again at every touch. The
 * moment is up until MOMENT_S after its latest touch.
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
      // A retired car never leads: when every car is out, nobody won and P1 reads DNF too.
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

/** Lap counter for the broadcast overlay. */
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
  if (row.official && (row.officialText || row.official.status === 'dnf') && !singleCar) {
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
