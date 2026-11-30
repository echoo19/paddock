/**
 * The one place that builds the lines for connecting an agent harness to
 * Project: GT3. GET /api/connect, `gt3 start`, and the web UI all show these.
 * Syntax checked against `claude mcp add --help` and `codex mcp add --help`.
 */
import type { ConnectInfo } from '@gt3/shared';
import { DEFAULT_PORT } from './config.js';

export interface ConnectOptions {
  /** The server origin, e.g. http://127.0.0.1:4700. */
  origin: string;
  port: number;
  dataDir: string;
  /** argv that runs the gt3 CLI, e.g. [node, /abs/packages/cli/dist/bin.js]. */
  cliCommand: string[];
  /** Agents need a key: the HTTP lines carry it from GT3_AGENT_KEY. */
  agentKey?: boolean;
  /** The shell the stdio lines are quoted for: Windows' (cmd or PowerShell) or POSIX. Default: this one's. */
  platform?: NodeJS.Platform;
}

/** The environment variable the connect lines read the agent key from. */
export const AGENT_KEY_ENV = 'GT3_AGENT_KEY';

/**
 * Quoting for one argument of a line to paste into a shell. POSIX: single quotes. Windows: double quotes,
 * which cmd and PowerShell both read as one argument (to cmd a single quote is no quote), so a path under
 * `C:\Program Files` stays one argument; a backslash is a plain character there.
 */
export function shellQuote(arg: string, platform: NodeJS.Platform = process.platform): string {
  if (platform === 'win32')
    return /^[\w@+=:,./\\-]+$/u.test(arg) ? arg : `"${arg.replace(/"/g, '\\"')}"`;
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
    claude_code: { http: `claude mcp add --transport http gt3 ${mcpUrl}${claudeKey}` },
    codex: { http: `codex mcp add gt3 --url ${mcpUrl}${codexKey}` },
  };
  if (o.agentKey) {
    info.agent_key = {
      env_var: AGENT_KEY_ENV,
      setup: `export ${AGENT_KEY_ENV}=<key from gt3 agent-key create>`,
    };
  }
  if (includeStdio) {
    const args = [...o.cliCommand, 'mcp', '--data-dir', o.dataDir];
    if (o.port !== DEFAULT_PORT) args.push('--port', String(o.port));
    const command = args.map((a) => shellQuote(a, o.platform)).join(' ');
    info.claude_code.stdio = `claude mcp add gt3 -- ${command}`;
    info.codex.stdio = `codex mcp add gt3 -- ${command}`;
  } else {
    info.stdio_note =
      'The stdio lines name local paths and are shown to the signed-in operator only.';
  }
  return info;
}

/** The connect lines as `gt3 start` prints them. */
export function formatConnect(info: ConnectInfo): string {
  let out = info.agent_key
    ? `Agents need a key here. Create one with \`gt3 agent-key create\`, then:\n` +
      `  ${info.agent_key.setup}\n`
    : '';
  out +=
    `Connect an agent over HTTP:\n` +
    `  Claude Code:  ${info.claude_code.http}\n` +
    `  Codex:        ${info.codex.http}\n`;
  if (info.claude_code.stdio && info.codex.stdio) {
    out +=
      `Or over stdio (starts Project: GT3 if it is not running):\n` +
      `  Claude Code:  ${info.claude_code.stdio}\n` +
      `  Codex:        ${info.codex.stdio}\n`;
  }
  return out;
}
