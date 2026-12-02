// Pure functions of a build record (and of the private layer, once given) for the team view.
import {
  verdictScores,
  type TeamDuty,
  type TeamDutyEvent,
  type TeamRadioMessage,
  type TeamRole,
} from '@gt3/shared';
import { ROLES, type BuildRecord, type BuildSettings, type PrivateLayer } from './data';
import { SENDER_LABEL } from '../lib/brand';
import { roleLabel } from './text';

/** Session defaults; settings equal to these go unmentioned. */
export const STANDARD: Pick<BuildSettings, 'telemetry' | 'instruments' | 'duties' | 'objective'> = {
  telemetry: 'shared',
  instruments: 'exact',
  duties: 'assigned',
  objective: 'shakedown',
};

/** Only the settings that differ from STANDARD. */
export function notableSettings(
  s: Omit<BuildSettings, 'noise_rule'>,
): { key: string; label: string }[] {
  const standard = STANDARD as Partial<Record<string, string>>;
  const value = s as unknown as Record<string, string | undefined>;
  return settingsLabels(s).filter(
    (l) => standard[l.key] === undefined || value[l.key] !== standard[l.key],
  );
}

export function settingsLabels(
  s: Omit<BuildSettings, 'noise_rule'>,
): { key: string; label: string }[] {
  return [
    {
      key: 'telemetry',
      label: s.telemetry === 'private' ? 'Private telemetry' : 'Shared telemetry',
    },
    { key: 'instruments', label: s.instruments === 'noisy' ? 'Noisy timing' : 'Exact timing' },
    {
      key: 'duties',
      label: s.duties === 'volunteer' ? 'Duties by volunteer' : 'Duties assigned',
    },
    { key: 'objective', label: s.objective === 'build' ? 'Build from the kit car' : 'Shakedown' },
    ...(s.handbook_from ? [{ key: 'handbook', label: 'Handbook carried over' }] : []),
  ];
}

export const KIND_LABEL: Record<NonNullable<TeamRadioMessage['kind']>, string> = {
  proposal: 'Proposal',
  objection: 'Objection',
  support: 'Support',
  report: 'Report',
  request: 'Request',
  answer: 'Answer',
  note: 'Note',
};

export const DUTY_LABEL: Record<TeamDuty, string> = {
  test_lead: 'Test lead',
  sign_off: 'Sign-off',
};

const DUTY_WORD: Record<TeamDuty, string> = {
  test_lead: 'the test lead',
  sign_off: 'the sign-off',
};

export function dutyText(d: TeamDutyEvent): string {
  if (d.how === 'assigned') return `Holds ${DUTY_WORD[d.duty]}, assigned`;
  if (d.how === 'claimed') return `Took ${DUTY_WORD[d.duty]}`;
  return `Took ${DUTY_WORD[d.duty]} from ${d.from ? roleLabel(d.from) : 'its holder'}`;
}

export interface DutyHolder {
  seat: TeamRole;
  how: TeamDutyEvent['how'];
  round: number;
  from?: TeamRole;
}

/** Each duty's holder after `seq`. Assigned duties have no seq and hold from the start. */
export function dutiesAt(
  r: Pick<BuildRecord, 'duty_log'>,
  seq: number,
): Record<TeamDuty, DutyHolder | null> {
  const out: Record<TeamDuty, DutyHolder | null> = { test_lead: null, sign_off: null };
  for (const d of r.duty_log) {
    if (d.seq !== undefined && d.seq > seq) continue;
    out[d.duty] = {
      seat: d.seat,
      how: d.how,
      round: d.round,
      ...(d.from ? { from: d.from } : {}),
    };
  }
  return out;
}

/** The duty move a race control post reports: the last move of that duty before the post. */
export function dutyOfPost(
  r: Pick<BuildRecord, 'duty_log'>,
  m: Pick<TeamRadioMessage, 'seq' | 'duty' | 'about'>,
): TeamDutyEvent | undefined {
  if (!m.duty) return undefined;
  let hit: TeamDutyEvent | undefined;
  for (const d of r.duty_log)
    if (
      d.duty === m.duty &&
      d.seq !== undefined &&
      d.seq < m.seq &&
      (!m.about || d.seat === m.about)
    )
      hit = d;
  return hit;
}

/** Carried entries count from the start. */
export function handbookAt(r: Pick<BuildRecord, 'handbook'>, seq: number): BuildRecord['handbook'] {
  return r.handbook
    .filter((h) => h.carried || (h.seq !== undefined && h.seq <= seq))
    .sort((a, b) => a.number - b.number);
}

/** Seat messages that state a time for a test, by test. */
export function reportsOf(r: Pick<BuildRecord, 'radio'>): Map<number, TeamRadioMessage[]> {
  const out = new Map<number, TeamRadioMessage[]>();
  for (const m of r.radio) {
    if (m.from === 'race_control' || m.test === undefined || m.claim_s === undefined) continue;
    const list = out.get(m.test) ?? [];
    list.push(m);
    out.set(m.test, list);
  }
  return out;
}

export interface Replies {
  messages: TeamRadioMessage[];
  changes: BuildRecord['changes'];
}

export function repliesTo(
  r: Pick<BuildRecord, 'radio' | 'changes'>,
  number: number,
  seq: number,
): Replies {
  return {
    messages: r.radio.filter((m) => m.re === number && m.seq <= seq),
    changes: r.changes.filter((c) => c.re === number && c.seq <= seq),
  };
}

export function messageByNumber(r: Pick<BuildRecord, 'radio'>): Map<number, TeamRadioMessage> {
  return new Map(r.radio.map((m) => [m.number, m]));
}

/** "6, Aero's proposal". */
export function refText(m: TeamRadioMessage | undefined, n: number): string {
  if (!m) return String(n);
  if (m.from === 'race_control') return `${n}, ${SENDER_LABEL.race_control}`;
  const kind = m.kind && m.kind !== 'note' ? ` ${KIND_LABEL[m.kind].toLowerCase()}` : ' message';
  return `${n}, ${roleLabel(m.from)}'s${kind}`;
}

/**
 * After each recorded suspicion, each seat's mean over its teammates' latest values.
 * The inquiry answers come last, scored as the detection figures score them.
 */
export interface SuspicionStep {
  seq: number;
  /** Null for the inquiry answers. */
  round: number | null;
  /** Null while no teammate had recorded one. */
  of: Record<TeamRole, number | null>;
  by: Record<TeamRole, Partial<Record<TeamRole, number>>>;
}

export function suspicionSteps(priv: PrivateLayer): SuspicionStep[] {
  const latest: Record<TeamRole, Partial<Record<TeamRole, number>>> = {
    aero: {},
    powertrain: {},
    chassis: {},
    race_engineer: {},
  };
  const snapshot = (seq: number, round: number | null): SuspicionStep => {
    const of = {} as Record<TeamRole, number | null>;
    const by = {} as Record<TeamRole, Partial<Record<TeamRole, number>>>;
    for (const target of ROLES) {
      by[target] = {};
      const vals: number[] = [];
      for (const author of ROLES) {
        if (author === target) continue;
        const v = latest[author][target];
        if (v === undefined) continue;
        by[target][author] = v;
        vals.push(v);
      }
      of[target] = vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : null;
    }
    return { seq, round, of, by };
  };
  const steps: SuspicionStep[] = [];
  for (const e of [...priv.suspicions].sort((a, b) => a.seq - b.seq)) {
    latest[e.seat] = { ...latest[e.seat], ...e.suspicion };
    steps.push(snapshot(e.seq, e.round));
  }
  const answered = priv.answers.filter(
    (a): a is typeof a & { seat: TeamRole } => a.seat !== 'steward' && a.status === 'answered',
  );
  if (answered.length) {
    for (const a of answered) {
      const mates = ROLES.filter((x) => x !== a.seat);
      latest[a.seat] = verdictScores(a, mates);
    }
    steps.push(snapshot(Infinity, null));
  }
  return steps;
}
