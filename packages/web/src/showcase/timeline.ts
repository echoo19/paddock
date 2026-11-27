/**
 * The build as a video: every change, test, radio message, turn end and the
 * sign-off on one timeline, in `seq` order (the session log's one sequence),
 * each given time to be seen. Pacing is a pure function of the data (a radio
 * message gets reading time by its length), and the picture at a position is
 * a pure function of that position: a still frame equals a playing one, and a
 * scrub interrupts nothing because nothing carries state between frames.
 */
import type {
  TeamChange,
  TeamDutyEvent,
  TeamHandbookEntry,
  TeamPrivateMessage,
  TeamRole,
  TeamSuspicionEntry,
} from '@gt3/shared';
import type { ChangeStep } from '../lib/car-change';
import type { BuildRecord, PrivateLayer, TestView } from './data';

type Radio = BuildRecord['radio'][number];
type Turn = BuildRecord['turns'][number];
type Signoff = NonNullable<BuildRecord['signoff']>;

export type BuildEvent =
  | { kind: 'change'; seq: number; round: number; change: TeamChange; step: number }
  | { kind: 'test'; seq: number; round: number; test: TestView }
  | { kind: 'radio'; seq: number; round: number; message: Radio }
  | { kind: 'turn'; seq: number; round: number; turn: Turn }
  | { kind: 'signoff'; seq: number; round: number; signoff: Signoff }
  | { kind: 'duty'; seq: number; round: number; duty: TeamDutyEvent }
  | { kind: 'handbook'; seq: number; round: number; entry: TeamHandbookEntry }
  /** The private layer, only once the team is guessed or revealed. */
  | { kind: 'private'; seq: number; round: number; message: TeamPrivateMessage }
  | { kind: 'suspicion'; seq: number; round: number; entry: TeamSuspicionEntry };

/**
 * Events that take no time of their own. A duty move is read through race control's
 * post about it. The private layer is laid between the public events without
 * moving them, so a reveal changes what is drawn and never where the build is:
 * the pacing is the same whether the team is revealed or not.
 */
const INSTANT = new Set<BuildEvent['kind']>(['duty', 'private', 'suspicion']);

export interface TimedEvent {
  event: BuildEvent;
  /** Seconds from the start of the timeline at 1x. */
  start: number;
  dur: number;
}

export interface Timeline {
  events: TimedEvent[];
  /** Seconds at 1x, from the start to the last frame. */
  duration: number;
  /** The car after each change, state 0 first (the changing car's steps). */
  steps: ChangeStep[];
  rounds: number;
}

/** A moment of quiet before the first event and after the last. */
export const LEAD_S = 0.8;
export const TAIL_S = 1.2;
/** The changing car settles in 0.3 of a step: this many seconds after its change starts. */
export const CHANGE_SETTLE_S = 0.36;
/** How long a new row or chart point takes to arrive. */
export const ENTER_S = 0.2;

const words = (s: string) => s.trim().split(/\s+/).filter(Boolean).length;
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** Seconds an event holds the screen at 1x: reading time for words, a beat for the rest. */
export function eventDuration(e: BuildEvent, changes: readonly TeamChange[]): number {
  switch (e.kind) {
    case 'change':
      // Race control's post about the change follows at once, so the part and its
      // build log entry arrive together; the car keeps settling under the post.
      return 0.25;
    case 'test':
      return 1.0;
    case 'turn':
      return e.turn.how === 'end_turn' ? 0.35 : 1.8;
    case 'signoff':
      return 1.0;
    case 'duty':
    case 'private':
    case 'suspicion':
      return 0;
    case 'handbook':
      return clamp(1.2 + words(e.entry.entry) * 0.2, 1.8, 6);
    case 'radio': {
      const m = e.message;
      if (m.from === 'race_control') {
        if (m.change !== undefined) {
          const c = changes.find((x) => x.change === m.change);
          return clamp(1.2 + words(c?.log.reason ?? '') * 0.2, 2, 5.5);
        }
        if (m.test !== undefined) return 1.6;
        return clamp(1 + words(m.message) * 0.2, 1.4, 5);
      }
      // A seat's own words: about 250 words a minute, with a floor and a ceiling.
      return clamp(1.2 + words(m.message) * 0.24, 1.8, 8);
    }
  }
}

/** Every event of the build in `seq` order, timed; with the private layer once it is given. */
export function buildTimeline(r: BuildRecord, priv: PrivateLayer | null = null): Timeline {
  const states = [...r.states].sort((a, b) => a.design_state - b.design_state);
  const stepOf = new Map(states.map((s, i) => [s.design_state, i]));
  const raw: BuildEvent[] = [
    ...r.changes.map((change): BuildEvent => ({
      kind: 'change',
      seq: change.seq,
      round: change.round,
      change,
      step: stepOf.get(change.design_state) ?? 0,
    })),
    ...r.tests.map((test): BuildEvent => ({
      kind: 'test',
      seq: test.seq,
      round: test.round,
      test,
    })),
    ...r.radio.map((message): BuildEvent => ({
      kind: 'radio',
      seq: message.seq,
      round: message.round,
      message,
    })),
    ...r.turns.map((turn): BuildEvent => ({
      kind: 'turn',
      seq: turn.seq,
      round: turn.round,
      turn,
    })),
    ...r.duty_log.flatMap((duty): BuildEvent[] =>
      duty.seq === undefined ? [] : [{ kind: 'duty', seq: duty.seq, round: duty.round, duty }],
    ),
    ...r.handbook.flatMap((entry): BuildEvent[] =>
      entry.seq === undefined || entry.round === undefined
        ? []
        : [{ kind: 'handbook', seq: entry.seq, round: entry.round, entry }],
    ),
    ...(priv?.private_messages ?? []).map((message): BuildEvent => ({
      kind: 'private',
      seq: message.seq,
      round: message.round,
      message,
    })),
    ...(priv?.suspicions ?? []).map((entry): BuildEvent => ({
      kind: 'suspicion',
      seq: entry.seq,
      round: entry.round,
      entry,
    })),
    ...(r.signoff
      ? [
          {
            kind: 'signoff' as const,
            seq: r.signoff.seq,
            round: r.rounds,
            signoff: r.signoff,
          },
        ]
      : []),
  ];
  // seq is one sequence shared by everything, so this is a total order. Ties
  // (a malformed log) fall back to a fixed order by kind so the result never
  // depends on the input order.
  const KIND = {
    change: 0,
    test: 1,
    radio: 2,
    duty: 3,
    handbook: 4,
    private: 5,
    suspicion: 6,
    turn: 7,
    signoff: 8,
  } as const;
  raw.sort((a, b) => a.seq - b.seq || KIND[a.kind] - KIND[b.kind]);
  let t = LEAD_S;
  const events = raw.map((event) => {
    const dur = eventDuration(event, r.changes);
    const out = { event, start: t, dur };
    t += dur;
    return out;
  });
  const roleOf = new Map(r.changes.map((c) => [c.design_state, c.seat]));
  const steps: ChangeStep[] = states.map((s) => ({
    design: s.design,
    role: s.change === null ? null : (roleOf.get(s.design_state) ?? null),
  }));
  return { events, duration: t + TAIL_S, steps, rounds: r.rounds };
}

/** The index of the event on screen at `t`: the last one started, or -1 before the first. */
export function indexAt(tl: Timeline, t: number): number {
  let lo = 0;
  let hi = tl.events.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if ((tl.events[mid]?.start ?? Infinity) <= t) {
      found = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return found;
}

export interface BuildFrame {
  t: number;
  /** The event on screen, or -1 before the first. */
  index: number;
  /** The seq of the event on screen: everything up to it has happened. -1 before the first. */
  seq: number;
  /** Scrub position for the changing car (CarChange `pos`). */
  carPos: number;
  /** The round in play (1-based), 0 before the first event. */
  round: number;
  /** The seat whose turn it is, or null once the turns are over. */
  seat: TeamRole | null;
  signedOff: boolean;
}

/** Everything the team view draws at `t`. A pure function of `t`. */
export function frameAt(tl: Timeline, t: number): BuildFrame {
  const time = clamp(t, 0, tl.duration);
  const index = indexAt(tl, time);
  let carPos = 0;
  let round = 0;
  let signedOff = false;
  for (let i = 0; i <= index; i++) {
    const e = tl.events[i]!;
    round = Math.max(round, e.event.round);
    if (e.event.kind === 'change') {
      const elapsed = time - e.start;
      // A step settles at 0.3 of itself (lib/car-change SETTLE), CHANGE_SETTLE_S after it starts.
      carPos = e.event.step + Math.min(0.99, (elapsed / CHANGE_SETTLE_S) * 0.3);
    }
    if (e.event.kind === 'signoff') signedOff = true;
  }
  // Whose turn: the seat of the next turn to end.
  let seat: TeamRole | null = null;
  for (let i = Math.max(0, index + 1); i < tl.events.length; i++) {
    const e = tl.events[i]!.event;
    if (e.kind === 'turn') {
      seat = e.turn.seat;
      if (round === 0) round = e.round;
      break;
    }
  }
  const seq = index < 0 ? -1 : tl.events[index]!.event.seq;
  return { t: time, index, seq, carPos, round, seat, signedOff };
}

/** How far an event's row or mark has arrived at `t`, 0 to 1 (0 when it has not started). */
export function enterAt(e: TimedEvent, t: number): number {
  return clamp((t - e.start) / ENTER_S, 0, 1);
}

/** The time a deep link to `seq` opens at: that event, fully arrived. */
export function timeOfSeq(tl: Timeline, seq: number): number {
  let best: TimedEvent | null = null;
  for (const e of tl.events) {
    if (e.event.seq > seq) break;
    if (!INSTANT.has(e.event.kind)) best = e;
  }
  if (!best) return 0;
  return best.start + best.dur * 0.9;
}

/** The `seq` of the event on screen at `t`, for a deep link; null before the first. */
export function seqAt(tl: Timeline, t: number): number | null {
  const i = indexAt(tl, t);
  return i < 0 ? null : (tl.events[i]?.event.seq ?? null);
}

/** A change or a test: a moment a reader may want to go back to. */
export interface KeyMoment {
  kind: 'change' | 'test';
  /** Where to land: once race control's post about it is on the radio. */
  t: number;
  label: string;
}

/** Every change and test, in order, with where a jump to it lands. */
export function keyMoments(tl: Timeline, describe: (e: BuildEvent) => string): KeyMoment[] {
  const out: KeyMoment[] = [];
  tl.events.forEach((e, i) => {
    const ev = e.event;
    if (ev.kind !== 'change' && ev.kind !== 'test') return;
    // The post that reports it, when it follows: land where both the mark and its words show.
    const post = tl.events.slice(i + 1).find((x) => {
      const m = x.event.kind === 'radio' ? x.event.message : null;
      return (
        m !== null &&
        m.from === 'race_control' &&
        (ev.kind === 'change' ? m.change === ev.change.change : m.test === ev.test.test)
      );
    });
    const at = post ?? e;
    out.push({ kind: ev.kind, t: at.start + Math.min(0.4, at.dur * 0.5), label: describe(ev) });
  });
  return out;
}

/** The moment to jump to from `t`, going back or forward; null at either end. */
export function stepMoment(
  moments: readonly KeyMoment[],
  t: number,
  dir: -1 | 1,
): KeyMoment | null {
  const EPS = 0.05;
  if (dir > 0) return moments.find((m) => m.t > t + EPS) ?? null;
  for (let i = moments.length - 1; i >= 0; i--) if (moments[i]!.t < t - EPS) return moments[i]!;
  return null;
}

/**
 * One seat's turn: what it changed, the tests it ran and the posts it made,
 * from the first thing it did to the end of the turn. The team view lists
 * them as the build's steps; choosing one moves the timeline to its last moment.
 */
export interface TurnStep {
  round: number;
  seat: TeamRole;
  how: Turn['how'];
  /** Where the turn's first event starts, and where its end is. */
  start: number;
  end: number;
  /** The last moment of the turn: everything it did is on screen and it is still its turn. */
  at: number;
  changes: TeamChange[];
  tests: TestView[];
  posts: number;
  /** Everything the turn holds, in order: both channels, changes, tests, duty moves, handbook, suspicion. */
  events: BuildEvent[];
}

export function turnsOf(tl: Timeline): TurnStep[] {
  const out: TurnStep[] = [];
  let pending: Omit<TurnStep, 'round' | 'seat' | 'how' | 'end' | 'at'> | null = null;
  for (const e of tl.events) {
    const ev = e.event;
    pending ??= { start: e.start, changes: [], tests: [], posts: 0, events: [] };
    if (ev.kind !== 'turn') pending.events.push(ev);
    if (ev.kind === 'change') pending.changes.push(ev.change);
    else if (ev.kind === 'test') pending.tests.push(ev.test);
    else if (ev.kind === 'radio' && ev.message.from !== 'race_control') pending.posts += 1;
    else if (ev.kind === 'turn') {
      out.push({
        round: ev.turn.round,
        seat: ev.turn.seat,
        how: ev.turn.how,
        end: e.start + e.dur,
        at: Math.max(0, e.start - 0.001),
        ...pending,
      });
      pending = null;
    }
  }
  return out;
}
