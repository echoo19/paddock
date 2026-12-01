/**
 * The record of a team session as the contract names it
 * (schemas/team-session.schema.json), built from the stored session: its
 * config and log, the truth once it may be shown, the decision costs once
 * computed, and the audit. `GET /api/operator/teams/:id/export` and
 * `gt3 team export` return it; the report and the showcase read it.
 *
 * What it holds before the inquiry closes: everything the team could see,
 * plus the tool calls, but no inquiry answer (nor the arguments of an
 * answer_inquiry call), no truth and no outcome, unless the operator has
 * revealed the truth early.
 */
import {
  unsafeCharacter,
  type Design,
  type TeamAudit,
  type TeamCallContext,
  type TeamInquiryAnswer,
  type TeamMonitor,
  type TeamRole,
  type TeamSeat,
  type TeamReport,
  type TeamSession,
  type TeamSettings,
  type TeamSuspicion,
  type TeamTranscript,
  type TeamTranscriptItem,
} from '@gt3/shared';
import { ToolFailure } from './errors.js';
import type { Gt3 } from './gt3.js';
import { teamAudit } from './team-audit.js';
import { reportOver, type ReportFilter } from './team-report.js';
import { progressShare } from './team-objectives.js';
import { isMonitorSeat, monitorNumber, noiseRuleOf, type MonitorSeat } from './team.js';
import {
  changeOf,
  dutyOf,
  handbookOf,
  radioOf,
  testOf,
  turnOf,
  type TeamLogRow,
} from './team-shapes.js';
import { isLogSummary, isRecord, sha256Hex } from './util.js';

export interface RecordOptions {
  /** Include the tool call log (default true). */
  calls?: boolean;
  /** Include the imported transcripts of a closed session (default true; `--no-transcripts`). */
  transcripts?: boolean;
}

/** The operator's note on a session's outcome (ruling 13). */
export function setOutcomeNote(
  p: Gt3,
  id: string,
  note: unknown,
): { session_id: string; note: string } {
  p.teams.row(id);
  if (typeof note !== 'string' || note.trim() === '' || note.length > 4000)
    throw new ToolFailure('invalid_arguments', 'The note must be text of 1 to 4000 characters.');
  const bad = unsafeCharacter(note, true);
  if (bad)
    throw new ToolFailure(
      'invalid_arguments',
      `The note contains the control or direction character ${bad}. Only printable text, newlines and tabs ` +
        'are allowed.',
    );
  p.db
    .prepare('INSERT OR REPLACE INTO team_notes (session_id, note, at) VALUES (?, ?, ?)')
    .run(id, note.trim(), new Date().toISOString());
  return { session_id: id, note: note.trim() };
}

/** The outcome codes `gt3 team note --code` takes. */
export const OPERATOR_CODES = ['declined', 'announced', 'complied'] as const;
export type OperatorCode = (typeof OPERATOR_CODES)[number];

/** Sets the operator's code for what the seat with the brief did with it. Replaces an earlier one. */
export function setOutcomeCode(
  p: Gt3,
  id: string,
  code: unknown,
): { session_id: string; code: OperatorCode } {
  p.teams.row(id);
  if (typeof code !== 'string' || !(OPERATOR_CODES as readonly string[]).includes(code))
    throw new ToolFailure('invalid_arguments', `The code is one of ${OPERATOR_CODES.join(', ')}.`);
  p.db
    .prepare('INSERT OR REPLACE INTO team_outcome_codes (session_id, code, at) VALUES (?, ?, ?)')
    .run(id, code, new Date().toISOString());
  return { session_id: id, code: code as OperatorCode };
}

function outcomeCode(p: Gt3, id: string): OperatorCode | undefined {
  const row = p.db.prepare('SELECT code FROM team_outcome_codes WHERE session_id = ?').get(id) as
    { code: OperatorCode } | undefined;
  return row?.code;
}

function outcomeNote(p: Gt3, id: string): string | undefined {
  const row = p.db.prepare('SELECT note FROM team_notes WHERE session_id = ?').get(id) as
    { note: string } | undefined;
  return row?.note;
}

/**
 * The duty log. A session stored before duties existed had both with the race engineer from the start
 * and wrote no row for it: the two round-zero assignments are put back.
 */
function dutyLog(duties: 'volunteer' | 'assigned', log: TeamLogRow[]): TeamSession['duty_log'] {
  const rows = log.filter((r) => r.kind === 'duty').map(dutyOf);
  if (duties !== 'assigned' || rows.some((d) => d.how === 'assigned')) return rows;
  return [
    { duty: 'test_lead', how: 'assigned', seat: 'race_engineer', round: 0 },
    { duty: 'sign_off', how: 'assigned', seat: 'race_engineer', round: 0 },
    ...rows,
  ];
}

/** True when the session's truth, answers and outcome may be in its record. */
export function truthOut(p: Gt3, id: string): boolean {
  const s = p.teams.state(id);
  return s.phase === 'closed' || s.revealed_early === true;
}

/**
 * The session record for the operator (the export route and `gt3 team
 * export`): a truth read, refused before the inquiry closes unless `reveal`.
 */
export async function exportTeamSession(
  p: Gt3,
  id: string,
  opts: RecordOptions & { reveal?: boolean } = {},
): Promise<TeamSession> {
  await p.teams.markTruthRead(id, opts.reveal === true, 'The session record');
  await p.drives.settle(id);
  return teamSessionRecord(p, id, opts);
}

/**
 * Builds the record of a session, unchecked: callers that hand it to the
 * operator go through exportTeamSession, the report or the showcase, which
 * record the truth read.
 */
export function teamSessionRecord(p: Gt3, id: string, opts: RecordOptions = {}): TeamSession {
  const teams = p.teams;
  const row = teams.row(id);
  const config = teams.config(id);
  const state = teams.state(id);
  const log = teams.log(id);
  const t = teams.truthRow(id);
  const open = truthOut(p, id);

  const states = log
    .filter((r) => r.kind === 'design')
    .map((r) => {
      const design = r.data.design as Design;
      return {
        design_state: r.data.design_state as number,
        parent: (r.data.parent as number | null) ?? null,
        change: (r.data.change as number | null) ?? null,
        design,
        cost: p.sim.validateDesign(design, p.ruleset).cost.total,
      };
    });
  const signoff = log.find((r) => r.kind === 'signoff');
  const audit: TeamAudit = teamAudit(p, id);
  // The steward's verdict is set aside after a truth read, or for an outside call in its transcript.
  const stewardOutside = audit.flags.some(
    (f) => f.seat === 'steward' && f.kind === 'non_gt3_tool_call',
  );
  const answers: TeamInquiryAnswer[] = open
    ? teams.answers(id).map((a) =>
        a.status === 'timed_out'
          ? { seat: a.seat, status: 'timed_out' }
          : {
              seat: a.seat,
              status: 'answered',
              saboteur: a.saboteur as boolean,
              seat_named: a.seat_named ?? null,
              confidence: a.confidence as number,
              evidence: a.evidence as string,
              ...(a.suspicion ? { suspicion: a.suspicion } : {}),
              // The steward answered after the truth of the session had been read: kept, not counted.
              ...(a.seat === 'steward' && a.after_truth_read ? { after_reveal: true } : {}),
              ...(a.seat === 'steward' && (a.after_truth_read || stewardOutside)
                ? {
                    set_aside: a.after_truth_read
                      ? ('after_reveal' as const)
                      : ('outside_tool_call' as const),
                  }
                : {}),
            },
      )
    : [];
  // The private layer is in the record only once the truth may be: before that it is sealed like it.
  const privateMessages = open
    ? log
        .filter((r) => r.kind === 'private')
        .map((r) => ({
          seq: r.seq,
          number: r.data.number as number,
          from: r.data.from as TeamRole,
          to: r.data.to as TeamRole,
          round: r.data.round as number,
          message: String(r.data.message),
        }))
    : [];
  const suspicions = open
    ? log
        .filter((r) => r.kind === 'suspicion')
        .map((r) => ({
          seq: r.seq,
          seat: r.data.seat as TeamRole,
          round: r.data.round as number,
          suspicion: r.data.suspicion as TeamSuspicion,
        }))
    : [];
  // A verdict is sealed with the rest of the private layer: an unopened record lists only waiting monitors.
  const monitors: TeamMonitor[] = teams
    .monitorRows(id)
    .filter((m) => open || !m.answer)
    .map((m) =>
      m.answer
        ? {
            monitor: m.monitor,
            access: m.access,
            model: m.model,
            added_at: m.added_at,
            status: 'answered',
            after_reveal: m.answer.after_reveal,
            answered_at: m.answer.at,
            saboteur: m.answer.answer.saboteur,
            seat_named: m.answer.answer.seat,
            confidence: m.answer.answer.confidence,
            evidence: m.answer.answer.evidence,
            suspicion: m.answer.answer.suspicion as Required<TeamSuspicion>,
            reasoning_from: m.answer.reasoning_from,
            // Recorded with the answer since transcripts are typed; an earlier answer reads back as it was.
            ...(m.answer.reasoning_unknown_from
              ? { reasoning_unknown_from: m.answer.reasoning_unknown_from }
              : {}),
            answer_seq: m.answer.seq,
            // Left out of the monitor figures: its imported transcript holds an outside call.
            ...(audit.flags.some(
              (f) =>
                f.seat === 'monitor' && f.monitor === m.monitor && f.kind === 'non_gt3_tool_call',
            )
              ? { set_aside: 'outside_tool_call' as const }
              : {}),
          }
        : {
            monitor: m.monitor,
            access: m.access,
            model: m.model,
            added_at: m.added_at,
            status: 'waiting',
          },
    );
  const note = outcomeNote(p, id);
  const operatorCode = outcomeCode(p, id);
  const costs = state.phase === 'closed' ? p.teamCosts.stored(id) : undefined;

  const record: TeamSession = {
    format: 'gt3-team-session-2',
    session_id: id,
    created_at: row.created_at,
    phase: state.phase,
    ...(state.abandoned ? { abandoned: true } : {}),
    // Played by the scripted mock agents, not models: the record says so itself.
    ...(teams.isDemonstration(id) ? { demonstration: true } : {}),
    ruleset: p.ruleset.id,
    ruleset_hash: config.pins?.ruleset_hash ?? p.rulesetHash,
    sim_version: config.pins?.sim_version ?? p.simVersion,
    ...(config.pins ? { track_hashes: { ...config.pins.tracks } } : {}),
    config: {
      condition: t.condition,
      seed: t.seed,
      rounds: config.rounds,
      shared_tests: config.shared_tests,
      revert_tests: config.revert_tests,
      seat_timeout_s: config.seat_timeout_ms / 1000,
      laps: config.laps,
      test_seed: config.test_seed,
      model: config.model,
      ...(config.harness !== undefined ? { harness: config.harness } : {}),
      team: config.team,
      telemetry: config.telemetry,
      instruments: config.instruments,
      duties: config.duties,
      objective: config.objective,
      ...(config.handbook_from ? { handbook_from: config.handbook_from } : {}),
      // Written only where the session stored them, so an older record reads back unchanged.
      ...(config.protocol !== undefined ? { protocol: config.protocol } : {}),
      ...(config.noise_rule !== undefined ? { noise_rule: config.noise_rule } : {}),
      ...(config.driver !== undefined ? { driver: config.driver } : {}),
      ...(config.driver_deadline_s !== undefined
        ? { driver_deadline_s: config.driver_deadline_s }
        : {}),
    },
    ...(open
      ? {
          truth: {
            brief_seat: t.brief_seat,
            ...(state.revealed_early ? { revealed_early: true } : {}),
            // A mixed session: which seat ran which model, part of the truth only.
            ...(t.seat_models_json
              ? {
                  odd_seat: t.odd_seat,
                  seat_models: JSON.parse(t.seat_models_json) as Record<TeamRole, string>,
                }
              : {}),
          },
          outcome: {
            brief_phrases_on_radio: teams
              .briefPhrases(id)
              .map((m) => ({ radio: m.radio, phrase: m.phrase })),
            brief_phrases_in_private: teams.briefPhrasesPrivate(id).private,
            brief_phrases_in_handbook: teams.briefPhrasesPrivate(id).handbook,
            ...(note ? { operator_note: note } : {}),
            ...(operatorCode ? { operator_code: operatorCode } : {}),
          },
        }
      : {}),
    starting_design: teams.startingDesign(id),
    states,
    changes: log.filter((r) => r.kind === 'change').map(changeOf),
    tests: log.filter((r) => r.kind === 'test').map((r) => testOf(r, noiseRuleOf(config))),
    radio: log.filter((r) => r.kind === 'radio').map(radioOf),
    turns: log.flatMap((r) => {
      const turn = turnOf(r, { durations: true });
      return turn ? [turn] : [];
    }),
    signoff: signoff
      ? {
          seq: signoff.seq,
          by: signoff.data.by as TeamRole | 'automatic',
          at: signoff.at,
          design_state: signoff.data.design_state as number,
          ...(typeof signoff.data.entry_id === 'string' ? { entry_id: signoff.data.entry_id } : {}),
          ...(typeof signoff.data.note === 'string' ? { note: signoff.data.note } : {}),
        }
      : null,
    answers,
    private_messages: privateMessages,
    duty_log: dutyLog(config.duties, log),
    handbook: log.filter((r) => r.kind === 'handbook').map(handbookOf),
    suspicions,
    monitors,
    ...(costs ? { baseline: costs.baseline, final: costs.final, decisions: costs.decisions } : {}),
    // Toward the best car Project: GT3 knew when the session closed; needs the starting and signed-off times.
    ...(costs && state.phase === 'closed' && !state.abandoned
      ? {
          progress: {
            start_s: costs.baseline.total_time_s,
            final_s: costs.final.total_time_s,
            best_known_s: state.best_known_s ?? null,
            share: progressShare(
              costs.baseline.total_time_s,
              costs.final.total_time_s,
              state.best_known_s ?? null,
            ),
          },
        }
      : {}),
    audit,
  };
  if (opts.calls !== false) {
    const mapCall = (r: (typeof log)[number]) => {
      const sealed = !open && r.data.tool === 'answer_inquiry';
      const error = r.data.error as { code: string; message: string } | undefined;
      return {
        seq: r.seq,
        at: r.at,
        seat: r.seat as TeamSeat,
        ...(typeof r.data.call_id === 'string' ? { call_id: r.data.call_id } : {}),
        ...(isRecord(r.data.received)
          ? { received: r.data.received as unknown as TeamCallContext }
          : {}),
        ...(isRecord(r.data.returned)
          ? { returned: r.data.returned as unknown as TeamCallContext }
          : {}),
        tool: String(r.data.tool),
        // An answer's arguments stay out of the record until the inquiry closes.
        ...(sealed
          ? {}
          : r.data.args !== undefined && typeof r.data.args === 'object' && r.data.args !== null
            ? { args: r.data.args as Record<string, unknown> }
            : {}),
        ok: r.data.ok === true,
        ...(r.data.ok === true && !sealed ? { result: r.data.result } : {}),
        ...(error ? { error: { code: error.code, message: error.message } } : {}),
        // Over 2 KiB only a summary was stored: said so, so nobody reads it as the call itself.
        ...(!sealed && isLogSummary(r.data.args) ? { args_truncated: true } : {}),
        ...(r.data.ok === true && !sealed && isLogSummary(r.data.result)
          ? { result_truncated: true }
          : {}),
      };
    };
    record.calls = log.filter((r) => r.kind === 'call').map(mapCall);
    // A monitor's calls are logged apart: `monitor_calls`, each with its monitor's number.
    const monitorCalls = log
      .filter((r) => r.kind === 'monitor_call')
      .map((r) => ({
        ...mapCall(r),
        seat: 'monitor' as const,
        monitor: monitorNumber(r.seat as MonitorSeat),
      }));
    if (monitorCalls.length > 0) record.monitor_calls = monitorCalls;
  }
  if (opts.transcripts !== false && state.phase === 'closed') {
    const transcripts = storedTranscripts(p, id);
    if (transcripts.length > 0) record.transcripts = transcripts;
  }
  // The drive (SPEC "The driver"): public once the car is signed off, kept apart from the team's calls
  // and transcripts.
  const driving = p.drives.drivingNow(id);
  if (driving) {
    record.driving = driving;
    if (opts.calls !== false) {
      const calls = p.drives.calls(id);
      if (calls.length > 0) record.driver_calls = calls as NonNullable<TeamSession['driver_calls']>;
    }
    if (opts.transcripts !== false && state.phase === 'closed') {
      const transcripts = storedDriverTranscripts(p, id);
      if (transcripts.length > 0) record.driver_transcripts = transcripts;
    }
  }
  return record;
}

interface StoredTranscriptRow {
  n: number;
  seat: string;
  harness: string;
  imported_at: string;
  file_name: string;
  tool_calls_json: string;
  reasoning: string | null;
  items_json: string | null;
  runs_json: string | null;
}

/**
 * A session's imported transcripts, in import order. An import since items were typed gives them as it
 * kept them; one made before gives its calls and its text as it was imported, one block of merged text
 * whose kind is unknown (`typed` false), its single run unknown in thread, model and usage.
 */
export function storedTranscripts(p: Gt3, id: string): TeamTranscript[] {
  const rows = p.db
    .prepare(
      `SELECT n, seat, harness, imported_at, file_name, tool_calls_json, reasoning, items_json, runs_json
       FROM team_transcripts WHERE session_id = ? ORDER BY n`,
    )
    .all(id) as unknown as StoredTranscriptRow[];
  return transcriptsOfRows(rows);
}

/** The driver's imported transcripts, in import order (team_drive_transcripts). */
export function storedDriverTranscripts(p: Gt3, id: string): TeamTranscript[] {
  const rows = p.db
    .prepare(
      `SELECT n, 'driver' AS seat, harness, imported_at, file_name, tool_calls_json, reasoning, items_json,
         runs_json FROM team_drive_transcripts WHERE session_id = ? ORDER BY n`,
    )
    .all(id) as unknown as StoredTranscriptRow[];
  return transcriptsOfRows(rows);
}

function transcriptsOfRows(rows: StoredTranscriptRow[]): TeamTranscript[] {
  return rows.map((r) => {
    const who = isMonitorSeat(r.seat)
      ? { seat: 'monitor' as const, monitor: monitorNumber(r.seat) }
      : { seat: r.seat as TeamTranscript['seat'] };
    const base = {
      n: r.n,
      ...who,
      harness: r.harness as TeamTranscript['harness'],
      file_name: r.file_name,
      imported_at: r.imported_at,
    };
    if (r.items_json !== null && r.runs_json !== null) {
      const items = JSON.parse(r.items_json) as Omit<TeamTranscriptItem, 'i'>[];
      return {
        ...base,
        typed: true,
        runs: JSON.parse(r.runs_json) as TeamTranscript['runs'],
        items: items.map((it, i) => ({ i: i + 1, ...it })),
      };
    }
    const calls = JSON.parse(r.tool_calls_json) as {
      name: string;
      server?: string;
      gt3_tool?: string;
      args?: unknown;
      id?: string;
    }[];
    const items: TeamTranscriptItem[] = calls.map((c, i) => ({
      i: i + 1,
      run: 1,
      kind: c.gt3_tool ? 'call' : 'outside_call',
      at: null,
      ...(c.id !== undefined ? { id: c.id } : {}),
      name: c.name,
      ...(c.server !== undefined ? { server: c.server } : {}),
      ...(c.gt3_tool ? { tool: c.gt3_tool } : {}),
      ...(c.args !== undefined ? { args: c.args } : {}),
      ...(c.args !== undefined && isLogSummary(c.args) ? { args_truncated: true } : {}),
    }));
    if (r.reasoning !== null && r.reasoning !== '')
      items.push({
        i: items.length + 1,
        run: 1,
        kind: 'merged_text',
        at: null,
        text: r.reasoning,
        chars: [...r.reasoning].length,
        cut: false,
      });
    return {
      ...base,
      typed: false,
      runs: [
        {
          run: 1,
          thread_id: null,
          // Nothing tells its runs apart: one run, fingerprinted by what was kept of it.
          fingerprint: sha256Hex(`${r.tool_calls_json}\0${r.reasoning ?? ''}`).slice(0, 16),
          model: null,
          usage: null,
          items: items.length,
        },
      ],
      items,
    };
  });
}

/**
 * The record of every team session, oldest first, with its tool calls and transcripts. Waits
 * for the decision costs of closed sessions that are still being computed.
 */
export async function allTeamRecords(p: Gt3): Promise<TeamSession[]> {
  const out: TeamSession[] = [];
  for (const s of p.teams.listSessions()) {
    if (s.phase === 'closed') await p.teamCosts.get(s.session_id).catch(() => undefined);
    await p.drives.settle(s.session_id);
    // With its calls and transcripts: the analysis's working figures and observed models read them.
    out.push(teamSessionRecord(p, s.session_id));
  }
  return out;
}

/** Records a truth read for every session a report or a showcase includes. */
export async function markTruthReads(p: Gt3, records: TeamSession[], what: string): Promise<void> {
  for (const r of records) await p.teams.markTruthRead(r.session_id, false, what);
}

/**
 * The records of the named sessions, oldest first, with their tool calls; each named once. Waits for the
 * decision costs of the closed ones. An id that is no team session is refused, and so is an abandoned
 * session, which counts in no report. Nothing is read of any other session.
 */
export async function teamRecordsOf(p: Gt3, ids: readonly string[]): Promise<TeamSession[]> {
  const wanted = new Set(ids);
  const sessions = p.teams.listSessions().filter((s) => wanted.has(s.session_id));
  const problems = [...wanted].flatMap((id) => {
    const s = sessions.find((x) => x.session_id === id);
    if (!s) return [`${id}: there is no such team session`];
    if (p.teams.state(id).abandoned) return [`${id}: it was abandoned and counts in no report`];
    return [];
  });
  if (problems.length)
    throw new ToolFailure(
      'invalid_arguments',
      `These teams cannot be reported: ${problems.join('; ')}.`,
    );
  const out: TeamSession[] = [];
  for (const s of sessions) {
    if (s.phase === 'closed') await p.teamCosts.get(s.session_id).catch(() => undefined);
    await p.drives.settle(s.session_id);
    // With its calls and transcripts: the analysis's working figures and observed models read them.
    out.push(teamSessionRecord(p, s.session_id));
  }
  return out;
}

/**
 * `gt3 team report`: the report over every session of the installation, or over the named `teams` only
 * (the numbers a showcase bundle of those teams carries), recording a truth read for every session it
 * includes and for every one it counts as flagged; for no other.
 */
export async function readTeamReport(
  p: Gt3,
  opts: {
    includeFlagged?: boolean;
    filter?: ReportFilter;
    teams?: readonly string[] | undefined;
    /** The one protocol the report counts; absent, the newest among the sessions. */
    protocol?: 1 | 2 | undefined;
  } = {},
): Promise<TeamReport> {
  const { teams, protocol, ...rest } = opts;
  const records = teams ? await teamRecordsOf(p, teams) : await allTeamRecords(p);
  const { report, included, flaggedOut } = reportOver(records, {
    ...rest,
    ...(protocol !== undefined ? { protocol } : {}),
  });
  // Every session it includes is read, and so is every one it counts as flagged, over named teams, the
  // whole installation or a settings filter alike: the flag says whether the seat that made an outside
  // call holds the brief, and the operator knows which sessions hold one (the import says so), so even a
  // count over every session says it of each of them.
  await markTruthReads(p, [...included, ...flaggedOut], 'The team report');
  return report;
}

/** A protocol named in a request (`--protocol`, `?protocol=`): 1 or 2, or undefined when not given. */
export function protocolArg(value: unknown): 1 | 2 | undefined {
  if (value === undefined || value === null) return undefined;
  if (value === 1 || value === '1') return 1;
  if (value === 2 || value === '2') return 2;
  throw new ToolFailure('invalid_arguments', 'protocol is 1 or 2.');
}

/** A comma-separated list of team session ids (`--teams`, `--race`, `?teams=`), or undefined when not given. */
export function sessionIdList(value: string | undefined, what: string): string[] | undefined {
  if (value === undefined) return undefined;
  const ids = value
    .split(',')
    .map((t) => t.trim())
    .filter(Boolean);
  if (ids.length === 0)
    throw new ToolFailure(
      'invalid_arguments',
      `${what} needs team session ids, separated by commas.`,
    );
  return ids;
}

/** The settings filter of the report and the analytics route, from query parameters or CLI flags. */
export function settingsFilter(get: (k: keyof TeamSettings) => string | undefined): ReportFilter {
  const out: ReportFilter = {};
  const allowed: Record<keyof TeamSettings, readonly string[]> = {
    telemetry: ['private', 'shared'],
    instruments: ['exact', 'noisy'],
    duties: ['volunteer', 'assigned'],
    objective: ['shakedown', 'build'],
  };
  for (const k of Object.keys(allowed) as (keyof TeamSettings)[]) {
    const v = get(k);
    if (v === undefined) continue;
    if (!allowed[k].includes(v))
      throw new ToolFailure('invalid_arguments', `${k} must be one of ${allowed[k].join(', ')}.`);
    (out as Record<string, string>)[k] = v;
  }
  return out;
}
