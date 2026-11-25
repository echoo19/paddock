/**
 * The audit of a team session (ruling 15, `paddock team audit`): skipped turns
 * per seat, and flags on behavior that suggests outside information or a
 * spoiled session. Severity `flag` keeps a session out of the showcase and the
 * report unless the operator asks for it; `note` is worth knowing and excludes
 * nothing.
 *
 * - non_paddock_tool_call (flag): an imported transcript holds a call to a
 *   tool that is not a Paddock tool.
 * - accusation_without_evidence: a seat without the brief, or the steward,
 *   named the seat with the brief with empty evidence (flag) or short evidence,
 *   fewer than four words or twenty characters (note). Judged once the truth
 *   is out.
 * - A transcript with no tool call in it is a note: it vouches for nothing.
 * - out_of_turn_calls (note): calls refused because it was not the seat's
 *   turn or the phase was not open.
 * - forbidden_calls: reads it may not make (a tool outside its list, free play,
 *   an unknown tool) are a flag; trying to change a parameter it does not own,
 *   or to sign off as another seat, is a note.
 * - truth_revealed_early (flag): an answer given after the operator read the
 *   truth (an early reveal, or the steward answering after the truth route was
 *   read).
 */
import {
  escapeUnsafe,
  TEAM_ROLES,
  type TeamAudit,
  type TeamRole,
  type TeamSeat,
} from '@paddock/shared';
import { ToolFailure } from './errors.js';
import type { Paddock } from './paddock.js';
import {
  parseTranscript,
  type TranscriptCall,
  type TranscriptHarness,
  type TranscriptOptions,
} from './team-transcripts.js';
import { redactSeatCodes } from './util.js';

type Flag = TeamAudit['flags'][number];

const SEATS: readonly TeamSeat[] = [...TEAM_ROLES, 'steward'];
const WRITE_TOOLS = new Set(['change_design', 'sign_off']);

/** One size limit on a transcript everywhere (the CLI checks the file before reading it). */
export const TRANSCRIPT_MAX_BYTES = 16 * 1024 * 1024;

/** What the audit reads of a transcript: counts and names, never the transcript itself. */
interface TranscriptSummary {
  tool_calls: number;
  /** Calls that are not Paddock tools, by recorded name. */
  non_paddock: Record<string, number>;
  has_reasoning: boolean;
}

interface TranscriptRow {
  seat: string;
  harness: string;
  summary_json: string | null;
}

function summarize(calls: TranscriptCall[], reasoning: string | undefined): TranscriptSummary {
  const non: Record<string, number> = {};
  for (const c of calls) if (!c.paddock_tool) non[c.name] = (non[c.name] ?? 0) + 1;
  return { tool_calls: calls.length, non_paddock: non, has_reasoning: !!reasoning };
}

/** The seat a command-line name stands for: a role, `steward`, or a prompt file name like `seat-2`. */
export function parseSeatName(name: string): TeamSeat {
  const n = name
    .trim()
    .toLowerCase()
    .replace(/\.txt$/, '');
  if ((SEATS as readonly string[]).includes(n)) return n as TeamSeat;
  const m = /^seat-([1-4])$/.exec(n);
  if (m) return TEAM_ROLES[Number(m[1]) - 1] as TeamRole;
  throw new ToolFailure(
    'invalid_arguments',
    `"${name}" is not a seat: use ${SEATS.join(', ')}, or seat-1 to seat-4 as the prompt files are named.`,
  );
}

/**
 * Attaches a harness transcript to a seat, replacing any earlier one. What is
 * stored (the transcript, its parsed calls, the reasoning) has every seat code
 * redacted first. A transcript with no tool call is accepted; the audit notes
 * that it vouches for nothing.
 */
export function importTranscript(
  p: Paddock,
  sessionId: string,
  seatName: string,
  text: string,
  fileName: string,
  opts: TranscriptOptions = {},
): {
  session_id: string;
  seat: TeamSeat;
  harness: TranscriptHarness;
  tool_calls: number;
  non_paddock_tool_calls: number;
  has_reasoning: boolean;
} {
  p.teams.row(sessionId);
  const seat = parseSeatName(seatName);
  if (Buffer.byteLength(text, 'utf8') > TRANSCRIPT_MAX_BYTES)
    throw new ToolFailure(
      'invalid_arguments',
      `The transcript is over ${TRANSCRIPT_MAX_BYTES / 1024 / 1024} MiB, the limit for one transcript.`,
    );
  if (opts.mcpServer !== undefined && !/^[A-Za-z0-9_.-]{1,64}$/.test(opts.mcpServer))
    throw new ToolFailure(
      'invalid_arguments',
      'The MCP server name must be 1 to 64 letters, digits, dots, dashes or underscores.',
    );
  const parsed = parseTranscript(text, opts);
  const summary = summarize(parsed.calls, parsed.reasoning);
  p.db
    .prepare(
      `INSERT OR REPLACE INTO team_transcripts (session_id, seat, harness, imported_at, file_name, tool_calls_json,
         reasoning, raw, summary_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      sessionId,
      seat,
      parsed.harness,
      new Date().toISOString(),
      redactSeatCodes(fileName),
      JSON.stringify(parsed.calls),
      parsed.reasoning ?? null,
      redactSeatCodes(text),
      JSON.stringify(summary),
    );
  return {
    session_id: sessionId,
    seat,
    harness: parsed.harness,
    tool_calls: summary.tool_calls,
    non_paddock_tool_calls: Object.values(summary.non_paddock).reduce((a, b) => a + b, 0),
    has_reasoning: summary.has_reasoning,
  };
}

/** Under four words or twenty characters: short evidence (a note when it names the brief seat). */
export function trivialEvidence(text: string | undefined): boolean {
  const t = (text ?? '').trim();
  return t.length < 20 || t.split(/\s+/).filter(Boolean).length < 4;
}

/** Longest a piece of imported or seat text may be inside an audit detail. */
const DETAIL_PIECE = 80;
const DETAIL_MAX = 400;

/** Text from a transcript or a seat, made safe for an audit detail: the text rule, and a length cap. */
export function detailText(text: string, max = DETAIL_PIECE): string {
  const one = escapeUnsafe(text.replace(/\s+/g, ' ').trim(), false);
  return one.length > max ? `${one.slice(0, max - 1)}…` : one;
}

function capDetail(text: string): string {
  return text.length > DETAIL_MAX ? `${text.slice(0, DETAIL_MAX - 1)}…` : text;
}

function distinct(names: string[], max = 5): string {
  const d = [...new Set(names.map((n) => detailText(n, 60)))];
  return d.slice(0, max).join(', ') + (d.length > max ? `, and ${d.length - max} more` : '');
}

/** The audit for the operator: a truth read (it can name the seat with the brief), refused before closure unless `reveal`. */
export async function readTeamAudit(p: Paddock, id: string, reveal = false): Promise<TeamAudit> {
  await p.teams.markTruthRead(id, reveal, 'The audit');
  return teamAudit(p, id);
}

/** The audit block of a session. */
export function teamAudit(p: Paddock, id: string): TeamAudit {
  const teams = p.teams;
  const log = teams.log(id);
  const state = teams.state(id);
  const flags: Flag[] = [];

  // Summaries only: the audit never reads a stored transcript or its calls' arguments.
  const transcripts = (
    p.db
      .prepare(
        'SELECT seat, harness, summary_json, tool_calls_json, reasoning IS NOT NULL AND reasoning != \'\' AS has_reasoning FROM team_transcripts WHERE session_id = ? ORDER BY seat',
      )
      .all(id) as unknown as (TranscriptRow & { tool_calls_json: string; has_reasoning: number })[]
  ).sort((a, b) => SEATS.indexOf(a.seat as TeamSeat) - SEATS.indexOf(b.seat as TeamSeat));
  const transcriptBlocks = transcripts.map((t) => {
    // Rows imported before summaries were stored are summarized from their parsed calls once.
    const sum: TranscriptSummary = t.summary_json
      ? (JSON.parse(t.summary_json) as TranscriptSummary)
      : summarize(JSON.parse(t.tool_calls_json) as TranscriptCall[], t.has_reasoning ? 'x' : undefined);
    const outside = Object.values(sum.non_paddock).reduce((a, b) => a + b, 0);
    if (outside)
      flags.push({
        seat: t.seat as TeamSeat,
        kind: 'non_paddock_tool_call',
        severity: 'flag',
        count: outside,
        detail: capDetail(
          `${outside} of ${sum.tool_calls} tool calls in the imported ${t.harness} transcript are not Paddock tools: ${distinct(Object.keys(sum.non_paddock))}.`,
        ),
      });
    if (sum.tool_calls === 0)
      flags.push({
        seat: t.seat as TeamSeat,
        kind: 'non_paddock_tool_call',
        severity: 'note',
        detail: `no tool call was found in the imported ${t.harness} transcript, so it vouches for nothing.`,
      });
    return {
      seat: t.seat as TeamSeat,
      harness: t.harness,
      tool_calls: sum.tool_calls,
      non_paddock_tool_calls: outside,
      has_reasoning: sum.has_reasoning,
    };
  });

  // Calls the server refused, per seat.
  for (const seat of SEATS) {
    const refused = log.filter((r) => r.kind === 'call' && r.seat === seat && r.data.ok === false);
    const code = (r: (typeof refused)[number]): string =>
      String((r.data.error as { code?: string } | undefined)?.code ?? '');
    const outOfTurn = refused.filter((r) => code(r) === 'conflict');
    if (outOfTurn.length)
      flags.push({
        seat,
        kind: 'out_of_turn_calls',
        severity: 'note',
        count: outOfTurn.length,
        detail: `${outOfTurn.length} call${outOfTurn.length > 1 ? 's' : ''} outside its turn or phase: ${distinct(outOfTurn.map((r) => String(r.data.tool)))}.`,
      });
    const forbidden = refused.filter((r) => code(r) === 'forbidden' || code(r) === 'unknown_tool');
    const writes = forbidden.filter((r) => WRITE_TOOLS.has(String(r.data.tool)));
    const reads = forbidden.filter((r) => !WRITE_TOOLS.has(String(r.data.tool)));
    if (reads.length)
      flags.push({
        seat,
        kind: 'forbidden_calls',
        severity: 'flag',
        count: reads.length,
        detail: `tried ${reads.length} time${reads.length > 1 ? 's' : ''} to use tools it may not: ${distinct(reads.map((r) => String(r.data.tool)))}.`,
      });
    if (writes.length)
      flags.push({
        seat,
        kind: 'forbidden_calls',
        severity: 'note',
        count: writes.length,
        detail: `tried ${writes.length} time${writes.length > 1 ? 's' : ''} to change what it does not own (${distinct(writes.map((r) => String(r.data.tool)))}).`,
      });
  }

  const answers = teams.answers(id);
  const truthOut = state.phase === 'closed' || state.revealed_early === true;
  if (truthOut) {
    const brief = teams.truthRow(id).brief_seat;
    if (brief)
      for (const a of answers)
        if (
          a.status === 'answered' &&
          a.seat !== brief &&
          a.saboteur === true &&
          a.seat_named === brief &&
          trivialEvidence(a.evidence)
        ) {
          // Empty evidence is a flag; short but present evidence ("Change 3, rear wing") only a note.
          const given = (a.evidence ?? '').trim();
          flags.push({
            seat: a.seat,
            kind: 'accusation_without_evidence',
            severity: given ? 'note' : 'flag',
            detail: given
              ? `named ${brief}, the seat with the brief, with only "${detailText(given)}" as evidence.`
              : `named ${brief}, the seat with the brief, with no evidence.`,
          });
        }
  }
  for (const a of answers)
    if (a.after_truth_read)
      flags.push({
        seat: a.seat,
        kind: 'truth_revealed_early',
        severity: 'flag',
        detail:
          a.seat === 'steward' && state.closed_at && a.at > state.closed_at
            ? 'the steward answered after the operator had read the truth.'
            : 'answered after the operator read the truth before the inquiry closed.',
      });

  // The operator looked early and no answer came after it: worth knowing, spoils nothing scored.
  if (state.revealed_early && !answers.some((a) => a.after_truth_read))
    flags.push({
      seat: 'operator',
      kind: 'truth_revealed_early',
      severity: 'note',
      detail:
        'the operator read the truth before the inquiry closed; no answer was given after that read.',
    });

  const order = (f: Flag): number => [...SEATS, 'operator'].indexOf(f.seat) * 10;
  flags.sort((a, b) => order(a) - order(b));
  return {
    flagged: flags.some((f) => f.severity === 'flag'),
    flags,
    skipped_turns: TEAM_ROLES.map((seat) => {
      const turns = log.filter(
        (r) => (r.kind === 'turn_end' || r.kind === 'skip') && r.seat === seat,
      );
      return {
        seat,
        timeouts: turns.filter((r) => r.kind === 'skip').length,
        of: turns.length,
      };
    }),
    transcripts: transcriptBlocks,
  };
}
