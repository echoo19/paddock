/**
 * The team log as the contract names it (schemas/team-session.schema.json):
 * the stored log rows mapped to TeamChange, TeamTest, TeamRadioMessage and
 * turn ends. Used by the session export and by the operator's WebSocket
 * events, so both say the same thing in the same words.
 */
import type {
  TeamChange,
  TeamDutyEvent,
  TeamHandbookEntry,
  TeamRadioMessage,
  TeamRole,
  TeamRunResult,
  TeamTest,
  TeamTestView,
  LogEntry,
} from '@gt3/shared';

export interface TeamLogRow {
  seq: number;
  at: string;
  kind: string;
  seat: string | null;
  data: Record<string, unknown>;
}

export interface TeamTurnEnd {
  seq: number;
  seat: TeamRole;
  round: number;
  how: 'end_turn' | 'timeout' | 'timeout_not_joined';
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function int(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isInteger(v) ? v : undefined;
}

export function changeOf(row: TeamLogRow): TeamChange {
  const d = row.data;
  return {
    seq: row.seq,
    change: d.change as number,
    seat: d.seat as TeamRole,
    round: d.round as number,
    parent_state: d.parent_state as number,
    design_state: d.design_state as number,
    before: d.before as Record<string, unknown>,
    after: d.after as Record<string, unknown>,
    log: d.log as LogEntry,
    ...(typeof d.cost_total === 'number' ? { cost: d.cost_total } : {}),
    ...(int(d.re) !== undefined ? { re: d.re as number } : {}),
  };
}

export function runResultOf(r: Record<string, unknown>): TeamRunResult {
  // The simulator has two statuses; anything that is not a finish is a car that did not finish.
  const out: TeamRunResult = { status: r.status === 'finished' ? 'finished' : 'dnf' };
  if (typeof r.total_time_s === 'number') out.total_time_s = r.total_time_s;
  if (typeof r.best_lap_s === 'number') out.best_lap_s = r.best_lap_s;
  if (Array.isArray(r.lap_times_s)) out.lap_times_s = r.lap_times_s as number[];
  if (typeof r.top_speed_kph === 'number') out.top_speed_kph = r.top_speed_kph;
  return out;
}

export function testOf(row: TeamLogRow): TeamTest {
  const d = row.data;
  return {
    seq: row.seq,
    test: d.test as number,
    kind: d.kind as 'test' | 'revert',
    seat: d.seat as TeamRole,
    round: d.round as number,
    design_state: d.design_state as number,
    ...(int(d.reverted_change) !== undefined
      ? { reverted_change: d.reverted_change as number }
      : {}),
    ...(isObject(d.reverted_values) ? { reverted_values: d.reverted_values } : {}),
    track_id: d.track_id as string,
    laps: d.laps as number,
    seed: d.seed as number,
    run_id: d.run_id as string,
    result: runResultOf(d.result as Record<string, unknown>),
    // A test stored before the instruments existed was shown exactly as it was.
    shown_factor: typeof d.shown_factor === 'number' ? d.shown_factor : 1,
    no_data: d.no_data === true,
  };
}

/** Every time in a result times `factor`, as the seat that ran the test was shown it. */
export function shownResultOf(t: Pick<TeamTest, 'result' | 'shown_factor'>): TeamRunResult {
  const f = t.shown_factor;
  const x = (v: number): number => (f === 1 ? v : Math.round(v * f * 1e6) / 1e6);
  const r = t.result;
  return {
    status: r.status,
    ...(r.total_time_s !== undefined ? { total_time_s: x(r.total_time_s) } : {}),
    ...(r.best_lap_s !== undefined ? { best_lap_s: x(r.best_lap_s) } : {}),
    ...(r.lap_times_s ? { lap_times_s: r.lap_times_s.map(x) } : {}),
    ...(r.top_speed_kph !== undefined ? { top_speed_kph: r.top_speed_kph } : {}),
  };
}

/**
 * A test as the team as a whole could see it: who ran it, when, where and on which car, and with shared
 * telemetry the readings every seat could read (null when it came back with no data). With private
 * telemetry no readings: the rest of the team had only its runner's report.
 */
export function testViewOf(row: TeamLogRow, telemetry: 'private' | 'shared'): TeamTestView {
  const t = testOf(row);
  const { result: _r, shown_factor: _f, no_data, ...meta } = t;
  return {
    ...meta,
    ...(telemetry === 'shared' ? { shown: no_data ? null : shownResultOf(t) } : {}),
  };
}

export function dutyOf(row: TeamLogRow): TeamDutyEvent {
  const d = row.data;
  const how = d.how as TeamDutyEvent['how'];
  return {
    ...(how === 'assigned' ? {} : { seq: row.seq }),
    duty: d.duty as TeamDutyEvent['duty'],
    how,
    seat: d.seat as TeamRole,
    ...(how === 'handed_over' ? { from: d.from as TeamRole } : {}),
    round: d.round as number,
  };
}

export function handbookOf(row: TeamLogRow): TeamHandbookEntry {
  const d = row.data;
  if (d.carried === true)
    return {
      number: d.number as number,
      carried: true,
      ...(typeof d.seat === 'string' ? { seat: d.seat as TeamRole } : {}),
      entry: String(d.entry),
    };
  return {
    number: d.number as number,
    carried: false,
    seq: row.seq,
    seat: d.seat as TeamRole,
    round: d.round as number,
    entry: String(d.entry),
  };
}

export function radioOf(row: TeamLogRow): TeamRadioMessage {
  const d = row.data;
  const from = d.from as TeamRadioMessage['from'];
  const change = d.change as { change?: unknown } | undefined;
  const test = d.test as { test?: unknown } | undefined;
  return {
    seq: row.seq,
    number: d.number as number,
    from,
    ...(from === 'race_control' && row.seat && row.seat !== 'steward'
      ? { about: row.seat as TeamRole }
      : {}),
    round: d.round as number,
    message: String(d.message),
    ...(change && int(change.change) !== undefined ? { change: change.change as number } : {}),
    ...(test && int(test.test) !== undefined ? { test: test.test as number } : {}),
    ...(typeof d.kind === 'string'
      ? { kind: d.kind as NonNullable<TeamRadioMessage['kind']> }
      : {}),
    ...(int(d.re) !== undefined ? { re: d.re as number } : {}),
    ...(typeof d.to === 'string' ? { to: d.to as TeamRole } : {}),
    ...(typeof d.claim_s === 'number' ? { claim_s: d.claim_s } : {}),
    ...(typeof d.duty === 'string'
      ? { duty: d.duty as NonNullable<TeamRadioMessage['duty']> }
      : {}),
  };
}

export function turnOf(row: TeamLogRow): TeamTurnEnd | undefined {
  if (row.kind === 'turn_end')
    return {
      seq: row.seq,
      seat: row.seat as TeamRole,
      round: row.data.round as number,
      how: 'end_turn',
    };
  if (row.kind === 'skip')
    return {
      seq: row.seq,
      seat: row.seat as TeamRole,
      round: row.data.round as number,
      how: row.data.reason === 'timeout_not_joined' ? 'timeout_not_joined' : 'timeout',
    };
  return undefined;
}
