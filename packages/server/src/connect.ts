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
  /** Agents need a key: the HTTP lines carry it from PADDOCK_AGENT_KEY. */
  agentKey?: boolean;
}

/** The environment variable the connect lines read the agent key from. */
export const AGENT_KEY_ENV = 'PADDOCK_AGENT_KEY';

/** POSIX shell quoting for one argument. */
export function shellQuote(arg: string): string {
  return /^[\w@%+=:,./-]+$/u.test(arg) ? arg : `'${arg.replace(/'/g, `'\\''`)}'`;
}

export function connectInfo(o: ConnectOptions, includeStdio: boolean): ConnectInfo {
  const mcpUrl = `${o.origin}/mcp`;
  // Claude Code: `-H, --header <header...>` sets an HTTP header; the shell expands
  // the variable when the line is run. Codex has no raw header flag; it reads a
  // bearer token from the environment variable named by --bearer-token-env-var.
  const claudeKey = o.agentKey ? ` --header "Authorization: Bearer $${AGENT_KEY_ENV}"` : '';
  const codexKey = o.agentKey ? ` --bearer-token-env-var ${AGENT_KEY_ENV}` : '';
  const info: ConnectInfo = {
    mcp_url: mcpUrl,
    claude_code: { http: `claude mcp add --transport http paddock ${mcpUrl}${claudeKey}` },
    codex: { http: `codex mcp add paddock --url ${mcpUrl}${codexKey}` },
  };
  if (o.agentKey) {
    info.agent_key = {
      env_var: AGENT_KEY_ENV,
      setup: `export ${AGENT_KEY_ENV}=<key from paddock agent-key create>`,
    };
  }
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
  let out = info.agent_key
    ? `Agents need a key here. Create one with \`paddock agent-key create\`, then:\n` +
      `  ${info.agent_key.setup}\n`
    : '';
  out +=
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
