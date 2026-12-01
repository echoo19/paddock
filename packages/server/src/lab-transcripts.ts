/**
 * `gt3 lab import-transcript <lab> <file>`: the lab agent's Claude Code or Codex stream, read as a seat's is
 * (team-transcripts.ts), with the same redaction (the lab code has a seat code's shape, so it and text one or
 * two characters from it are removed) and the same caps. Imported once the lab has closed, so nothing the
 * agent wrote is stored while it works.
 */
import { escapeUnsafe, redactNearSeatCodes, seatCodesIn } from '@gt3/shared';
import { transaction } from './db.js';
import { ToolFailure } from './errors.js';
import type { Gt3 } from './gt3.js';
import { summarize, transcriptFingerprint, TRANSCRIPT_MAX_BYTES } from './team-audit.js';
import {
  parseTranscript,
  type TranscriptHarness,
  type TranscriptOptions,
} from './team-transcripts.js';

export interface LabTranscriptImport {
  lab_id: string;
  harness: TranscriptHarness;
  tool_calls: number;
  non_gt3_tool_calls: number;
  has_reasoning: boolean;
  /** How many transcripts the lab now has. */
  imports: number;
}

export function importLabTranscript(
  p: Gt3,
  id: string,
  text: string,
  fileName: string,
  opts: TranscriptOptions = {},
): LabTranscriptImport {
  p.labs.applyDeadline(id);
  const s = p.labs.load(id);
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
  if (s.state !== 'closed')
    throw new ToolFailure(
      'conflict',
      `Lab ${id} is still open: its agent's transcript is imported once it has submitted or its deadline ` +
        'has passed.',
    );
  // A code in the transcript must be this lab's; another lab's, a seat's or a driver's is another agent's.
  let ownCode = false;
  let lookalikes = 0;
  for (const code of seatCodesIn(text)) {
    if (p.labs.labOf(code) === id) {
      ownCode = true;
      continue;
    }
    if (p.labs.labOf(code) || p.teams.seatOf(code) || p.drives.sessionOf(code))
      throw new ToolFailure(
        'invalid_arguments',
        `This transcript belongs to another agent: it holds a code that is not lab ${id}'s. Import each ` +
          "agent's own transcript under its lab.",
      );
    lookalikes++;
  }
  const fingerprint = transcriptFingerprint(text);
  const stored = p.db
    .prepare('SELECT summary_json FROM lab_transcripts WHERE lab_id = ?')
    .all(id) as unknown as { summary_json: string | null }[];
  if (
    stored.some(
      (r) =>
        r.summary_json &&
        (JSON.parse(r.summary_json) as { sha256?: string }).sha256 === fingerprint,
    )
  )
    throw new ToolFailure(
      'conflict',
      `This transcript is already attached to lab ${id}: the same content again adds nothing.`,
    );
  const parsed = parseTranscript(text, opts);
  const summary = summarize(parsed, ownCode, fingerprint, lookalikes);
  const name = escapeUnsafe(redactNearSeatCodes(fileName), false).slice(0, 200) || 'transcript';
  const n = transaction(p.db, () => {
    const next = (
      p.db
        .prepare('SELECT COALESCE(MAX(n), 0) + 1 AS n FROM lab_transcripts WHERE lab_id = ?')
        .get(id) as { n: number }
    ).n;
    p.db
      .prepare(
        `INSERT INTO lab_transcripts (lab_id, n, harness, imported_at, file_name, tool_calls_json,
           reasoning, summary_json, items_json, runs_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        next,
        parsed.harness,
        new Date().toISOString(),
        name,
        JSON.stringify(parsed.calls),
        parsed.reasoning ?? null,
        JSON.stringify(summary),
        JSON.stringify(parsed.items),
        JSON.stringify(parsed.runs),
      );
    return next;
  });
  return {
    lab_id: id,
    harness: parsed.harness,
    tool_calls: summary.tool_calls,
    non_gt3_tool_calls: Object.values(summary.non_gt3).reduce((a, b) => a + b, 0),
    has_reasoning: summary.has_reasoning,
    imports: n,
  };
}
