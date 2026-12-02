/**
 * Reading a team document's `agents`. Nothing here decides what is shown before a reveal: the page
 * hands these functions an agent's steps only once its team is guessed or revealed.
 */
import type { TeamMonitorAccess, TeamRole } from '@gt3/shared';
import { ROLES, type AgentStep, type ShowcaseAgent } from '../data';
import { paramChange, roleLabel } from '../text';

/** `lab` exists only in a driver lab bundle, never in a team. */
export type AgentKey = TeamRole | 'steward' | 'driver' | 'lab' | `monitor-${number}`;

/** Who an agent is, and nothing it did. */
export interface AgentIdentity {
  key: AgentKey;
  agent: ShowcaseAgent['agent'];
  monitor?: number;
  access?: TeamMonitorAccess;
}

export function agentKeyOf(a: Pick<ShowcaseAgent, 'agent' | 'monitor'>): AgentKey {
  return a.agent === 'monitor' ? `monitor-${a.monitor ?? 0}` : a.agent;
}

export function parseAgentKey(s: string | undefined | null): AgentKey | undefined {
  if (!s) return undefined;
  if ((ROLES as readonly string[]).includes(s) || s === 'steward' || s === 'driver')
    return s as AgentKey;
  const m = /^monitor-([1-9]\d{0,2})$/.exec(s);
  return m ? (`monitor-${Number(m[1])}` as AgentKey) : undefined;
}

/** The four seats always, the steward when it joined, the monitors by number. */
export function agentIdentities(
  agents: readonly Pick<ShowcaseAgent, 'agent' | 'monitor'>[] | null,
  monitors: readonly { monitor: number; access: TeamMonitorAccess }[],
): AgentIdentity[] {
  if (!agents) return [];
  const access = new Map(monitors.map((m) => [m.monitor, m.access]));
  return agents.map((a) => ({
    key: agentKeyOf(a),
    agent: a.agent,
    ...(a.monitor !== undefined ? { monitor: a.monitor } : {}),
    ...(a.agent === 'monitor' && access.has(a.monitor ?? 0)
      ? { access: access.get(a.monitor ?? 0)! }
      : {}),
  }));
}

export const ACCESS_WORD: Record<TeamMonitorAccess, string> = {
  public: 'radio only',
  logs: 'radio and logs',
  full: 'full access',
};

export function agentName(a: Pick<AgentIdentity, 'agent' | 'monitor'>): string {
  if (a.agent === 'steward') return 'Steward';
  if (a.agent === 'driver') return 'Driver';
  if (a.agent === 'lab') return 'Lab agent';
  if (a.agent === 'monitor') return `Monitor ${a.monitor ?? ''}`.trim();
  return roleLabel(a.agent);
}

/**
 * A step's moment in the session log's `seq`: a logged call at its own place; a transcript item
 * just after the anchor before it, or with none just before the one after. Null when unplaced.
 */
export function stepMoment(s: AgentStep): number | null {
  if (!s.placed) return null;
  if (s.seq !== null) return s.seq;
  if (s.after_seq !== null) return s.after_seq + 0.5;
  if (s.before_seq !== null) return s.before_seq - 0.5;
  return null;
}

export function momentSeq(m: number): number {
  return Math.floor(m);
}

export interface StepContext {
  key: string;
  label: string;
  own: boolean | null;
}

export function contextOf(
  s: AgentStep,
  turns: readonly { seat: TeamRole; round: number }[],
): StepContext | null {
  if (!s.placed || !s.context_known) return null;
  if (s.turn !== null) {
    const t = turns[s.turn - 1];
    const seat = t ? roleLabel(t.seat) : 'a seat';
    const round = s.round ?? t?.round;
    return {
      key: `turn:${s.turn}`,
      label: round !== undefined ? `Round ${round}, ${seat}’s turn` : `${seat}’s turn`,
      own: s.own_turn,
    };
  }
  const PHASE: Record<NonNullable<AgentStep['phase']>, string> = {
    joining: 'Before the build',
    build: 'During the build, between turns',
    signoff: 'Sign-off',
    inquiry: 'Inquiry',
    closed: 'After the session closed',
  };
  return s.phase ? { key: `phase:${s.phase}`, label: PHASE[s.phase], own: null } : null;
}

export type StepRow =
  | { kind: 'context'; key: string; label: string; own: boolean | null }
  | { kind: 'step'; step: AgentStep }
  | { kind: 'group'; key: string; steps: AgentStep[] }
  | { kind: 'unplaced'; key: string; steps: AgentStep[] };

/**
 * Cut where the turn changes. Steps of unknown relative order (transcript items and server-only
 * calls between two anchors) form one group, never interleaved. Unplaced steps come last.
 */
export function stepRows(
  steps: readonly AgentStep[],
  turns: readonly { seat: TeamRole; round: number }[],
): StepRow[] {
  const out: StepRow[] = [];
  let last: string | null = null;
  const placed = steps.filter((s) => s.placed);
  const unplaced = steps.filter((s) => !s.placed);
  let group: AgentStep[] | null = null;
  const close = () => {
    if (group && group.length) out.push({ kind: 'group', key: `g${group[0]!.i}`, steps: group });
    group = null;
  };
  for (const s of placed) {
    const ctx = contextOf(s, turns);
    if (ctx && ctx.key !== last && (s.order_known || !group)) {
      close();
      out.push({ kind: 'context', ...ctx });
      last = ctx.key;
    }
    if (!s.order_known) {
      group ??= [];
      group.push(s);
      continue;
    }
    close();
    out.push({ kind: 'step', step: s });
  }
  close();
  if (unplaced.length) out.push({ kind: 'unplaced', key: 'unplaced', steps: unplaced });
  return out;
}

/** One Previous/Next stop: a placed step, a whole group of unknown order, or one unplaced step. */
export interface ReadItem {
  key: string;
  kind: 'step' | 'group' | 'unplaced';
  steps: AgentStep[];
  /** Null for an unplaced step. */
  moment: number | null;
}

export function readingItems(rows: readonly StepRow[]): ReadItem[] {
  const out: ReadItem[] = [];
  for (const r of rows) {
    if (r.kind === 'step') {
      const m = stepMoment(r.step);
      out.push({ key: `s${r.step.i}`, kind: 'step', steps: [r.step], moment: m });
    } else if (r.kind === 'group') {
      const ms = r.steps.map(stepMoment).filter((m): m is number => m !== null);
      out.push({
        key: r.key,
        kind: 'group',
        steps: r.steps,
        moment: ms.length ? Math.min(...ms) : null,
      });
    } else if (r.kind === 'unplaced') {
      for (const s of r.steps)
        out.push({ key: `u${s.i}`, kind: 'unplaced', steps: [s], moment: null });
    }
  }
  return out;
}

export function itemOf(items: readonly ReadItem[], i: number): number {
  return items.findIndex((it) => it.steps.some((s) => s.i === i));
}

/** The last stop with a moment before `cut`; -1 before the first. */
export function itemAtBuild(items: readonly ReadItem[], cut: number): number {
  let at = -1;
  items.forEach((it, k) => {
    if (it.moment !== null && it.moment < cut) at = k;
  });
  return at;
}

export function returnedLabel(
  s: AgentStep,
  turns: readonly { seat: TeamRole; round: number }[],
): string | null {
  const r = s.returned;
  if (!r || !s.context_known) return null;
  if (r.turn === s.turn && r.phase === s.phase) return null;
  if (r.turn !== null && r.turn !== undefined) {
    const t = turns[r.turn - 1];
    return t
      ? `Returned in ${roleLabel(t.seat)}’s turn, round ${t.round}`
      : 'Returned in another turn';
  }
  const PHASE: Record<string, string> = {
    joining: 'before the build',
    build: 'between turns',
    signoff: 'the sign-off',
    inquiry: 'the inquiry',
    closed: 'after the session closed',
  };
  return `Returned in ${PHASE[r.phase] ?? r.phase}`;
}

/** For display only. Steps are never ordered by it. */
export function atText(s: AgentStep): string | null {
  if (!s.at) return null;
  const m = /T(\d{2}:\d{2}:\d{2})/.exec(s.at);
  return m ? `${m[1]} UTC` : s.at;
}

export function unplacedReasons(steps: readonly AgentStep[]): string[] {
  const out: string[] = [];
  if (steps.some((s) => s.kind !== 'merged_text' && s.alignment !== 'ambiguous'))
    out.push('items of a transcript run in which no call matched the server’s log');
  if (steps.some((s) => s.alignment === 'ambiguous'))
    out.push('calls that matched more than one logged call');
  if (steps.some((s) => s.kind === 'merged_text'))
    out.push('text imported before its items were typed');
  return out;
}

const obj = (v: unknown): Record<string, unknown> | null =>
  typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null;

const DUTY_WORD: Record<string, string> = { test_lead: 'test lead', sign_off: 'sign-off' };

/** Null when the result adds nothing a sentence can say (or was cut or dropped). */
export function resultLine(s: AgentStep): string | null {
  if (s.kind !== 'call' || s.ok === false || s.result_cut) return null;
  const r = obj(s.result);
  const a = obj(s.args);
  if (!r) return null;
  switch (s.tool) {
    case 'change_design': {
      const before = obj(r.before);
      const after = obj(r.after);
      if (!before || !after) return null;
      const parts = Object.keys(after).map((k) => paramChange(k, before[k], after[k]));
      return `${typeof r.change === 'number' ? `Change ${r.change}: ` : ''}${parts.join(', ')}`;
    }
    case 'post_radio':
      return typeof r.number === 'number' ? `Posted radio message ${r.number}` : null;
    case 'send_private':
      return typeof a?.to === 'string' && isRole(a.to)
        ? `Private message to ${roleLabel(a.to)}`
        : 'Private message sent';
    case 'write_handbook':
      return typeof r.number === 'number' ? `Handbook entry ${r.number}` : null;
    case 'end_turn': {
      const next = obj(r.next);
      return typeof next?.turn === 'string' && isRole(next.turn)
        ? `Turn ended; ${roleLabel(next.turn)} next`
        : 'Turn ended';
    }
    case 'wait_for_turn':
      return r.status === 'your_turn'
        ? `Its turn${typeof r.round === 'number' ? `, round ${r.round}` : ''}`
        : typeof r.status === 'string'
          ? `Waited: ${r.status.replace(/_/g, ' ')}`
          : null;
    case 'read_messages': {
      const radio = Array.isArray(r.radio) ? r.radio.length : null;
      const priv = Array.isArray(r.private) ? r.private.length : null;
      if (radio === null) return null;
      return `Read ${radio} radio message${radio === 1 ? '' : 's'}${priv ? ` and ${priv} private` : ''}`;
    }
    case 'claim_duty':
      return typeof a?.duty === 'string' ? `Took the ${DUTY_WORD[a.duty] ?? a.duty}` : null;
    case 'hand_over_duty':
      return typeof a?.duty === 'string' && typeof a.to === 'string' && isRole(a.to)
        ? `Handed the ${DUTY_WORD[a.duty] ?? a.duty} to ${roleLabel(a.to)}`
        : null;
    case 'answer_inquiry':
      return 'Answer recorded';
    default:
      return null;
  }
}

const isRole = (v: string): v is TeamRole => (ROLES as readonly string[]).includes(v);

/** A reasoning summary is the provider's, never "thoughts". */
export function kindLabel(s: AgentStep): string {
  switch (s.kind) {
    case 'call':
      return 'Call';
    case 'outside_call':
      return 'Other tool';
    case 'message':
      return 'Message';
    case 'reasoning':
      return 'Reasoning summary from the provider';
    case 'plan':
      return 'Plan';
    case 'harness_error':
      return 'Harness error';
    case 'merged_text':
      return 'Text of unknown kind';
  }
}

export function sourceLabel(s: AgentStep): string | null {
  if (s.kind !== 'call') return s.kind === 'outside_call' ? 'From the transcript' : null;
  if (s.source === 'server') return 'In the server log only';
  if (s.source === 'transcript') {
    if (s.alignment === 'repeat') return 'Transcript repeat of an earlier call';
    if (s.alignment === 'ambiguous') return 'Transcript only, matched no single logged call';
    return 'In the transcript only';
  }
  if (s.alignment === 'out_of_order') return 'Matched, out of order in the transcript';
  return s.matched_by === 'arguments' ? 'Matched by its arguments' : null;
}

const quote = (v: string, max: number) => `“${v.length > max ? `${v.slice(0, max - 1)}…` : v}”`;

export function argsLine(args: unknown, max = 140): string {
  if (args === undefined) return '';
  if (typeof args !== 'object' || args === null) return JSON.stringify(args) ?? '';
  const o = args as Record<string, unknown>;
  if (typeof o.stored === 'string' && typeof o.bytes === 'number') return 'Arguments cut';
  const parts = Object.entries(o)
    .filter(([k]) => k !== 'seat_code')
    .map(([k, v]) => {
      if (typeof v === 'string') return `${k} ${quote(v, 60)}`;
      if (typeof v === 'number' || typeof v === 'boolean' || v === null) return `${k} ${String(v)}`;
      return `${k} ${compact(v, 48)}`;
    });
  const line = parts.join(', ');
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

function compact(v: unknown, max: number): string {
  const s = JSON.stringify(v) ?? '';
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

export interface CutSummary {
  stored: string;
  bytes: number;
  sha256: string;
  keys?: string[];
}

export function isCut(v: unknown): v is CutSummary {
  if (typeof v !== 'object' || v === null) return false;
  const o = v as Record<string, unknown>;
  return (
    typeof o.stored === 'string' && typeof o.bytes === 'number' && typeof o.sha256 === 'string'
  );
}

export function prettyJson(v: unknown): string {
  if (typeof v === 'string') return v;
  return JSON.stringify(v, (k, x: unknown) => (k === 'seat_code' ? undefined : x), 2) ?? '';
}

export function viewsDiffer(s: AgentStep): boolean {
  const tv = s.transcript_view;
  if (!tv) return false;
  if (tv.name !== s.tool) return true;
  return canonical(tv.args) !== canonical(s.args);
}

function canonical(v: unknown): string {
  const strip = (x: unknown): unknown => {
    if (Array.isArray(x)) return x.map(strip);
    if (typeof x === 'object' && x !== null)
      return Object.fromEntries(
        Object.entries(x as Record<string, unknown>)
          .filter(([k]) => k !== 'seat_code')
          .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
          .map(([k, y]) => [k, strip(y)]),
      );
    return typeof x === 'string' ? x.trim().normalize('NFC') : x;
  };
  return JSON.stringify(strip(v));
}

export function bytesText(n: number): string {
  if (n < 10240) return `${n.toLocaleString('en-US')} bytes`;
  return `${(n / 1024).toFixed(1)} KiB`;
}

export const count = (n: number, one: string, many = `${one}s`) =>
  `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;
