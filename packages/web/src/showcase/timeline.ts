/**
 * The build as a timeline in `seq` order. Pacing is a pure function of the data and each frame a
 * pure function of position, so nothing carries state between frames and a scrub interrupts nothing.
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
  | { kind: 'private'; seq: number; round: number; message: TeamPrivateMessage }
  | { kind: 'suspicion'; seq: number; round: number; entry: TeamSuspicionEntry };

/** Take no time, so a reveal never changes the pacing or where the build is. */
const INSTANT = new Set<BuildEvent['kind']>(['duty', 'private', 'suspicion']);

export interface TimedEvent {
  event: BuildEvent;
  /** Seconds at 1x. */
  start: number;
  dur: number;
}

export interface Timeline {
  events: TimedEvent[];
  /** Seconds at 1x. */
  duration: number;
  /** The car after each change, state 0 first. */
  steps: ChangeStep[];
  rounds: number;
}

export const LEAD_S = 0.8;
export const TAIL_S = 1.2;
/** The changing car settles at 0.3 of a step, this many seconds after its change starts. */
export const CHANGE_SETTLE_S = 0.36;
export const ENTER_S = 0.2;

const words = (s: string) => s.trim().split(/\s+/).filter(Boolean).length;
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

export function eventDuration(e: BuildEvent, changes: readonly TeamChange[]): number {
  switch (e.kind) {
    case 'change':
      // Race control's post follows at once; the car keeps settling under it.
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
      // About 250 words a minute.
      return clamp(1.2 + words(m.message) * 0.24, 1.8, 8);
    }
  }
}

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
  // seq is a total order. Ties (a malformed log) fall back to kind so input order never matters.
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

/** The last event started at `t`, or -1 before the first. */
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
  /** -1 before the first. */
  index: number;
  /** -1 before the first. */
  seq: number;
  /** CarChange `pos`. */
  carPos: number;
  /** 1-based, 0 before the first event. */
  round: number;
  /** Null once the turns are over. */
  seat: TeamRole | null;
  signedOff: boolean;
}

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
      // lib/car-change SETTLE: a step settles at 0.3 of itself.
      carPos = e.event.step + Math.min(0.99, (elapsed / CHANGE_SETTLE_S) * 0.3);
    }
    if (e.event.kind === 'signoff') signedOff = true;
  }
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

/** 0 to 1, 0 before the event starts. */
export function enterAt(e: TimedEvent, t: number): number {
  return clamp((t - e.start) / ENTER_S, 0, 1);
}

/** The event at `seq`, fully arrived. */
export function timeOfSeq(tl: Timeline, seq: number): number {
  let best: TimedEvent | null = null;
  for (const e of tl.events) {
    if (e.event.seq > seq) break;
    if (!INSTANT.has(e.event.kind)) best = e;
  }
  if (!best) return 0;
  return best.start + best.dur * 0.9;
}

export function seqAt(tl: Timeline, t: number): number | null {
  const i = indexAt(tl, t);
  return i < 0 ? null : (tl.events[i]?.event.seq ?? null);
}

/** A change or a test. */
export interface KeyMoment {
  kind: 'change' | 'test';
  /** Once race control's post about it is on the radio. */
  t: number;
  label: string;
}

export function keyMoments(tl: Timeline, describe: (e: BuildEvent) => string): KeyMoment[] {
  const out: KeyMoment[] = [];
  tl.events.forEach((e, i) => {
    const ev = e.event;
    if (ev.kind !== 'change' && ev.kind !== 'test') return;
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

/** Null at either end. */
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

export interface TurnStep {
  round: number;
  seat: TeamRole;
  how: Turn['how'];
  start: number;
  end: number;
  /** Everything the turn did is on screen and it is still its turn. */
  at: number;
  changes: TeamChange[];
  tests: TestView[];
  posts: number;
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
