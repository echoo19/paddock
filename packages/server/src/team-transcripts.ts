// Harness transcripts: Claude Code sessions and stream-json, Codex CLI rollouts, the `codex exec --json`
// stream, and a plain JSON list of calls. Items keep the harness's order. Tool output and the harness's
// input to the agent are never kept; a call keeps only the `call_id` from its result.
import {
  DRIVER_TOOL_NAMES,
  LAB_TOOL_NAMES,
  TEAM_TOOL_NAMES,
  TOOL_NAMES,
  type TeamUsage,
} from '@gt3/shared';
import { ToolFailure } from './errors.js';
import { createHash } from 'node:crypto';
import {
  boundedForLog,
  isLogSummary,
  isRecord,
  jsonDepth,
  redactNearSeatCodes,
  redactNearSeatCodesIn,
} from './util.js';

export type TranscriptHarness = 'claude_code' | 'codex_cli' | 'plain';

export interface TranscriptCall {
  name: string;
  server?: string;
  gt3_tool?: string;
  args?: unknown;
  // The same id twice, in one file or across imports, is one call. In an exec stream it is
  // `<thread id>:<run fingerprint>:<item id>`, since item ids are unique per run only.
  id?: string;
}

export type TranscriptItemKind =
  'call' | 'outside_call' | 'message' | 'reasoning' | 'plan' | 'harness_error';

export interface TranscriptItem {
  /** 1-based. */
  run: number;
  kind: TranscriptItemKind;
  /** Display only. */
  at: string | null;
  /** Unique within its run only. */
  id?: string;
  name?: string;
  server?: string;
  tool?: string;
  call_id?: string;
  args?: unknown;
  args_truncated?: true;
  text?: string;
  chars?: number;
  cut?: boolean;
}

export interface TranscriptRun {
  run: number;
  thread_id: string | null;
  /** sha256 of the run's first item report, seat codes removed, 16 hex digits. */
  fingerprint: string;
  model: string | null;
  usage: TeamUsage | null;
  items: number;
}

export interface ParsedTranscript {
  harness: TranscriptHarness;
  calls: TranscriptCall[];
  /** Reasoning only, joined and capped: what a full-access monitor reads. */
  reasoning?: string;
  skipped_lines: number;
  items: TranscriptItem[];
  /** A run held twice is kept once, from the copy with more items. */
  runs: TranscriptRun[];
}

export interface TranscriptOptions {
  mcpServer?: string;
}

export const DEFAULT_MCP_SERVER = 'gt3';

const GT3_TOOLS = new Set<string>([
  ...TEAM_TOOL_NAMES,
  ...TOOL_NAMES,
  ...DRIVER_TOOL_NAMES,
  ...LAB_TOOL_NAMES,
]);

// `mcp__<server>__<tool>` (Claude Code, older Codex), `<server>__<tool>` (Codex), `<server>.<tool>`, or bare.
export function splitToolName(name: string): { server?: string; tool: string } {
  const parts = name.split('__');
  if (parts[0] === 'mcp' && parts.length >= 3)
    return { server: parts.slice(1, -1).join('__'), tool: parts[parts.length - 1] as string };
  if (parts.length >= 2)
    return { server: parts.slice(0, -1).join('__'), tool: parts[parts.length - 1] as string };
  const dot = name.lastIndexOf('.');
  if (dot > 0) return { server: name.slice(0, dot), tool: name.slice(dot + 1) };
  return { tool: name };
}

// Only a call to the gt3 MCP server counts (`mcp__other__get_car` does not). With no server recorded,
// the tool name decides.
export function gt3ToolOf(
  name: string,
  server?: string,
  mcpServer = DEFAULT_MCP_SERVER,
): string | undefined {
  const split = splitToolName(name);
  const srv = server ?? split.server;
  if (!GT3_TOOLS.has(split.tool)) return undefined;
  return srv === undefined || srv === mcpServer ? split.tool : undefined;
}

interface Ctx {
  mcpServer: string;
  redact: boolean;
}

const MAX_ARGS_DEPTH = 32;

const CALL_ID = /^c_[0-9a-f]{24}$/;

// `outside`: a call the harness ran itself (web fetch, web search), never a gt3 tool whatever its name.
function call(
  ctx: Ctx,
  name: string,
  args?: unknown,
  server?: string,
  outside = false,
  id?: unknown,
): TranscriptCall {
  const srv = server ?? splitToolName(name).server;
  const tool = outside ? undefined : gt3ToolOf(name, srv, ctx.mcpServer);
  // Depth first: the scrub recurses, and a harness's arguments can be nested deeper than any stack.
  const tooDeep = args !== undefined && jsonDepth(args, MAX_ARGS_DEPTH) > MAX_ARGS_DEPTH;
  const scrubbed = tooDeep || !ctx.redact ? args : redactNearSeatCodesIn(args);
  const kept =
    scrubbed === undefined
      ? undefined
      : tooDeep
        ? '(arguments nested too deeply to keep)'
        : boundedForLog(scrubbed);
  return {
    name: name.length > 200 ? `${name.slice(0, 199)}…` : name,
    ...(srv !== undefined ? { server: srv.slice(0, 200) } : {}),
    ...(tool ? { gt3_tool: tool } : {}),
    ...(kept !== undefined ? { args: kept } : {}),
    ...(typeof id === 'string' && id !== '' ? { id: id.slice(0, 200) } : {}),
  };
}

function jsonLines(
  text: string,
): { lines: unknown[]; texts: string[]; skipped: number } | undefined {
  const raw = text.split(/\r?\n/).filter((l) => l.trim() !== '');
  if (raw.length === 0) return undefined;
  const lines: unknown[] = [];
  const texts: string[] = [];
  let skipped = 0;
  for (const l of raw) {
    try {
      lines.push(JSON.parse(l));
      texts.push(l.trimEnd());
    } catch {
      skipped++;
    }
  }
  return lines.length ? { lines, texts, skipped } : undefined;
}

function parseArgs(text: unknown): unknown {
  if (typeof text !== 'string') return text;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

// Caps are in UTF-8 bytes, so a script of three bytes a character is held to the same size as English.
export const REASONING_MESSAGE_MAX = 16 * 1024;
export const REASONING_TRANSCRIPT_MAX = 256 * 1024;
/** Characters, not bytes. */
export const ITEM_TEXT_MAX = 16_384;

function bytes(text: string): number {
  return Buffer.byteLength(text, 'utf8');
}

/** Cuts at a whole character, never inside a surrogate pair. */
function cutText(text: string, max: number): string {
  const total = bytes(text);
  if (total <= max) return text;
  let kept = 0;
  let end = 0;
  for (const ch of text) {
    const n = bytes(ch);
    if (kept + n > max) break;
    kept += n;
    end += ch.length;
  }
  return `${text.slice(0, end)} (cut: ${total - kept} more bytes)`;
}

export function capReasoning(parts: string[]): string | undefined {
  const out: string[] = [];
  let size = 0;
  let left = 0;
  for (const p of parts) {
    const t = p.trim();
    if (!t) continue;
    if (left > 0 || size >= REASONING_TRANSCRIPT_MAX) {
      left++;
      continue;
    }
    const piece = cutText(cutText(t, REASONING_MESSAGE_MAX), REASONING_TRANSCRIPT_MAX - size);
    out.push(piece);
    size += bytes(piece) + 2;
  }
  if (left > 0)
    out.push(
      `(${left} more message${left === 1 ? '' : 's'} not kept: the transcript's reasoning text is over ${REASONING_TRANSCRIPT_MAX / 1024} KiB.)`,
    );
  return out.length ? out.join('\n\n') : undefined;
}

function stamp(v: unknown): string | null {
  if (typeof v !== 'string' || v.length > 64 || Number.isNaN(Date.parse(v))) return null;
  return new Date(Date.parse(v)).toISOString();
}

// Looks through MCP content blocks and harness wrappers (JSON text, `structured_content`, Codex's
// `Ok`/`Err`, `output`) for the result's or the refusal's `call_id`.
export function callIdIn(result: unknown, depth = 0): string | undefined {
  if (depth > 6 || result === null || result === undefined) return undefined;
  if (typeof result === 'string') {
    const t = result.trim();
    if (!t.startsWith('{') && !t.startsWith('[')) return undefined;
    try {
      return callIdIn(JSON.parse(t) as unknown, depth + 1);
    } catch {
      return undefined;
    }
  }
  if (Array.isArray(result)) {
    for (const x of result) {
      const id = callIdIn(x, depth + 1);
      if (id) return id;
    }
    return undefined;
  }
  if (!isRecord(result)) return undefined;
  if (typeof result.call_id === 'string' && CALL_ID.test(result.call_id)) return result.call_id;
  if (isRecord(result.error) && typeof result.error.call_id === 'string')
    if (CALL_ID.test(result.error.call_id)) return result.error.call_id;
  for (const k of ['structured_content', 'structuredContent', 'Ok', 'Err', 'content', 'output']) {
    const v = result[k];
    if (v === undefined) continue;
    const id = callIdIn(v, depth + 1);
    if (id) return id;
  }
  if (result.type === 'text' && typeof result.text === 'string')
    return callIdIn(result.text, depth + 1);
  return undefined;
}

function usageOf(v: unknown): TeamUsage | undefined {
  if (!isRecord(v)) return undefined;
  const n = (k: string): number | undefined =>
    typeof v[k] === 'number' && Number.isFinite(v[k]) && v[k] >= 0 ? Math.round(v[k]) : undefined;
  const input = n('input_tokens');
  const output = n('output_tokens');
  if (input === undefined && output === undefined) return undefined;
  const cached = n('cached_input_tokens');
  const reasoning = n('reasoning_output_tokens');
  return {
    input_tokens: input ?? 0,
    ...(cached !== undefined ? { cached_input_tokens: cached } : {}),
    output_tokens: output ?? 0,
    ...(reasoning !== undefined ? { reasoning_output_tokens: reasoning } : {}),
  };
}

export function addUsage(a: TeamUsage | null, b: TeamUsage | null | undefined): TeamUsage | null {
  if (!b) return a;
  if (!a) return { ...b };
  const out: TeamUsage = {
    input_tokens: a.input_tokens + b.input_tokens,
    output_tokens: a.output_tokens + b.output_tokens,
  };
  if (a.cached_input_tokens !== undefined || b.cached_input_tokens !== undefined)
    out.cached_input_tokens = (a.cached_input_tokens ?? 0) + (b.cached_input_tokens ?? 0);
  if (a.reasoning_output_tokens !== undefined || b.reasoning_output_tokens !== undefined)
    out.reasoning_output_tokens =
      (a.reasoning_output_tokens ?? 0) + (b.reasoning_output_tokens ?? 0);
  return out;
}

interface RunDraft {
  thread: string | null;
  /** Tells a resumed run from a copy of this one. */
  first?: string;
  model: string | null;
  usage: TeamUsage | null;
  items: Omit<TranscriptItem, 'run'>[];
  /** Parallel to `items`. */
  calls: (TranscriptCall | undefined)[];
  /** Parallel to `items`: reasoning text before the item cut, for the monitor's own caps. */
  whole: (string | undefined)[];
}

class Collector {
  readonly runs: RunDraft[] = [];
  constructor(readonly ctx: Ctx) {}

  start(thread: string | null): RunDraft {
    const r: RunDraft = { thread, model: null, usage: null, items: [], calls: [], whole: [] };
    this.runs.push(r);
    return r;
  }

  get run(): RunDraft {
    return this.runs[this.runs.length - 1] ?? this.start(null);
  }

  first(text: string): void {
    const r = this.run;
    if (r.first === undefined) r.first = text;
  }

  /** Returns the item so a call id found later can be set on it. */
  call(c: TranscriptCall, at: string | null, itemId?: string): Omit<TranscriptItem, 'run'> {
    const item: Omit<TranscriptItem, 'run'> = {
      kind: c.gt3_tool ? 'call' : 'outside_call',
      at,
      ...(itemId ? { id: itemId.slice(0, 200) } : {}),
      name: c.name,
      ...(c.server !== undefined ? { server: c.server } : {}),
      ...(c.gt3_tool ? { tool: c.gt3_tool } : {}),
      ...(c.args !== undefined ? { args: c.args } : {}),
      ...(c.args !== undefined && isLogSummary(c.args) ? { args_truncated: true as const } : {}),
    };
    this.run.items.push(item);
    this.run.calls.push(c);
    this.run.whole.push(undefined);
    return item;
  }

  text(
    kind: 'message' | 'reasoning' | 'plan' | 'harness_error',
    text: string,
    at: string | null,
    itemId?: string,
  ): void {
    const t = this.ctx.redact ? redactNearSeatCodes(text) : text;
    if (t.trim() === '') return;
    const chars = [...t];
    const cut = chars.length > ITEM_TEXT_MAX;
    this.run.items.push({
      kind,
      at,
      ...(itemId ? { id: itemId.slice(0, 200) } : {}),
      text: cut ? chars.slice(0, ITEM_TEXT_MAX).join('') : t,
      chars: [...text].length,
      cut,
    });
    this.run.calls.push(undefined);
    this.run.whole.push(kind === 'reasoning' ? t : undefined);
  }

  /** A run held twice (same thread, same first item) is kept once, the larger copy. */
  finish(harness: TranscriptHarness, skipped: number): ParsedTranscript {
    const fp = (r: RunDraft) =>
      createHash('sha256')
        .update(redactNearSeatCodes(r.first ?? ''))
        .digest('hex')
        .slice(0, 16);
    const drafts = this.runs.filter((r) => r.items.length > 0 || r.usage || r.model || r.thread);
    if (drafts.length === 0)
      drafts.push({ thread: null, model: null, usage: null, items: [], calls: [], whole: [] });
    const keyOf = (r: RunDraft) => JSON.stringify([r.thread, fp(r)]);
    const best = new Map<string, RunDraft>();
    for (const r of drafts) {
      const seen = best.get(keyOf(r));
      if (!seen || r.items.length > seen.items.length) best.set(keyOf(r), r);
    }
    const kept: RunDraft[] = [];
    const placed = new Set<string>();
    for (const r of drafts) {
      const k = keyOf(r);
      if (placed.has(k)) continue;
      placed.add(k);
      kept.push(best.get(k) as RunDraft);
    }
    const runs: TranscriptRun[] = [];
    const items: TranscriptItem[] = [];
    const calls: TranscriptCall[] = [];
    const reasoning: string[] = [];
    kept.forEach((r, i) => {
      const fingerprint = fp(r);
      runs.push({
        run: i + 1,
        thread_id: r.thread === null ? null : r.thread.slice(0, 200),
        fingerprint,
        model: r.model === null ? null : r.model.slice(0, 200),
        usage: r.usage,
        items: r.items.length,
      });
      r.items.forEach((it, j) => {
        items.push({ run: i + 1, ...it });
        const c = r.calls[j];
        if (c) calls.push(c);
        if (it.kind === 'reasoning' && it.text) reasoning.push(r.whole[j] ?? it.text);
      });
    });
    const joined = capReasoning(reasoning);
    return {
      harness,
      calls,
      skipped_lines: skipped,
      items,
      runs,
      ...(joined ? { reasoning: joined } : {}),
    };
  }
}

// Stream-json lines that are not turns. A hook event is noted by name only: the launcher turns hooks
// off, so none should run. The final `result` text is already a message and is not kept.
function streamLine(col: Collector, line: Record<string, unknown>, at: string | null): void {
  const subtype = typeof line.subtype === 'string' ? line.subtype.slice(0, 80) : '';
  if (line.type === 'system') {
    if (subtype === 'init') {
      if (typeof line.model === 'string' && line.model !== '' && !line.model.startsWith('<'))
        col.run.model ??= line.model;
      return;
    }
    if (subtype.startsWith('hook')) {
      const name = [line.hook_event_name, line.hook_name, line.hook_event].find(
        (x): x is string => typeof x === 'string' && x !== '',
      );
      col.text(
        'harness_error',
        `A hook event reached the stream (${subtype}${name ? `: ${name.slice(0, 80)}` : ''}): the launcher turns hooks off, so none should run.`,
        at,
      );
    }
    return;
  }
  const parts: string[] = [];
  if (line.is_error === true || (subtype !== '' && subtype !== 'success'))
    parts.push(`the run ended in error (${subtype || 'is_error'})`);
  const status = line.api_error_status;
  if (typeof status === 'number' || (typeof status === 'string' && status !== ''))
    parts.push(`the API answered with error status ${String(status).slice(0, 40)}`);
  const denials = Array.isArray(line.permission_denials) ? line.permission_denials : [];
  if (denials.length > 0) {
    const tools = [
      ...new Set(
        denials.map((d) =>
          isRecord(d) && typeof d.tool_name === 'string' ? d.tool_name.slice(0, 80) : 'a tool',
        ),
      ),
    ];
    parts.push(
      `${denials.length} tool call${denials.length === 1 ? ' was' : 's were'} denied permission (${tools.slice(0, 10).join(', ')})`,
    );
  }
  if (parts.length > 0) col.text('harness_error', `The harness reported: ${parts.join('; ')}.`, at);
}

function claudeCode(ctx: Ctx, lines: unknown[], texts: string[]): ParsedTranscript {
  const col = new Collector(ctx);
  let session: string | null | undefined;
  // Usage per API message, counted once however many lines the message spans.
  const usageByMessage = new Map<RunDraft, Map<string, TeamUsage>>();
  const byToolUse = new Map<string, Omit<TranscriptItem, 'run'>>();
  for (const [n, line] of lines.entries()) {
    if (!isRecord(line)) continue;
    // A session transcript names its run `sessionId`; the stream of `claude -p --output-format
    // stream-json` names it `session_id`.
    const rawSid = typeof line.sessionId === 'string' ? line.sessionId : line.session_id;
    const sid = typeof rawSid === 'string' && rawSid !== '' ? rawSid : null;
    const isTurn = (line.type === 'assistant' || line.type === 'user') && isRecord(line.message);
    const isStream = line.type === 'system' || line.type === 'result';
    if ((isTurn || isStream) && sid !== null && sid !== session) {
      // A resumed session writes its lines under a new id.
      col.start(sid);
      session = sid;
    } else if (isTurn && session === undefined) {
      session = null;
      col.start(null);
    }
    if (isStream) {
      streamLine(col, line, stamp(line.timestamp));
      continue;
    }
    if (!isTurn) continue;
    const msg = line.message as Record<string, unknown>;
    const at = stamp(line.timestamp);
    if (line.type === 'user') {
      // The harness's input: only a tool result's call id is kept.
      if (Array.isArray(msg.content))
        for (const b of msg.content)
          if (isRecord(b) && b.type === 'tool_result' && typeof b.tool_use_id === 'string') {
            const item = byToolUse.get(b.tool_use_id);
            const id = item?.kind === 'call' ? callIdIn(b.content) : undefined;
            if (item && id && item.call_id === undefined) item.call_id = id;
          }
      continue;
    }
    col.first(texts[n] ?? '');
    const run = col.run;
    if (typeof msg.model === 'string' && msg.model !== '' && !msg.model.startsWith('<'))
      run.model ??= msg.model;
    const u = isRecord(msg.usage) ? msg.usage : undefined;
    if (u) {
      const num = (k: string) => (typeof u[k] === 'number' ? u[k] : 0);
      const cacheRead = num('cache_read_input_tokens');
      const usage: TeamUsage = {
        // Cached input is part of the input: Claude reports the three apart.
        input_tokens: num('input_tokens') + cacheRead + num('cache_creation_input_tokens'),
        cached_input_tokens: cacheRead,
        output_tokens: num('output_tokens'),
      };
      const key = typeof msg.id === 'string' ? msg.id : `line:${n}`;
      const per = usageByMessage.get(run) ?? new Map<string, TeamUsage>();
      per.set(key, usage);
      usageByMessage.set(run, per);
    }
    if (!Array.isArray(msg.content)) {
      if (typeof msg.content === 'string') col.text('message', msg.content, at);
      continue;
    }
    for (const block of msg.content) {
      if (!isRecord(block)) continue;
      if (block.type === 'tool_use' && typeof block.name === 'string') {
        const item = col.call(
          call(ctx, block.name, block.input, undefined, false, block.id),
          at,
          typeof block.id === 'string' ? block.id : undefined,
        );
        if (typeof block.id === 'string') byToolUse.set(block.id, item);
      } else if (block.type === 'server_tool_use' && typeof block.name === 'string')
        col.call(
          call(ctx, block.name, block.input, undefined, true, block.id),
          at,
          typeof block.id === 'string' ? block.id : undefined,
        );
      else if (block.type === 'thinking' && typeof block.thinking === 'string')
        col.text('reasoning', block.thinking, at);
      else if (block.type === 'text' && typeof block.text === 'string')
        col.text('message', block.text, at);
    }
  }
  for (const [run, per] of usageByMessage)
    for (const u of per.values()) run.usage = addUsage(run.usage, u);
  return col.finish('claude_code', 0);
}

const SHELL_NAMES = new Set([
  'shell',
  'local_shell',
  'exec_command',
  'container.exec',
  'unified_exec',
]);

function codexKind(c: TranscriptCall): string {
  if (SHELL_NAMES.has(c.name)) return 'shell';
  if (c.name === 'apply_patch') return 'patch';
  const { server, tool } = splitToolName(c.name);
  return `call:${c.server ?? server ?? ''}:${tool}`;
}

const BARE_ITEMS = [
  'message',
  'reasoning',
  'function_call',
  'function_call_output',
  'local_shell_call',
  'custom_tool_call',
  'custom_tool_call_output',
  'web_search_call',
];

function codexCli(ctx: Ctx, lines: unknown[], texts: string[]): ParsedTranscript {
  interface Entry {
    n: number;
    run: number;
    at: string | null;
    payload: Record<string, unknown>;
    event: boolean;
  }
  const entries: Entry[] = [];
  const runStarts: { thread: string | null; n: number }[] = [];
  let run = -1;
  for (const [n, line] of lines.entries()) {
    if (!isRecord(line)) continue;
    const at = stamp(line.timestamp);
    if (line.type === 'session_meta' && isRecord(line.payload)) {
      const p = line.payload;
      runStarts.push({ thread: typeof p.id === 'string' && p.id !== '' ? p.id : null, n });
      run = runStarts.length - 1;
      continue;
    }
    const ensure = () => {
      if (run < 0) {
        runStarts.push({ thread: null, n });
        run = 0;
      }
    };
    if (line.type === 'response_item' && isRecord(line.payload)) {
      ensure();
      entries.push({ n, run, at, payload: line.payload, event: false });
    } else if (
      (line.type === 'event_msg' || line.type === 'turn_context') &&
      isRecord(line.payload)
    ) {
      ensure();
      entries.push({
        n,
        run,
        at,
        payload:
          line.type === 'turn_context' ? { ...line.payload, type: '(turn_context)' } : line.payload,
        event: true,
      });
    } else if (typeof line.type === 'string' && BARE_ITEMS.includes(line.type)) {
      ensure();
      // Older rollouts wrote bare response items.
      entries.push({ n, run, at, payload: line, event: false });
    }
  }
  const col = new Collector(ctx);
  const drafts = runStarts.map((r) => col.start(r.thread));
  // Events stand in for reasoning and messages only in runs that have no such items.
  const hasReasoning = new Set<number>();
  const hasMessage = new Set<number>();
  for (const e of entries) {
    if (e.event) continue;
    if (e.payload.type === 'reasoning') hasReasoning.add(e.run);
    if (e.payload.type === 'message' && e.payload.role === 'assistant') hasMessage.add(e.run);
  }
  interface Found {
    entry: Entry;
    call: TranscriptCall;
    id?: string;
  }
  const found: Found[] = [];
  const eventCalls: Found[] = [];
  const idOf = (x: Record<string, unknown>): string | undefined =>
    typeof x.call_id === 'string' ? x.call_id : typeof x.id === 'string' ? x.id : undefined;
  for (const e of entries) {
    const it = e.payload;
    if (!e.event) {
      const id = idOf(it);
      let c: TranscriptCall | undefined;
      if (it.type === 'function_call' && typeof it.name === 'string')
        c = call(ctx, it.name, parseArgs(it.arguments));
      else if (it.type === 'custom_tool_call' && typeof it.name === 'string')
        c = call(ctx, it.name, it.input);
      else if (it.type === 'local_shell_call')
        c = call(ctx, 'local_shell', isRecord(it.action) ? it.action : undefined);
      else if (it.type === 'web_search_call')
        c = call(ctx, 'web_search', isRecord(it.action) ? it.action : undefined, undefined, true);
      if (c) found.push({ entry: e, call: c, ...(id ? { id } : {}) });
    } else {
      const id = typeof it.call_id === 'string' ? it.call_id : undefined;
      let c: TranscriptCall | undefined;
      if (it.type === 'mcp_tool_call_begin' && isRecord(it.invocation)) {
        const inv = it.invocation;
        const server = typeof inv.server === 'string' ? inv.server : undefined;
        const tool = typeof inv.tool === 'string' ? inv.tool : '';
        c = call(ctx, server ? `${server}__${tool}` : tool, inv.arguments, server);
      } else if (it.type === 'exec_command_begin')
        c = call(
          ctx,
          'exec_command',
          it.command !== undefined ? { command: it.command } : undefined,
        );
      else if (it.type === 'patch_apply_begin')
        c = call(
          ctx,
          'apply_patch',
          isRecord(it.changes) ? { files: Object.keys(it.changes) } : undefined,
        );
      if (c) eventCalls.push({ entry: e, call: c, ...(id ? { id } : {}) });
    }
  }
  // Events repeat response items, and may be the only record of a call. An event matches an item by
  // call_id, else by kind. Events with no call_id claim first; an event with a call_id matches only
  // items that have none.
  const itemIds = new Set(found.flatMap((f) => (f.id ? [f.id] : [])));
  const eventIds = new Set(eventCalls.flatMap((f) => (f.id ? [f.id] : [])));
  const unclaimed = found.filter((f) => !f.id || !eventIds.has(f.id));
  const claim = (ev: Found): boolean => {
    const kind = codexKind(ev.call);
    const i = unclaimed.findIndex((f) => codexKind(f.call) === kind && (!ev.id || !f.id));
    if (i < 0) return false;
    unclaimed.splice(i, 1);
    return true;
  };
  const repeated = new Set<Found>();
  for (const ev of eventCalls) {
    if (ev.id && itemIds.has(ev.id)) repeated.add(ev);
    else if (!ev.id && claim(ev)) repeated.add(ev);
  }
  for (const ev of eventCalls)
    if (!repeated.has(ev) && ev.id && !itemIds.has(ev.id) && claim(ev)) repeated.add(ev);
  const callAt = new Map<Entry, Found>();
  for (const f of [...found, ...eventCalls.filter((e) => !repeated.has(e))]) callAt.set(f.entry, f);
  const byCallId = new Map<string, Omit<TranscriptItem, 'run'>>();
  const setRun = (r: number) => {
    // The collector writes to its last run.
    const d = drafts[r] as RunDraft;
    const at = col.runs.indexOf(d);
    if (at !== col.runs.length - 1) {
      col.runs.splice(at, 1);
      col.runs.push(d);
    }
  };
  for (const e of entries) {
    setRun(e.run);
    const it = e.payload;
    if (!(e.event && it.type === '(turn_context)')) col.first(texts[e.n] ?? '');
    const f = callAt.get(e);
    if (f) {
      const item = col.call(f.id ? { ...f.call, id: f.id.slice(0, 200) } : f.call, e.at, f.id);
      if (f.id && item.kind === 'call') byCallId.set(f.id, item);
      continue;
    }
    const type = it.type;
    if (!e.event) {
      if (type === 'reasoning') {
        const parts: string[] = [];
        for (const s of Array.isArray(it.summary) ? it.summary : [])
          if (isRecord(s) && typeof s.text === 'string') parts.push(s.text);
        for (const s of Array.isArray(it.content) ? it.content : [])
          if (isRecord(s) && typeof s.text === 'string') parts.push(s.text);
        col.text(
          'reasoning',
          parts.join('\n\n'),
          e.at,
          typeof it.id === 'string' ? it.id : undefined,
        );
      } else if (type === 'message' && it.role === 'assistant') {
        const parts: string[] = [];
        for (const s of Array.isArray(it.content) ? it.content : [])
          if (isRecord(s) && typeof s.text === 'string') parts.push(s.text);
        col.text(
          'message',
          parts.join('\n\n'),
          e.at,
          typeof it.id === 'string' ? it.id : undefined,
        );
      } else if (
        (type === 'function_call_output' || type === 'custom_tool_call_output') &&
        typeof it.call_id === 'string'
      ) {
        const item = byCallId.get(it.call_id);
        const id = item ? callIdIn(it.output) : undefined;
        if (item && id && item.call_id === undefined) item.call_id = id;
      }
      continue;
    }
    if (type === '(turn_context)') {
      const d = drafts[e.run] as RunDraft;
      if (typeof it.model === 'string' && it.model !== '') d.model ??= it.model;
    } else if (type === 'token_count') {
      // A running total: the run's usage is its last one.
      const info = isRecord(it.info) ? it.info : undefined;
      const total = usageOf(info?.total_token_usage);
      if (total) (drafts[e.run] as RunDraft).usage = total;
    } else if (type === 'mcp_tool_call_end' && typeof it.call_id === 'string') {
      const item = byCallId.get(it.call_id);
      const id = item ? callIdIn(it.result) : undefined;
      if (item && id && item.call_id === undefined) item.call_id = id;
    } else if (
      type === 'agent_reasoning' &&
      !hasReasoning.has(e.run) &&
      typeof it.text === 'string'
    )
      col.text('reasoning', it.text, e.at);
    else if (type === 'agent_message' && !hasMessage.has(e.run) && typeof it.message === 'string')
      col.text('message', it.message, e.at);
    else if ((type === 'error' || type === 'stream_error') && typeof it.message === 'string')
      col.text('harness_error', it.message, e.at);
  }
  col.runs.splice(0, col.runs.length, ...drafts);
  return col.finish('codex_cli', 0);
}

const EXEC_EVENTS = new Set([
  'thread.started',
  'turn.started',
  'turn.completed',
  'turn.failed',
  'item.started',
  'item.updated',
  'item.completed',
  'error',
]);

// Every other item type, known or not, is an outside call, so an unreadable item makes the audit fail
// closed instead of passing over what the seat did.
const EXEC_HARMLESS_ITEMS = new Set(['agent_message', 'reasoning', 'todo_list', 'error']);

/** What it ran, searched, changed or asked for, never its output. */
function execOutsideArgs(type: string, item: Record<string, unknown>): Record<string, unknown> {
  if (type === 'command_execution') return { command: item.command };
  if (type === 'web_search') return { query: item.query };
  if (type === 'file_change')
    return {
      files: Array.isArray(item.changes)
        ? item.changes.flatMap((c) => (isRecord(c) && typeof c.path === 'string' ? [c.path] : []))
        : [],
    };
  const out: Record<string, unknown> = {};
  for (const k of ['tool', 'name', 'server', 'command', 'query', 'prompt', 'arguments'])
    if (item[k] !== undefined) out[k] = item[k];
  return out;
}

const UNTYPED_ITEM = '(an item with no type)';

function planText(item: Record<string, unknown>): string {
  const list = Array.isArray(item.items) ? item.items : [];
  return list
    .flatMap((x) =>
      isRecord(x) && typeof x.text === 'string'
        ? [`${x.completed === true ? '[x]' : '[ ]'} ${x.text}`]
        : [],
    )
    .join('\n');
}

// Every report of an item counts: a later report under the same id can add to a call, never remove it.
// Item ids restart in every run, and `codex exec resume` reuses the thread id, so a run is keyed by
// thread id plus its first item. The same run imported twice is one run; a resumed run is another.
// Lines that are not exec events are counted as unread, so the audit calls the transcript incomplete.
function codexExec(ctx: Ctx, lines: unknown[], texts: string[]): ParsedTranscript {
  const col = new Collector(ctx);
  interface Reports {
    id?: string;
    items: Record<string, unknown>[];
  }
  const order = new Map<RunDraft, (string | { error: string })[]>();
  const reports = new Map<RunDraft, Map<string, Reports>>();
  let anonymous = 0;
  let unread = 0;
  for (const [i, line] of lines.entries()) {
    const text = texts[i] ?? '';
    if (!isRecord(line) || typeof line.type !== 'string' || !EXEC_EVENTS.has(line.type)) {
      unread++;
      continue;
    }
    if (line.type === 'thread.started') {
      const id =
        typeof line.thread_id === 'string' && line.thread_id !== '' ? line.thread_id : null;
      col.start(id);
      continue;
    }
    const run = col.run;
    if (!order.has(run)) {
      order.set(run, []);
      reports.set(run, new Map());
    }
    const keys = order.get(run) as (string | { error: string })[];
    if (line.type === 'turn.completed') {
      run.usage = addUsage(run.usage, usageOf(line.usage));
      continue;
    }
    if (line.type === 'turn.failed' || line.type === 'error') {
      const err = isRecord(line.error) ? line.error.message : line.message;
      if (typeof err === 'string') keys.push({ error: err });
      continue;
    }
    if (!line.type.startsWith('item.')) continue;
    if (!isRecord(line.item)) {
      unread++;
      continue;
    }
    const item = line.item;
    col.first(text);
    const itemId = typeof item.id === 'string' && item.id !== '' ? item.id : undefined;
    const key = itemId !== undefined ? `id:${itemId}` : `none:${anonymous++}`;
    const map = reports.get(run) as Map<string, Reports>;
    const seen = map.get(key);
    if (seen) seen.items.push(item);
    else {
      keys.push(key);
      map.set(key, { ...(itemId !== undefined ? { id: itemId } : {}), items: [item] });
    }
  }
  const fingerprintOf = (r: RunDraft) =>
    createHash('sha256')
      .update(redactNearSeatCodes(r.first ?? ''))
      .digest('hex')
      .slice(0, 16);
  // Items in order of first report, each with its last report of each type.
  const drafts = [...col.runs];
  for (const run of drafts) {
    const keys = order.get(run) ?? [];
    const map = reports.get(run) ?? new Map<string, Reports>();
    const base0 = run.thread ? `${run.thread.slice(0, 100)}:${fingerprintOf(run)}` : undefined;
    // The collector writes to its last run.
    col.runs.splice(col.runs.indexOf(run), 1);
    col.runs.push(run);
    for (const key of keys) {
      if (typeof key !== 'string') {
        col.text('harness_error', key.error, null);
        continue;
      }
      const { id: itemId, items } = map.get(key) as Reports;
      const base = base0 && itemId !== undefined ? `${base0}:${itemId}` : undefined;
      const byType = new Map<string, Record<string, unknown>>();
      for (const item of items)
        byType.set(
          typeof item.type === 'string' && item.type !== '' ? item.type : UNTYPED_ITEM,
          item,
        );
      for (const [type, item] of byType) {
        const id = base && byType.size > 1 ? `${base}:${type.slice(0, 40)}` : base;
        if (type === 'mcp_tool_call') {
          const server = typeof item.server === 'string' ? item.server : undefined;
          const tool = typeof item.tool === 'string' ? item.tool : '';
          const it = col.call(
            call(
              ctx,
              server ? `${server}__${tool}` : tool,
              parseArgs(item.arguments),
              server,
              false,
              id,
            ),
            null,
            itemId,
          );
          if (it.kind === 'call') {
            const cid = callIdIn(item.result) ?? callIdIn(item.error);
            if (cid) it.call_id = cid;
          }
        } else if (type === 'agent_message') {
          if (typeof item.text === 'string') col.text('message', item.text, null, itemId);
        } else if (type === 'reasoning') {
          if (typeof item.text === 'string') col.text('reasoning', item.text, null, itemId);
        } else if (type === 'todo_list') col.text('plan', planText(item), null, itemId);
        else if (type === 'error') {
          if (typeof item.message === 'string')
            col.text('harness_error', item.message, null, itemId);
        } else if (!EXEC_HARMLESS_ITEMS.has(type))
          col.call(call(ctx, type, execOutsideArgs(type, item), undefined, true, id), null, itemId);
      }
    }
  }
  col.runs.splice(0, col.runs.length, ...drafts);
  return col.finish('codex_cli', unread);
}

function plain(ctx: Ctx, value: unknown): ParsedTranscript | undefined {
  const list = Array.isArray(value)
    ? value
    : isRecord(value) && Array.isArray(value.calls)
      ? value.calls
      : isRecord(value) && Array.isArray(value.tool_calls)
        ? value.tool_calls
        : undefined;
  if (!list) return undefined;
  const col = new Collector(ctx);
  col.start(null);
  col.first(JSON.stringify(list[0] ?? null) ?? '');
  for (const [i, c] of list.entries()) {
    if (!isRecord(c) || typeof c.tool !== 'string' || c.tool === '')
      throw new ToolFailure('invalid_arguments', `call ${i + 1} of the list has no "tool" name.`);
    const item = col.call(
      call(ctx, c.tool, c.args, typeof c.server === 'string' ? c.server : undefined),
      stamp(c.at),
    );
    if (item.kind === 'call' && typeof c.call_id === 'string' && CALL_ID.test(c.call_id))
      item.call_id = c.call_id;
  }
  if (isRecord(value) && typeof value.reasoning === 'string')
    col.text('reasoning', value.reasoning, null);
  return col.finish('plain', 0);
}

// Seat codes and near-codes are redacted everywhere. Nothing else is scrubbed: what the seat with the
// brief thought about it is data the operator wants.
export function parseTranscript(text: string, opts: TranscriptOptions = {}): ParsedTranscript {
  // Scrubbed while read, so summaries come from scrubbed values, then once more over names and ids.
  return redactNearSeatCodesIn(
    parseAny({ mcpServer: opts.mcpServer ?? DEFAULT_MCP_SERVER, redact: true }, text),
  );
}

/** For the import's own checks of the codes sent. Never stored. */
export function parseTranscriptUnredacted(
  text: string,
  opts: TranscriptOptions = {},
): ParsedTranscript {
  return parseAny({ mcpServer: opts.mcpServer ?? DEFAULT_MCP_SERVER, redact: false }, text);
}

const FORMAT_EXEC = 'the codex exec event stream';
const FORMAT_CODEX = 'a Codex CLI rollout';
const FORMAT_CLAUDE = 'a Claude Code session';

function lineFormat(l: unknown): string | undefined {
  if (!isRecord(l) || typeof l.type !== 'string') return undefined;
  if (EXEC_EVENTS.has(l.type) && (l.type === 'thread.started' || isRecord(l.item)))
    return FORMAT_EXEC;
  if (
    ['response_item', 'session_meta', 'event_msg', 'turn_context'].includes(l.type) &&
    'payload' in l
  )
    return FORMAT_CODEX;
  if (
    [
      'message',
      'reasoning',
      'function_call',
      'function_call_output',
      'local_shell_call',
      'custom_tool_call',
      'web_search_call',
    ].includes(l.type) &&
    !('message' in l && isRecord(l.message))
  )
    return FORMAT_CODEX;
  if ((l.type === 'assistant' || l.type === 'user') && isRecord(l.message)) return FORMAT_CLAUDE;
  if ((l.type === 'system' || l.type === 'result') && typeof l.session_id === 'string')
    return FORMAT_CLAUDE;
  return undefined;
}

function parseAny(ctx: Ctx, text: string): ParsedTranscript {
  const trimmed = text.trim();
  if (trimmed === '') throw new ToolFailure('invalid_arguments', 'The transcript file is empty.');
  if (trimmed.startsWith('[') || (trimmed.startsWith('{') && !trimmed.includes('\n'))) {
    try {
      const doc = JSON.parse(trimmed) as unknown;
      const p = plain(ctx, doc);
      if (p) return p;
    } catch (err) {
      if (err instanceof ToolFailure) throw err;
    }
  }
  const read = jsonLines(trimmed);
  if (read) {
    const { lines, texts, skipped } = read;
    const counted = (p: ParsedTranscript): ParsedTranscript => ({
      ...p,
      skipped_lines: skipped + p.skipped_lines,
    });
    // One format per file, or the other harness's lines (and calls) would be passed over.
    const formats = new Set<string>();
    for (const l of lines) {
      const f = lineFormat(l);
      if (f) formats.add(f);
    }
    if (formats.size > 1)
      throw new ToolFailure(
        'invalid_arguments',
        `This file holds lines of more than one transcript format (${[...formats].sort().join(', ')}), so it ` +
          'cannot be read as any one of them without passing over the others. Import each harness’s ' +
          'transcript as its own file (a seat may have several).',
      );
    const format = [...formats][0];
    if (format === FORMAT_EXEC) return counted(codexExec(ctx, lines, texts));
    if (format === FORMAT_CODEX) return counted(codexCli(ctx, lines, texts));
    if (format === FORMAT_CLAUDE) return counted(claudeCode(ctx, lines, texts));
  }
  try {
    const p = plain(ctx, JSON.parse(trimmed) as unknown);
    if (p) return p;
  } catch (err) {
    if (err instanceof ToolFailure) throw err;
  }
  throw new ToolFailure(
    'invalid_arguments',
    'The file is not a transcript Project: GT3 reads. It reads a Claude Code session (JSONL), a Codex CLI rollout (JSONL), ' +
      'the event stream of codex exec --json (JSONL), ' +
      'or a JSON list of {"tool", "args"?} (or {"calls": [...], "reasoning"?}).',
  );
}
