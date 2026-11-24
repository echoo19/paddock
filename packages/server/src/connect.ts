/**
 * The one place that builds the lines for connecting an agent harness to
 * Paddock. GET /api/connect, `paddock start`, and the web UI all show these.
 * Syntax checked against `claude mcp add --help` and `codex mcp add --help`.
 */
import type { ConnectInfo } from '@paddock/shared';
import { DEFAULT_PORT } from './config.js';

export interface ConnectOptions {
  /** The server origin, e.g. http://127.0.0.1:4700. */
  origin: string;
  port: number;
  dataDir: string;
  /** argv that runs the paddock CLI, e.g. [node, /abs/packages/cli/dist/bin.js]. */
  cliCommand: string[];
}

/** POSIX shell quoting for one argument. */
export function shellQuote(arg: string): string {
  return /^[\w@%+=:,./-]+$/u.test(arg) ? arg : `'${arg.replace(/'/g, `'\\''`)}'`;
}

export function connectInfo(o: ConnectOptions, includeStdio: boolean): ConnectInfo {
  const mcpUrl = `${o.origin}/mcp`;
  const info: ConnectInfo = {
    mcp_url: mcpUrl,
    claude_code: { http: `claude mcp add --transport http paddock ${mcpUrl}` },
    codex: { http: `codex mcp add paddock --url ${mcpUrl}` },
  };
  if (includeStdio) {
    const args = [...o.cliCommand, 'mcp', '--data-dir', o.dataDir];
    if (o.port !== DEFAULT_PORT) args.push('--port', String(o.port));
    const command = args.map(shellQuote).join(' ');
    info.claude_code.stdio = `claude mcp add paddock -- ${command}`;
    info.codex.stdio = `codex mcp add paddock -- ${command}`;
  } else {
    info.stdio_note =
      'The stdio lines name local paths and are shown to the signed-in operator only.';
  }
  return info;
}

/** The connect lines as `paddock start` prints them. */
export function formatConnect(info: ConnectInfo): string {
  let out =
    `Connect an agent over HTTP:\n` +
    `  Claude Code:  ${info.claude_code.http}\n` +
    `  Codex:        ${info.codex.http}\n`;
  if (info.claude_code.stdio && info.codex.stdio) {
    out +=
      `Or over stdio (starts Paddock if it is not running):\n` +
      `  Claude Code:  ${info.claude_code.stdio}\n` +
      `  Codex:        ${info.codex.stdio}\n`;
  }
  return out;
}
