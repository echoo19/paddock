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
 *   arguments}`) and `agent_reasoning` (`text`) repeat the same calls and
 *   reasoning; they are used only when the file has no response items (older
 *   rollouts wrote bare response items, one per line, which are read too).
 * - A plain JSON list of `{tool, args?}`, or `{calls: [...], reasoning?}`.
 *
 * A call is a Paddock tool when its name, without an MCP server prefix, is a
 * Paddock tool name. Anything else (a shell, a file read, a web fetch) is not.
 */
import { TEAM_TOOL_NAMES, TOOL_NAMES } from '@paddock/shared';
import { ToolFailure } from './errors.js';
import { isRecord } from './util.js';

export type TranscriptHarness = 'claude_code' | 'codex_cli' | 'plain';

export interface TranscriptCall {
  /** The name the harness recorded. */
  name: string;
  /** The Paddock tool it is, if it is one. */
  paddock_tool?: string;
  args?: unknown;
}

export interface ParsedTranscript {
  harness: TranscriptHarness;
  calls: TranscriptCall[];
  /** The reasoning text, joined, or undefined when the transcript carries none. */
  reasoning?: string;
}

const PADDOCK_TOOLS = new Set<string>([...TEAM_TOOL_NAMES, ...TOOL_NAMES]);

/** The Paddock tool a recorded tool name stands for, or undefined. */
export function paddockToolOf(name: string): string | undefined {
  const bare = name.replace(/^mcp__[^_]+(?:_[^_]+)*?__/, '').replace(/^[A-Za-z0-9-]+__/, '');
  const last = bare.includes('.') ? (bare.split('.').pop() as string) : bare;
  return PADDOCK_TOOLS.has(last) ? last : undefined;
}

function call(name: string, args?: unknown): TranscriptCall {
  const tool = paddockToolOf(name);
  return { name, ...(tool ? { paddock_tool: tool } : {}), ...(args !== undefined ? { args } : {}) };
}

function jsonLines(text: string): unknown[] | undefined {
  const lines = text.split(/\r?\n/).filter((l) => l.trim() !== '');
  if (lines.length === 0) return undefined;
  const out: unknown[] = [];
  for (const l of lines) {
    try {
      out.push(JSON.parse(l));
    } catch {
      return undefined;
    }
  }
  return out;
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

function claudeCode(lines: unknown[]): ParsedTranscript {
  const calls: TranscriptCall[] = [];
  const reasoning: string[] = [];
  for (const line of lines) {
    if (!isRecord(line) || line.type !== 'assistant' || !isRecord(line.message)) continue;
    const content = line.message.content;
    if (!Array.isArray(content)) continue;
    for (const block of content) {
      if (!isRecord(block)) continue;
      if (block.type === 'tool_use' && typeof block.name === 'string')
        calls.push(call(block.name, block.input));
      else if (block.type === 'thinking' && typeof block.thinking === 'string')
        reasoning.push(block.thinking);
    }
  }
  const r = joinText(reasoning);
  return { harness: 'claude_code', calls, ...(r ? { reasoning: r } : {}) };
}

function codexCli(lines: unknown[]): ParsedTranscript {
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
      ].includes(line.type)
    )
      items.push(line); // an older rollout: bare response items
  }
  const calls: TranscriptCall[] = [];
  const reasoning: string[] = [];
  for (const it of items) {
    if (it.type === 'function_call' && typeof it.name === 'string')
      calls.push(call(it.name, parseArgs(it.arguments)));
    else if (it.type === 'custom_tool_call' && typeof it.name === 'string')
      calls.push(call(it.name, it.input));
    else if (it.type === 'local_shell_call')
      calls.push(call('local_shell', isRecord(it.action) ? it.action : undefined));
    else if (it.type === 'reasoning') {
      for (const s of Array.isArray(it.summary) ? it.summary : [])
        if (isRecord(s) && typeof s.text === 'string') reasoning.push(s.text);
      for (const s of Array.isArray(it.content) ? it.content : [])
        if (isRecord(s) && typeof s.text === 'string') reasoning.push(s.text);
    }
  }
  if (calls.length === 0)
    for (const e of events)
      if (e.type === 'mcp_tool_call_begin' && isRecord(e.invocation)) {
        const inv = e.invocation;
        const server = typeof inv.server === 'string' ? inv.server : 'mcp';
        const name = `${server}__${typeof inv.tool === 'string' ? inv.tool : ''}`;
        calls.push(call(name, inv.arguments));
      }
  if (reasoning.length === 0)
    for (const e of events)
      if (e.type === 'agent_reasoning' && typeof e.text === 'string') reasoning.push(e.text);
  const r = joinText(reasoning);
  return { harness: 'codex_cli', calls, ...(r ? { reasoning: r } : {}) };
}

function plain(value: unknown): ParsedTranscript | undefined {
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
    calls.push(call(c.tool, c.args));
  }
  const r = isRecord(value) && typeof value.reasoning === 'string' ? value.reasoning.trim() : '';
  return { harness: 'plain', calls, ...(r ? { reasoning: r } : {}) };
}

/** Reads a transcript in any of the three formats, or says plainly that it is none of them. */
export function parseTranscript(text: string): ParsedTranscript {
  const trimmed = text.trim();
  if (trimmed === '') throw new ToolFailure('invalid_arguments', 'The transcript file is empty.');
  // A single JSON document: the plain list.
  if (trimmed.startsWith('[') || (trimmed.startsWith('{') && !trimmed.includes('\n'))) {
    try {
      const doc = JSON.parse(trimmed) as unknown;
      const p = plain(doc);
      if (p) return p;
    } catch (err) {
      if (err instanceof ToolFailure) throw err;
    }
  }
  const lines = jsonLines(trimmed);
  if (lines) {
    const records = lines.filter(isRecord);
    const codex = records.some(
      (l) =>
        (l.type === 'response_item' || l.type === 'session_meta' || l.type === 'event_msg') &&
        'payload' in l,
    );
    if (codex) return codexCli(lines);
    const claude = records.some(
      (l) => (l.type === 'assistant' || l.type === 'user') && isRecord(l.message),
    );
    if (claude) return claudeCode(lines);
    const bareCodex = records.some(
      (l) => l.type === 'function_call' || l.type === 'reasoning' || l.type === 'message',
    );
    if (bareCodex) return codexCli(lines);
  }
  try {
    const p = plain(JSON.parse(trimmed) as unknown);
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
