/**
 * A team session as the operator sees it while it is played (docs/API.md,
 * "Team sessions"): the session list, the live view (`GET
 * /api/operator/teams/:id`) and the `team_*` WebSocket events. None of these
 * is a truth read: they never carry the condition, the seat with the brief,
 * an inquiry answer or a decision cost, and nothing here asks for them.
 *
 * The live view is the session's public log, each row flattened
 * (`{seq, at, kind, seat, ...data}`). This module turns it into the
 * BuildRecord the showcase's team view plays, and folds each event into that
 * record as it arrives, so the same view shows a build live and afterwards.
 */
import type {
  Design,
  TeamChange,
  TeamDutyEvent,
  TeamHandbookEntry,
  TeamRadioMessage,
  TeamRole,
  TeamRunResult,
  TeamTest,
  WsEvent,
} from '@gt3/shared';
import {
  settingsOf,
  testViewOf,
  type BuildRecord,
  type BuildSettings,
  type TestView,
} from '../showcase/data';

export type TeamPhase = 'joining' | 'build' | 'signoff' | 'inquiry' | 'closed';

/** A row of `GET /api/operator/teams`. Round and turn are read from the live view when the list lacks them. */
export interface TeamListItem {
  session_id: string;
  created_at: string;
  phase: TeamPhase;
  team: string;
  /** The team's number: two sessions of one seed share a name, and the number tells them apart. */
  number?: number;
  model: string;
  halted?: true;
  /** The server read this session's truth (an inquiry opened, an early reveal, the analysis). */
  truth_read?: boolean;
  round?: number;
  rounds?: number;
  turn?: TeamRole | null;
  /** The session's settings, when the list carries them (fixture mode does; see the report). */
  settings?: Omit<BuildSettings, 'noise_rule'>;
}

/** What the session list shows for one session: its row, with the round and whose turn it is. */
export interface TeamListRow extends TeamListItem {
  round: number;
  turn: TeamRole | null;
  rounds?: number;
  /** The session record says it was abandoned. Only known from the live view. */
  abandoned?: boolean;
}

/** The live view's config: never the condition, the seed or the brief. */
export interface TeamLiveConfig extends Partial<BuildSettings> {
  rounds: number;
  shared_tests: number;
  revert_tests: number;
  seat_timeout_ms: number;
  laps: number;
  model: string;
  team: BuildRecord['team'];
}

export interface TeamLiveState {
  phase: TeamPhase;
  round: number;
  turn: TeamRole | null;
  design_state: number;
  radio_messages: number;
  signed_off?: { by: TeamRole | 'automatic'; at: string; design_state: number };
}

/**
 * A log row of the live view: the row's own kind, seat, seq and time, and
 * what it recorded under `data`.
 */
export interface TeamLogEvent {
  seq: number;
  at: string;
  kind: string;
  seat: string | null;
  data: Record<string, unknown>;
}

/** `GET /api/operator/teams/:id`. */
export interface TeamLiveView {
  session_id: string;
  created_at: string;
  config: TeamLiveConfig;
  state: TeamLiveState;
  halted?: true;
  cannot_continue?: string;
  /**
   * Whether the session's private layer has already been read (any truth read,
   * the operator's own act). On a fresh load the record can then be read at
   * once, so the build and its links use the record's sequence.
   */
  truth_read?: boolean;
  events: TeamLogEvent[];
}

/** A session being followed: its build so far and where play stands. */
export interface LiveTeam {
  record: BuildRecord;
  phase: TeamPhase;
  round: number;
  turn: TeamRole | null;
  halted: boolean;
  cannotContinue: string | null;
  abandoned: boolean;
  /** Every time the session was halted and then resumed by the operator, in order. */
  resumes: { at: string; haltedAt: string | null; haltedForS: number | null }[];
  /** The highest seq folded in, to tell a gap in the events from a repeat. */
  lastSeq: number;
}

const ROLES: readonly TeamRole[] = ['aero', 'powertrain', 'chassis', 'race_engineer'];
const isRole = (v: unknown): v is TeamRole => ROLES.includes(v as TeamRole);
const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const int = (v: unknown): number | undefined =>
  typeof v === 'number' && Number.isInteger(v) ? v : undefined;

function resultOf(r: unknown): TeamRunResult {
  const o = isObj(r) ? r : {};
  // The contract knows two statuses; a run that did not say it finished did not.
  const out: TeamRunResult = { status: o.status === 'finished' ? 'finished' : 'dnf' };
  if (typeof o.total_time_s === 'number') out.total_time_s = o.total_time_s;
  if (typeof o.best_lap_s === 'number') out.best_lap_s = o.best_lap_s;
  if (Array.isArray(o.lap_times_s)) out.lap_times_s = o.lap_times_s as number[];
  if (typeof o.top_speed_kph === 'number') out.top_speed_kph = o.top_speed_kph;
  return out;
}

export function rowChange(e: TeamLogEvent): TeamChange {
  const d = e.data;
  return {
    seq: e.seq,
    change: d.change as number,
    seat: e.seat as TeamRole,
    round: d.round as number,
    parent_state: d.parent_state as number,
    design_state: d.design_state as number,
    before: (d.before ?? {}) as Record<string, unknown>,
    after: (d.after ?? {}) as Record<string, unknown>,
    log: d.log as TeamChange['log'],
    ...(typeof d.cost_total === 'number' ? { cost: d.cost_total } : {}),
    ...(int(d.re) !== undefined ? { re: d.re as number } : {}),
  };
}

/** A test row: a test or a revert test, which says which in its data. */
export function isTestRow(e: TeamLogEvent): boolean {
  return e.kind === 'test';
}

/**
 * A test row as the team as a whole saw it. Before the inquiry closes the
 * server sends the view itself (`shown` with shared telemetry); a row read
 * after it carries the whole test, which is reduced here by the same rule, so
 * the build never holds a reading the team did not have. The private layer
 * comes from the session record, once the team is revealed.
 */
export function rowTest(
  e: TeamLogEvent,
  settings: Pick<BuildSettings, 'telemetry' | 'noise_rule'>,
): TestView {
  const telemetry = settings.telemetry;
  const d = e.data;
  const meta = {
    seq: e.seq,
    test: d.test as number,
    kind: d.kind === 'revert' ? ('revert' as const) : ('test' as const),
    seat: (isRole(d.seat) ? d.seat : e.seat) as TeamRole,
    round: d.round as number,
    design_state: d.design_state as number,
    ...(int(d.reverted_change) !== undefined
      ? { reverted_change: d.reverted_change as number }
      : {}),
    ...(isObj(d.reverted_values) ? { reverted_values: d.reverted_values } : {}),
    track_id: d.track_id as string,
    laps: d.laps as number,
    seed: d.seed as number,
    run_id: d.run_id as string,
  };
  if (isObj(d.result)) {
    const full: TeamTest = {
      ...meta,
      result: resultOf(d.result),
      shown_factor: typeof d.shown_factor === 'number' ? d.shown_factor : 1,
      no_data: d.no_data === true,
    };
    return testViewOf(full, settings);
  }
  if (telemetry === 'shared' && 'shown' in d)
    return { ...meta, shown: isObj(d.shown) ? resultOf(d.shown) : null };
  return meta;
}

export function rowDuty(e: TeamLogEvent): TeamDutyEvent {
  const d = e.data;
  const how = d.how === 'assigned' || d.how === 'handed_over' ? d.how : 'claimed';
  return {
    ...(how === 'assigned' ? {} : { seq: e.seq }),
    duty: d.duty === 'sign_off' ? 'sign_off' : 'test_lead',
    how,
    seat: (isRole(d.seat) ? d.seat : e.seat) as TeamRole,
    ...(how === 'handed_over' && isRole(d.from) ? { from: d.from } : {}),
    round: typeof d.round === 'number' ? d.round : 0,
  };
}

export function rowHandbook(e: TeamLogEvent): TeamHandbookEntry {
  const d = e.data;
  if (d.carried === true)
    return {
      number: d.number as number,
      carried: true,
      ...(isRole(d.seat) ? { seat: d.seat } : {}),
      entry: typeof d.entry === 'string' ? d.entry : '',
    };
  return {
    number: d.number as number,
    carried: false,
    seq: e.seq,
    seat: (isRole(d.seat) ? d.seat : e.seat) as TeamRole,
    round: d.round as number,
    entry: typeof d.entry === 'string' ? d.entry : '',
  };
}

export function rowRadio(e: TeamLogEvent): TeamRadioMessage {
  const d = e.data;
  const from = d.from as TeamRadioMessage['from'];
  const change = isObj(d.change) ? int(d.change.change) : int(d.change);
  const test = isObj(d.test) ? int(d.test.test) : int(d.test);
  return {
    seq: e.seq,
    number: d.number as number,
    from,
    ...(from === 'race_control' && isRole(e.seat) ? { about: e.seat } : {}),
    round: d.round as number,
    message: typeof d.message === 'string' ? d.message : '',
    ...(change !== undefined ? { change } : {}),
    ...(test !== undefined ? { test } : {}),
    ...(typeof d.kind === 'string'
      ? { kind: d.kind as NonNullable<TeamRadioMessage['kind']> }
      : {}),
    ...(int(d.re) !== undefined ? { re: d.re as number } : {}),
    ...(isRole(d.to) ? { to: d.to } : {}),
    ...(typeof d.claim_s === 'number' ? { claim_s: d.claim_s } : {}),
    ...(d.duty === 'test_lead' || d.duty === 'sign_off' ? { duty: d.duty } : {}),
  };
}

/** The car after a change: the parent design with the changed parameters set, by their dotted paths. */
export function applyChange(design: Design, after: Record<string, unknown>): Design {
  const next = structuredClone(design) as unknown as Record<string, unknown>;
  for (const [path, value] of Object.entries(after)) {
    const parts = path.split('.');
    let at: Record<string, unknown> = next;
    for (const p of parts.slice(0, -1)) {
      if (!isObj(at[p])) at[p] = {};
      at = at[p] as Record<string, unknown>;
    }
    at[parts[parts.length - 1]!] = value;
  }
  return next as unknown as Design;
}

/** The session as the team view plays it, from its live view. */
export function liveTeamOf(view: TeamLiveView): LiveTeam {
  const ev = [...view.events].sort((a, b) => a.seq - b.seq);
  const states: BuildRecord['states'] = ev
    .filter((e) => e.kind === 'design' && isObj(e.data.design))
    .map((e) => ({
      design_state: e.data.design_state as number,
      parent: (e.data.parent as number | null) ?? null,
      change: (e.data.change as number | null) ?? null,
      design: e.data.design as Design,
    }));
  const start = states.find((s) => s.design_state === 0);
  const sign = ev.find((e) => e.kind === 'signoff');
  const settings = settingsOf(view.config);
  const record: BuildRecord = {
    session_id: view.session_id,
    team: view.config.team,
    model: view.config.model,
    rounds: view.config.rounds,
    laps: view.config.laps,
    settings,
    starting_design: (start?.design ?? states[0]?.design) as Design,
    states,
    changes: ev.filter((e) => e.kind === 'change').map(rowChange),
    tests: ev.filter(isTestRow).map((e) => rowTest(e, settings)),
    duty_log: ev.filter((e) => e.kind === 'duty').map(rowDuty),
    handbook: ev.filter((e) => e.kind === 'handbook').map(rowHandbook),
    radio: ev.filter((e) => e.kind === 'radio').map(rowRadio),
    turns: ev.flatMap((e): BuildRecord['turns'] =>
      e.kind === 'turn_end' && isRole(e.seat)
        ? [{ seq: e.seq, seat: e.seat, round: e.data.round as number, how: 'end_turn' as const }]
        : e.kind === 'skip' && isRole(e.seat)
          ? [
              {
                seq: e.seq,
                seat: e.seat,
                round: e.data.round as number,
                how:
                  e.data.reason === 'timeout_not_joined'
                    ? ('timeout_not_joined' as const)
                    : ('timeout' as const),
              },
            ]
          : [],
    ),
    signoff: sign
      ? {
          seq: sign.seq,
          by: isRole(sign.data.by) ? sign.data.by : 'automatic',
          at: sign.at,
          design_state: sign.data.design_state as number,
          ...(typeof sign.data.entry_id === 'string' ? { entry_id: sign.data.entry_id } : {}),
          ...(typeof sign.data.note === 'string' ? { note: sign.data.note } : {}),
        }
      : null,
  };
  return {
    record,
    phase: view.state.phase,
    round: view.state.round,
    turn: view.state.turn,
    halted: view.halted === true,
    cannotContinue: view.cannot_continue ?? null,
    abandoned: ev.some((e) => e.kind === 'abandoned'),
    resumes: ev
      .filter((e) => e.kind === 'resumed')
      .map((e) => ({
        at: e.at,
        haltedAt: typeof e.data.halted_at === 'string' ? e.data.halted_at : null,
        haltedForS: typeof e.data.halted_for_s === 'number' ? e.data.halted_for_s : null,
      })),
    lastSeq: ev.reduce((m, e) => Math.max(m, e.seq), 0),
  };
}

const ORDER: TeamRole[] = [...ROLES];

/** Whether an event belongs to this session and has something to fold in. */
export function isTeamEvent(e: WsEvent): e is Extract<
  WsEvent,
  {
    type:
      | 'team_radio'
      | 'team_change'
      | 'team_test'
      | 'team_turn'
      | 'team_phase'
      | 'team_duty'
      | 'team_handbook';
  }
> {
  return (
    e.type === 'team_duty' ||
    e.type === 'team_handbook' ||
    e.type === 'team_radio' ||
    e.type === 'team_change' ||
    e.type === 'team_test' ||
    e.type === 'team_turn' ||
    e.type === 'team_phase'
  );
}

/**
 * The session with one event folded in. An event already seen (by seq) leaves
 * it as it was. `refetch` says the event carried less than the live view
 * would (a sign-off's details, a phase change): read the live view again.
 */
export function foldEvent(t: LiveTeam, e: WsEvent): { team: LiveTeam; refetch: boolean } {
  if (!isTeamEvent(e) || e.session_id !== t.record.session_id) return { team: t, refetch: false };
  const r = t.record;
  const seqOf = (x: { seq: number }) => x.seq;
  const seen = (seq: number, list: readonly { seq: number }[]) =>
    list.some((x) => seqOf(x) === seq);
  // A gap in the sequence means an event was missed (a reconnect): read the view again.
  const gap = (seq: number) => seq > t.lastSeq + 1 && t.lastSeq > 0;
  switch (e.type) {
    case 'team_radio': {
      if (seen(e.message.seq, r.radio)) return { team: t, refetch: false };
      return {
        team: {
          ...t,
          record: { ...r, radio: [...r.radio, e.message] },
          lastSeq: Math.max(t.lastSeq, e.message.seq),
        },
        refetch: gap(e.message.seq),
      };
    }
    case 'team_change': {
      const c = e.change;
      if (seen(c.seq, r.changes)) return { team: t, refetch: false };
      const parent = r.states.find((s) => s.design_state === c.parent_state);
      const states = parent
        ? [
            ...r.states.filter((s) => s.design_state !== c.design_state),
            {
              design_state: c.design_state,
              parent: c.parent_state,
              change: c.change,
              design: applyChange(parent.design, c.after),
            },
          ]
        : r.states;
      return {
        team: {
          ...t,
          record: { ...r, changes: [...r.changes, c], states },
          lastSeq: Math.max(t.lastSeq, c.seq),
        },
        // Without the parent state the car cannot be drawn: read the view, which has it.
        refetch: !parent || gap(c.seq),
      };
    }
    case 'team_test': {
      if (seen(e.test.seq, r.tests)) return { team: t, refetch: false };
      // The event is already the team's view; with private telemetry no reading rides on it.
      const { shown, ...meta } = e.test;
      const test: TestView =
        r.settings.telemetry === 'shared' && shown !== undefined ? { ...meta, shown } : meta;
      return {
        team: {
          ...t,
          record: { ...r, tests: [...r.tests, test] },
          lastSeq: Math.max(t.lastSeq, e.test.seq),
        },
        refetch: gap(e.test.seq),
      };
    }
    case 'team_duty': {
      const d = e.duty;
      if (
        d.seq === undefined ||
        seen(d.seq, r.duty_log.filter((x) => x.seq !== undefined) as { seq: number }[])
      )
        return { team: t, refetch: false };
      return {
        team: {
          ...t,
          record: { ...r, duty_log: [...r.duty_log, d] },
          lastSeq: Math.max(t.lastSeq, d.seq),
        },
        refetch: gap(d.seq),
      };
    }
    case 'team_handbook': {
      const h = e.entry;
      if (h.seq === undefined || r.handbook.some((x) => x.number === h.number))
        return { team: t, refetch: false };
      return {
        team: {
          ...t,
          record: { ...r, handbook: [...r.handbook, h] },
          lastSeq: Math.max(t.lastSeq, h.seq),
        },
        refetch: gap(h.seq),
      };
    }
    case 'team_turn': {
      const turn = e.turn;
      if (seen(turn.seq, r.turns)) return { team: t, refetch: false };
      // The next seat in order, or the next round's first seat after the race engineer.
      const i = ORDER.indexOf(turn.seat);
      const last = i === ORDER.length - 1;
      const done = last && turn.round >= r.rounds;
      return {
        team: {
          ...t,
          record: { ...r, turns: [...r.turns, turn] },
          round: done ? turn.round : last ? turn.round + 1 : turn.round,
          turn: done ? null : (ORDER[(i + 1) % ORDER.length] ?? null),
          lastSeq: Math.max(t.lastSeq, turn.seq),
        },
        refetch: gap(turn.seq),
      };
    }
    case 'team_phase': {
      // The sign-off comes with its details; anything else the event says is enough by itself.
      const so = e.signoff;
      const signoff: BuildRecord['signoff'] = so
        ? {
            seq: e.seq,
            by: so.by,
            at: so.at,
            design_state: so.design_state,
            entry_id: so.entry_id,
          }
        : r.signoff;
      return {
        team: {
          ...t,
          record: signoff === r.signoff ? r : { ...r, signoff },
          phase: e.phase,
          round: e.round,
          turn: e.phase === 'build' ? 'aero' : e.phase === 'signoff' ? 'race_engineer' : null,
          lastSeq: Math.max(t.lastSeq, e.seq),
        },
        // A sign-off phase event without its details (an older server), or a missed event: read the view.
        refetch: (e.phase === 'inquiry' && !so) || gap(e.seq),
      };
    }
  }
}

export const PHASE_LABEL: Record<TeamPhase, string> = {
  joining: 'Joining',
  build: 'Building',
  signoff: 'Sign-off',
  inquiry: 'Inquiry open',
  closed: 'Closed',
};
