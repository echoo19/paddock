/**
 * Harness transcripts attached to a seat with `gt3 team import-transcript`
 * (ruling 15): the tool calls a seat's agent made, and its reasoning text
 * where the harness keeps it. Four formats are read:
 *
 * - Claude Code session transcripts (JSONL, one event per line). Assistant
 *   lines carry `message.content` blocks: `tool_use` blocks are the tool
 *   calls (`name`, `input`); MCP tools are named `mcp__<server>__<tool>`;
 *   `thinking` blocks hold the reasoning text. User lines carry the
 *   `tool_result` blocks; other line types (summary, system, file snapshots)
 *   hold nothing this needs.
 * - Codex CLI rollout files (JSONL). Each line is `{timestamp, type, payload}`;
 *   `response_item` payloads of type `function_call` (`name`, `arguments` as a
 *   JSON string), `custom_tool_call` (`name`, `input`) and `local_shell_call`
 *   are the tool calls, and `reasoning` payloads hold `summary` texts. MCP
 *   tools are named `<server>__<tool>` (older builds `mcp__<server>__<tool>`).
 *   `event_msg` payloads `mcp_tool_call_begin` (`invocation: {server, tool,
 *   arguments}`), `exec_command_begin` and `patch_apply_begin` repeat the same
 *   calls, and may be the only record of one: an event counts as its own call
 *   unless it matches an item by `call_id` or, failing that, by kind.
 *   `agent_reasoning` (`text`) is read when there are no reasoning items.
 *   Older rollouts wrote bare response items, one per line, which are read too.
 * - The event stream of `codex exec --json` (JSONL): `thread.started`, `turn.*`, and `item.started` /
 *   `item.updated` / `item.completed` events whose `item` is an `mcp_tool_call` (`server`, `tool`,
 *   `arguments`), a `command_execution`, `file_change` or `web_search` (calls outside Project: GT3), or
 *   an `agent_message` or `reasoning` (`text`, the reasoning). Each item counts once, by its id.
 * - A plain JSON list of `{tool, args?}`, or `{calls: [...], reasoning?}`.
 *
 * A call is a Project: GT3 tool when it went to the Project: GT3 MCP server (`gt3`
 * unless the import names another) and names a Project: GT3 tool. A format that
 * records no server name falls back to the tool name. Anything else (a shell,
 * a file read, a web fetch, a tool of another MCP server) is not.
 */
import { TEAM_TOOL_NAMES, TOOL_NAMES } from '@gt3/shared';
import { ToolFailure } from './errors.js';
import { createHash } from 'node:crypto';
import { boundedForLog, isRecord, jsonDepth, redactNearSeatCodesIn } from './util.js';

export type TranscriptHarness = 'claude_code' | 'codex_cli' | 'plain';

export interface TranscriptCall {
  /** The name the harness recorded. */
  name: string;
  /** The MCP server the call went to, when the transcript says. */
  server?: string;
  /** The Project: GT3 tool it is, if it is one. */
  gt3_tool?: string;
  args?: unknown;
  /**
   * The harness's own id for the call (Claude Code's tool_use id, Codex's call_id), when it records one:
   * the same id twice, in one file or across a seat's imports, is one call.
   */
  id?: string;
}

export interface ParsedTranscript {
  harness: TranscriptHarness;
  calls: TranscriptCall[];
  /** The reasoning text, joined, or undefined when the transcript carries none. */
  reasoning?: string;
  /** Lines of a JSONL file that could not be read and were skipped. */
  skipped_lines: number;
}

export interface TranscriptOptions {
  /** The name the seat's harness gave the Project: GT3 MCP server (default `gt3`). */
  mcpServer?: string;
}

export const DEFAULT_MCP_SERVER = 'gt3';

const GT3_TOOLS = new Set<string>([...TEAM_TOOL_NAMES, ...TOOL_NAMES]);

/**
 * A recorded tool name split into the MCP server and the tool: `mcp__<server>__<tool>`
 * (Claude Code, older Codex), `<server>__<tool>` (Codex), `<server>.<tool>`, or a bare
 * tool name with no server.
 */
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

/**
 * The Project: GT3 tool a recorded call stands for, or undefined. A call is a
 * Project: GT3 tool only when it went to the Project: GT3 MCP server (by its name in
 * the seat's harness) and names a Project: GT3 tool; `mcp__other__get_car` is not.
 * A call recorded with no server name falls back to the tool name.
 */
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
}

/** Deepest arguments a stored transcript call keeps. */
const MAX_ARGS_DEPTH = 32;

/**
 * One recorded call. `outside` marks a call the harness ran itself (a server-side web fetch, a web
 * search): never a Project: GT3 tool, whatever its name. Arguments are kept small (at most 2 KiB, like the
 * call log), never deeply nested.
 */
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
  const kept =
    args === undefined
      ? undefined
      : jsonDepth(args, MAX_ARGS_DEPTH) > MAX_ARGS_DEPTH
        ? '(arguments nested too deeply to keep)'
        : boundedForLog(args);
  return {
    name: name.length > 200 ? `${name.slice(0, 199)}…` : name,
    ...(srv !== undefined ? { server: srv.slice(0, 200) } : {}),
    ...(tool ? { gt3_tool: tool } : {}),
    ...(kept !== undefined ? { args: kept } : {}),
    ...(typeof id === 'string' && id !== '' ? { id: id.slice(0, 200) } : {}),
  };
}

/** The JSON lines of a file, each with its text; a line that does not parse is skipped and counted. */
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

/** Most bytes (UTF-8) one message (a reasoning or message item, a thinking block, a summary) gives the reasoning text. */
export const REASONING_MESSAGE_MAX = 16 * 1024;
/** Most bytes (UTF-8) one transcript's reasoning text holds, its messages joined. */
export const REASONING_TRANSCRIPT_MAX = 256 * 1024;

/** The size of a text in UTF-8, the unit of the caps. */
function bytes(text: string): number {
  return Buffer.byteLength(text, 'utf8');
}

/**
 * `text` cut to at most `max` bytes of UTF-8, at a whole character (never inside a surrogate pair), saying
 * how much was cut.
 */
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

/**
 * The reasoning text of a transcript: its messages in order, each cut to REASONING_MESSAGE_MAX bytes,
 * joined by blank lines, and no more than REASONING_TRANSCRIPT_MAX bytes in all (the messages past it are
 * left out, and a last line says how many). The caps are in bytes, so a script of three bytes a character
 * is held to the same size as plain English. What a monitor reads, and what is stored.
 */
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

function joinText(parts: string[]): string | undefined {
  return capReasoning(parts);
}

function claudeCode(ctx: Ctx, lines: unknown[]): ParsedTranscript {
  const calls: TranscriptCall[] = [];
  const reasoning: string[] = [];
  for (const line of lines) {
    if (!isRecord(line) || line.type !== 'assistant' || !isRecord(line.message)) continue;
    const content = line.message.content;
    if (!Array.isArray(content)) continue;
    for (const block of content) {
      if (!isRecord(block)) continue;
      if (block.type === 'tool_use' && typeof block.name === 'string')
        calls.push(call(ctx, block.name, block.input, undefined, false, block.id));
      // A tool the API ran on the harness's behalf (web fetch, web search): a call, never a Project: GT3 tool.
      else if (block.type === 'server_tool_use' && typeof block.name === 'string')
        calls.push(call(ctx, block.name, block.input, undefined, true, block.id));
      else if (block.type === 'thinking' && typeof block.thinking === 'string')
        reasoning.push(block.thinking);
    }
  }
  const r = joinText(reasoning);
  return { harness: 'claude_code', calls, skipped_lines: 0, ...(r ? { reasoning: r } : {}) };
}

const SHELL_NAMES = new Set([
  'shell',
  'local_shell',
  'exec_command',
  'container.exec',
  'unified_exec',
]);

/** What kind of call a Codex record is, for matching an event to the response item it repeats. */
function codexKind(c: TranscriptCall): string {
  if (SHELL_NAMES.has(c.name)) return 'shell';
  if (c.name === 'apply_patch') return 'patch';
  const { server, tool } = splitToolName(c.name);
  return `call:${c.server ?? server ?? ''}:${tool}`;
}

function codexCli(ctx: Ctx, lines: unknown[]): ParsedTranscript {
  const items: Record<string, unknown>[] = [];
  const events: Record<string, unknown>[] = [];
  for (const line of lines) {
    if (!isRecord(line)) continue;
    if (line.type === 'response_item' && isRecord(line.payload)) items.push(line.payload);
    else if (line.type === 'event_msg' && isRecord(line.payload)) events.push(line.payload);
    else if (
      typeof line.type === 'string' &&
      [
        'message',
        'reasoning',
        'function_call',
        'function_call_output',
        'local_shell_call',
        'custom_tool_call',
        'web_search_call',
      ].includes(line.type)
    )
      items.push(line); // an older rollout: bare response items
  }
  const found: { call: TranscriptCall; id?: string }[] = [];
  const reasoning: string[] = [];
  const idOf = (x: Record<string, unknown>): string | undefined =>
    typeof x.call_id === 'string' ? x.call_id : typeof x.id === 'string' ? x.id : undefined;
  for (const it of items) {
    const id = idOf(it);
    const push = (c: TranscriptCall) => found.push({ call: c, ...(id ? { id } : {}) });
    if (it.type === 'function_call' && typeof it.name === 'string')
      push(call(ctx, it.name, parseArgs(it.arguments)));
    else if (it.type === 'custom_tool_call' && typeof it.name === 'string')
      push(call(ctx, it.name, it.input));
    else if (it.type === 'local_shell_call')
      push(call(ctx, 'local_shell', isRecord(it.action) ? it.action : undefined));
    else if (it.type === 'web_search_call')
      push(call(ctx, 'web_search', isRecord(it.action) ? it.action : undefined, undefined, true));
    else if (it.type === 'reasoning') {
      for (const s of Array.isArray(it.summary) ? it.summary : [])
        if (isRecord(s) && typeof s.text === 'string') reasoning.push(s.text);
      for (const s of Array.isArray(it.content) ? it.content : [])
        if (isRecord(s) && typeof s.text === 'string') reasoning.push(s.text);
    }
  }
  // The events repeat the response items, but a call may appear only as an event (a shell command, an MCP
  // call, a patch). An event is the same call as an item with its call_id; failing that, as an item of the
  // same kind that no event claimed. Anything else is a call of its own.
  const eventCalls: { call: TranscriptCall; id?: string }[] = [];
  for (const e of events) {
    const id = typeof e.call_id === 'string' ? e.call_id : undefined;
    let c: TranscriptCall | undefined;
    if (e.type === 'mcp_tool_call_begin' && isRecord(e.invocation)) {
      const inv = e.invocation;
      const server = typeof inv.server === 'string' ? inv.server : undefined;
      const tool = typeof inv.tool === 'string' ? inv.tool : '';
      c = call(ctx, server ? `${server}__${tool}` : tool, inv.arguments, server);
    } else if (e.type === 'exec_command_begin')
      c = call(ctx, 'exec_command', e.command !== undefined ? { command: e.command } : undefined);
    else if (e.type === 'patch_apply_begin')
      c = call(
        ctx,
        'apply_patch',
        isRecord(e.changes) ? { files: Object.keys(e.changes) } : undefined,
      );
    if (c) eventCalls.push({ call: c, ...(id ? { id } : {}) });
  }
  // Items no event repeats by call_id are left for events that carry no call_id, or whose call_id no item
  // has, to match by kind; an event with a call_id matches only items that have none.
  const itemIds = new Set(found.flatMap((f) => (f.id ? [f.id] : [])));
  const eventIds = new Set(eventCalls.flatMap((f) => (f.id ? [f.id] : [])));
  const unclaimed = found.filter((f) => !f.id || !eventIds.has(f.id));
  const claim = (ev: { call: TranscriptCall; id?: string }): boolean => {
    const kind = codexKind(ev.call);
    const i = unclaimed.findIndex((f) => codexKind(f.call) === kind && (!ev.id || !f.id));
    if (i < 0) return false;
    unclaimed.splice(i, 1);
    return true;
  };
  // Events with no call_id claim first, so one with a call_id no item has is not mistaken for them.
  const repeated = new Set<number>();
  eventCalls.forEach((ev, i) => {
    if (ev.id && itemIds.has(ev.id)) repeated.add(i);
    else if (!ev.id && claim(ev)) repeated.add(i);
  });
  eventCalls.forEach((ev, i) => {
    if (!repeated.has(i) && ev.id && !itemIds.has(ev.id) && claim(ev)) repeated.add(i);
  });
  const withId = (f: { call: TranscriptCall; id?: string }): TranscriptCall =>
    f.id ? { ...f.call, id: f.id.slice(0, 200) } : f.call;
  const calls = [
    ...found.map(withId),
    ...eventCalls.filter((_, i) => !repeated.has(i)).map(withId),
  ];
  if (reasoning.length === 0)
    for (const e of events)
      if (e.type === 'agent_reasoning' && typeof e.text === 'string') reasoning.push(e.text);
  const r = joinText(reasoning);
  return { harness: 'codex_cli', calls, skipped_lines: 0, ...(r ? { reasoning: r } : {}) };
}

/** The event types of a `codex exec --json` stream. */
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

/**
 * The item types of an exec stream that hold no call: the agent's messages and reasoning (read as its
 * reasoning text), its to-do list, and an error the harness reports. `mcp_tool_call` is a call, a Project:
 * GT3 call when it went to the Project: GT3 server. Every other type is a call outside Project: GT3, named
 * by its type: `command_execution`, `file_change` and `web_search`, the harness's own agent tools
 * (`collab_tool_call`), and any type this reader does not know, so that an item it cannot read makes the
 * audit fail closed instead of passing over what the seat did.
 */
const EXEC_TEXT_ITEMS = new Set(['agent_message', 'reasoning']);
const EXEC_HARMLESS_ITEMS = new Set([...EXEC_TEXT_ITEMS, 'todo_list', 'error']);

/** The arguments kept of an outside exec item: what it ran, searched, changed or asked for, never its output. */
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

/** An item with no type (or one that is not a string) is still an item: it is named so. */
const UNTYPED_ITEM = '(an item with no type)';

/**
 * A `codex exec --json` event stream: what `codex exec --json > transcript.jsonl` writes, and with
 * `--ephemeral` the only record of the run. Each item is reported by `item.started`, maybe
 * `item.updated`, and `item.completed` with one id. Every report counts: a call that any line reports is
 * a call, and a later report under the same id (another type, a message) can add to it but never takes it
 * away. Item ids start again at `item_0` in every run, and each run starts with `thread.started`, so they
 * are unique within one run only. A resumed run (`codex exec resume`) starts again under the same thread
 * id, so a run is told apart by its thread id and its first item: a call's id is
 * `<thread id>:<fingerprint of the run's first item report>:<item id>`. The same run imported twice (in
 * one file or two, whole or cut short, or with more lines at its end) is one run, its calls counted once;
 * a resumed run starts with an item of its own, so two runs under one thread id are two, both counted.
 *
 * A line of the file that is not an exec event (a line of another format, a bare value) is not read and
 * is counted as such, so the audit says the transcript is incomplete.
 */
function codexExec(ctx: Ctx, lines: unknown[], texts: string[]): ParsedTranscript {
  interface Run {
    thread?: string;
    /** The text of the run's first item report: what tells a resumed run from a copy of this one. */
    first?: string;
  }
  const runs: Run[] = [{}];
  let started = false;
  const order: string[] = [];
  const reports = new Map<string, { run: number; id?: string; items: Record<string, unknown>[] }>();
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
        typeof line.thread_id === 'string' && line.thread_id !== '' ? line.thread_id : undefined;
      // The stream's first line starts its first run; any later one starts another.
      if (!started && order.length === 0) (runs[0] as Run).thread = id;
      else runs.push(id ? { thread: id } : {});
      started = true;
      continue;
    }
    started = true;
    if (!line.type.startsWith('item.')) continue;
    if (!isRecord(line.item)) {
      unread++;
      continue;
    }
    const item = line.item;
    const run = runs.length - 1;
    const current = runs[run] as Run;
    if (current.first === undefined) current.first = text;
    const itemId = typeof item.id === 'string' && item.id !== '' ? item.id : undefined;
    const key = itemId !== undefined ? `${run}:${itemId}` : `none:${anonymous++}`;
    const seen = reports.get(key);
    if (seen) seen.items.push(item);
    else {
      order.push(key);
      reports.set(key, { run, ...(itemId !== undefined ? { id: itemId } : {}), items: [item] });
    }
  }
  const fingerprints = runs.map((r) =>
    createHash('sha256')
      .update(r.first ?? '')
      .digest('hex')
      .slice(0, 16),
  );
  const calls: TranscriptCall[] = [];
  const reasoning: string[] = [];
  for (const key of order) {
    const {
      run,
      id: itemId,
      items,
    } = reports.get(key) as {
      run: number;
      id?: string;
      items: Record<string, unknown>[];
    };
    const thread = runs[run]?.thread;
    const base =
      thread && itemId !== undefined
        ? `${thread.slice(0, 100)}:${fingerprints[run] as string}:${itemId}`
        : undefined;
    // Each type the item was reported as, with its last report of that type.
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
        calls.push(
          call(
            ctx,
            server ? `${server}__${tool}` : tool,
            parseArgs(item.arguments),
            server,
            false,
            id,
          ),
        );
      } else if (EXEC_TEXT_ITEMS.has(type)) {
        if (typeof item.text === 'string') reasoning.push(item.text);
      } else if (!EXEC_HARMLESS_ITEMS.has(type))
        calls.push(call(ctx, type, execOutsideArgs(type, item), undefined, true, id));
    }
  }
  const r = joinText(reasoning);
  return { harness: 'codex_cli', calls, skipped_lines: unread, ...(r ? { reasoning: r } : {}) };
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
  const calls: TranscriptCall[] = [];
  for (const [i, c] of list.entries()) {
    if (!isRecord(c) || typeof c.tool !== 'string' || c.tool === '')
      throw new ToolFailure('invalid_arguments', `call ${i + 1} of the list has no "tool" name.`);
    calls.push(call(ctx, c.tool, c.args, typeof c.server === 'string' ? c.server : undefined));
  }
  const r =
    isRecord(value) && typeof value.reasoning === 'string'
      ? joinText(value.reasoning.split(/\n\s*\n/))
      : undefined;
  return { harness: 'plain', calls, skipped_lines: 0, ...(r ? { reasoning: r } : {}) };
}

/**
 * Reads a transcript in any of the four formats, or says plainly that it is
 * none of them (or more than one). Anything shaped like a seat code, or one or
 * two characters from that shape (redactNearSeatCodes), in the arguments, the
 * names or the reasoning, comes back redacted; nothing else is scrubbed (what
 * the seat with the brief thought about its brief is data the operator wants).
 */
export function parseTranscript(text: string, opts: TranscriptOptions = {}): ParsedTranscript {
  return redactNearSeatCodesIn(parseTranscriptUnredacted(text, opts));
}

/** parseTranscript before anything is redacted: for the import's own checks of the codes sent, never stored. */
export function parseTranscriptUnredacted(
  text: string,
  opts: TranscriptOptions = {},
): ParsedTranscript {
  return parseAny({ mcpServer: opts.mcpServer ?? DEFAULT_MCP_SERVER }, text);
}

const FORMAT_EXEC = 'the codex exec event stream';
const FORMAT_CODEX = 'a Codex CLI rollout';
const FORMAT_CLAUDE = 'a Claude Code session';

/** The transcript format one JSONL line belongs to, or undefined for a line any of them may hold or none does. */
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
  return undefined;
}

function parseAny(ctx: Ctx, text: string): ParsedTranscript {
  const trimmed = text.trim();
  if (trimmed === '') throw new ToolFailure('invalid_arguments', 'The transcript file is empty.');
  // A single JSON document: the plain list.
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
    // Which formats the lines are in. A file holds one: two transcripts of different harnesses put in one
    // file would otherwise be read as one of them, with the other's lines (and calls) passed over.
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
    if (format === FORMAT_CODEX) return counted(codexCli(ctx, lines));
    if (format === FORMAT_CLAUDE) return counted(claudeCode(ctx, lines));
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
