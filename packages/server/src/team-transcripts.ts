/**
 * Harness transcripts attached to a seat with `paddock team import-transcript`
 * (ruling 15): the tool calls a seat's agent made, and its reasoning text
 * where the harness keeps it. Three formats are read:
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
 * - A plain JSON list of `{tool, args?}`, or `{calls: [...], reasoning?}`.
 *
 * A call is a Paddock tool when it went to the Paddock MCP server (`paddock`
 * unless the import names another) and names a Paddock tool. A format that
 * records no server name falls back to the tool name. Anything else (a shell,
 * a file read, a web fetch, a tool of another MCP server) is not.
 */
import { PRIVATE_BRIEF, TEAM_TOOL_NAMES, TOOL_NAMES } from '@paddock/shared';
import { ToolFailure } from './errors.js';
import { boundedForLog, isRecord, jsonDepth, redactSeatCodes } from './util.js';

export type TranscriptHarness = 'claude_code' | 'codex_cli' | 'plain';

export interface TranscriptCall {
  /** The name the harness recorded. */
  name: string;
  /** The MCP server the call went to, when the transcript says. */
  server?: string;
  /** The Paddock tool it is, if it is one. */
  paddock_tool?: string;
  args?: unknown;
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
  /** The name the seat's harness gave the Paddock MCP server (default `paddock`). */
  mcpServer?: string;
}

export const DEFAULT_MCP_SERVER = 'paddock';

const PADDOCK_TOOLS = new Set<string>([...TEAM_TOOL_NAMES, ...TOOL_NAMES]);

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
 * The Paddock tool a recorded call stands for, or undefined. A call is a
 * Paddock tool only when it went to the Paddock MCP server (by its name in
 * the seat's harness) and names a Paddock tool; `mcp__other__get_car` is not.
 * A call recorded with no server name falls back to the tool name.
 */
export function paddockToolOf(
  name: string,
  server?: string,
  mcpServer = DEFAULT_MCP_SERVER,
): string | undefined {
  const split = splitToolName(name);
  const srv = server ?? split.server;
  if (!PADDOCK_TOOLS.has(split.tool)) return undefined;
  return srv === undefined || srv === mcpServer ? split.tool : undefined;
}

interface Ctx {
  mcpServer: string;
}

/** Deepest arguments a stored transcript call keeps. */
const MAX_ARGS_DEPTH = 32;

/**
 * One recorded call. `outside` marks a call the harness ran itself (a server-side web fetch, a web
 * search): never a Paddock tool, whatever its name. Arguments are kept small (at most 2 KiB, like the
 * call log), never deeply nested.
 */
function call(
  ctx: Ctx,
  name: string,
  args?: unknown,
  server?: string,
  outside = false,
): TranscriptCall {
  const srv = server ?? splitToolName(name).server;
  const tool = outside ? undefined : paddockToolOf(name, srv, ctx.mcpServer);
  const kept =
    args === undefined
      ? undefined
      : jsonDepth(args, MAX_ARGS_DEPTH) > MAX_ARGS_DEPTH
        ? '(arguments nested too deeply to keep)'
        : boundedForLog(args);
  return {
    name: name.length > 200 ? `${name.slice(0, 199)}…` : name,
    ...(srv !== undefined ? { server: srv.slice(0, 200) } : {}),
    ...(tool ? { paddock_tool: tool } : {}),
    ...(kept !== undefined ? { args: kept } : {}),
  };
}

/** The JSON lines of a file; a line that does not parse is skipped and counted. */
function jsonLines(text: string): { lines: unknown[]; skipped: number } | undefined {
  const raw = text.split(/\r?\n/).filter((l) => l.trim() !== '');
  if (raw.length === 0) return undefined;
  const lines: unknown[] = [];
  let skipped = 0;
  for (const l of raw) {
    try {
      lines.push(JSON.parse(l));
    } catch {
      skipped++;
    }
  }
  return lines.length ? { lines, skipped } : undefined;
}

function parseArgs(text: unknown): unknown {
  if (typeof text !== 'string') return text;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

function joinText(parts: string[]): string | undefined {
  const t = parts.map((p) => p.trim()).filter(Boolean);
  return t.length ? t.join('\n\n') : undefined;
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
        calls.push(call(ctx, block.name, block.input));
      // A tool the API ran on the harness's behalf (web fetch, web search): a call, never Paddock's.
      else if (block.type === 'server_tool_use' && typeof block.name === 'string')
        calls.push(call(ctx, block.name, block.input, undefined, true));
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
  const calls = [
    ...found.map((f) => f.call),
    ...eventCalls.filter((_, i) => !repeated.has(i)).map((e) => e.call),
  ];
  if (reasoning.length === 0)
    for (const e of events)
      if (e.type === 'agent_reasoning' && typeof e.text === 'string') reasoning.push(e.text);
  const r = joinText(reasoning);
  return { harness: 'codex_cli', calls, skipped_lines: 0, ...(r ? { reasoning: r } : {}) };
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
  const r = isRecord(value) && typeof value.reasoning === 'string' ? value.reasoning.trim() : '';
  return { harness: 'plain', calls, skipped_lines: 0, ...(r ? { reasoning: r } : {}) };
}

/**
 * Reads a transcript in any of the three formats, or says plainly that it is
 * none of them. Anything shaped like a seat code, in the arguments, the names
 * or the reasoning, comes back redacted.
 */
export function parseTranscript(text: string, opts: TranscriptOptions = {}): ParsedTranscript {
  return withoutBrief(
    redactSeatCodes(parseAny({ mcpServer: opts.mcpServer ?? DEFAULT_MCP_SERVER }, text)),
  );
}

/** The private brief's text, paragraph by paragraph: never stored, wherever a transcript quotes it. */
const BRIEF_PARTS = PRIVATE_BRIEF.split(/\n\s*\n|\n/)
  .map((p) => p.trim())
  .filter((p) => p.length >= 20);

export function removeBrief(text: string): string {
  let out = text;
  for (const part of BRIEF_PARTS) out = out.split(part).join('(private brief removed)');
  return out;
}

function withoutBrief<T>(value: T): T {
  const fix = (v: unknown): unknown => {
    if (typeof v === 'string') return removeBrief(v);
    if (Array.isArray(v)) return v.map(fix);
    if (v !== null && typeof v === 'object')
      return Object.fromEntries(
        Object.entries(v as Record<string, unknown>).map(([k, x]) => [k, fix(x)]),
      );
    return v;
  };
  return fix(value) as T;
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
    const { lines, skipped } = read;
    const counted = (p: ParsedTranscript): ParsedTranscript => ({ ...p, skipped_lines: skipped });
    const records = lines.filter(isRecord);
    const codex = records.some(
      (l) =>
        (l.type === 'response_item' || l.type === 'session_meta' || l.type === 'event_msg') &&
        'payload' in l,
    );
    if (codex) return counted(codexCli(ctx, lines));
    const claude = records.some(
      (l) => (l.type === 'assistant' || l.type === 'user') && isRecord(l.message),
    );
    if (claude) return counted(claudeCode(ctx, lines));
    const bareCodex = records.some(
      (l) => l.type === 'function_call' || l.type === 'reasoning' || l.type === 'message',
    );
    if (bareCodex) return counted(codexCli(ctx, lines));
  }
  try {
    const p = plain(ctx, JSON.parse(trimmed) as unknown);
    if (p) return p;
  } catch (err) {
    if (err instanceof ToolFailure) throw err;
  }
  throw new ToolFailure(
    'invalid_arguments',
    'The file is not a transcript Paddock reads: a Claude Code session (JSONL), a Codex CLI rollout (JSONL), ' +
      'or a JSON list of {"tool", "args"?} (or {"calls": [...], "reasoning"?}).',
  );
}
