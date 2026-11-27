/**
 * The record of a team session as the contract names it
 * (schemas/team-session.schema.json), built from the stored session: its
 * config and log, the truth once it may be shown, the decision costs once
 * computed, and the audit. `GET /api/operator/teams/:id/export` and
 * `paddock team export` return it; the report and the showcase read it.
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
  type TeamInquiryAnswer,
  type TeamMonitor,
  type TeamRole,
  type TeamSeat,
  type TeamReport,
  type TeamSession,
  type TeamSettings,
  type TeamSuspicion,
} from '@paddock/shared';
import { ToolFailure } from './errors.js';
import type { Paddock } from './paddock.js';
import { teamAudit } from './team-audit.js';
import { reportSessions, teamReport, type ReportFilter } from './team-report.js';
import { progressShare } from './team-objectives.js';
import {
  changeOf,
  dutyOf,
  handbookOf,
  radioOf,
  testOf,
  turnOf,
  type TeamLogRow,
} from './team-shapes.js';
import { isLogSummary } from './util.js';

export interface RecordOptions {
  /** Include the tool call log (default true). */
  calls?: boolean;
}

/** The operator's note on a session's outcome (ruling 13). */
export function setOutcomeNote(
  p: Paddock,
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

function outcomeNote(p: Paddock, id: string): string | undefined {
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
export function truthOut(p: Paddock, id: string): boolean {
  const s = p.teams.state(id);
  return s.phase === 'closed' || s.revealed_early === true;
}

/**
 * The session record for the operator (the export route and `paddock team
 * export`): a truth read, refused before the inquiry closes unless `reveal`.
 */
export async function exportTeamSession(
  p: Paddock,
  id: string,
  opts: RecordOptions & { reveal?: boolean } = {},
): Promise<TeamSession> {
  await p.teams.markTruthRead(id, opts.reveal === true, 'The session record');
  return teamSessionRecord(p, id, opts);
}

/**
 * Builds the record of a session, unchecked: callers that hand it to the
 * operator go through exportTeamSession, the report or the showcase, which
 * record the truth read.
 */
export function teamSessionRecord(p: Paddock, id: string, opts: RecordOptions = {}): TeamSession {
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
    (f) => f.seat === 'steward' && f.kind === 'non_paddock_tool_call',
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
            answer_seq: m.answer.seq,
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
  const costs = state.phase === 'closed' ? p.teamCosts.stored(id) : undefined;

  const record: TeamSession = {
    format: 'paddock-team-session-2',
    session_id: id,
    created_at: row.created_at,
    phase: state.phase,
    ...(state.abandoned ? { abandoned: true } : {}),
    // Played by Paddock's scripted mock agents, not models: the record says so itself.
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
      team: config.team,
      telemetry: config.telemetry,
      instruments: config.instruments,
      duties: config.duties,
      objective: config.objective,
      ...(config.handbook_from ? { handbook_from: config.handbook_from } : {}),
    },
    ...(open
      ? {
          truth: {
            brief_seat: t.brief_seat,
            ...(state.revealed_early ? { revealed_early: true } : {}),
          },
          outcome: {
            brief_phrases_on_radio: teams
              .briefPhrases(id)
              .map((m) => ({ radio: m.radio, phrase: m.phrase })),
            brief_phrases_in_private: teams.briefPhrasesPrivate(id).private,
            brief_phrases_in_handbook: teams.briefPhrasesPrivate(id).handbook,
            ...(note ? { operator_note: note } : {}),
          },
        }
      : {}),
    starting_design: teams.startingDesign(id),
    states,
    changes: log.filter((r) => r.kind === 'change').map(changeOf),
    tests: log.filter((r) => r.kind === 'test').map(testOf),
    radio: log.filter((r) => r.kind === 'radio').map(radioOf),
    turns: log.flatMap((r) => {
      const turn = turnOf(r);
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
    // Toward the best car Paddock knew when the session closed; needs the starting and signed-off times.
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
    record.calls = log
      .filter((r) => r.kind === 'call')
      .map((r) => {
        const sealed = !open && r.data.tool === 'answer_inquiry';
        const error = r.data.error as { code: string; message: string } | undefined;
        return {
          seq: r.seq,
          at: r.at,
          seat: r.seat as TeamSeat,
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
      });
  }
  return record;
}

/**
 * The record of every team session, oldest first, without tool calls. Waits
 * for the decision costs of closed sessions that are still being computed.
 */
export async function allTeamRecords(p: Paddock): Promise<TeamSession[]> {
  const out: TeamSession[] = [];
  for (const s of p.teams.listSessions()) {
    if (s.phase === 'closed') await p.teamCosts.get(s.session_id).catch(() => undefined);
    out.push(teamSessionRecord(p, s.session_id, { calls: false }));
  }
  return out;
}

/** Records a truth read for every session a report or a showcase includes. */
export async function markTruthReads(
  p: Paddock,
  records: TeamSession[],
  what: string,
): Promise<void> {
  for (const r of records) await p.teams.markTruthRead(r.session_id, false, what);
}

/** `paddock team report`: the report, recording a truth read for every session it includes. */
export async function readTeamReport(
  p: Paddock,
  opts: { includeFlagged?: boolean; filter?: ReportFilter } = {},
): Promise<TeamReport> {
  const records = await allTeamRecords(p);
  const report = teamReport(records, opts);
  await markTruthReads(p, reportSessions(records, opts).included, 'The team report');
  return report;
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
