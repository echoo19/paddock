import { describe, expect, it } from 'vitest';
import { connectInfo, formatConnect, shellQuote } from '../src/connect.js';

describe('connect lines', () => {
  it('quotes paths for a POSIX shell only when needed', () => {
    expect(shellQuote('/usr/local/bin/node', 'linux')).toBe('/usr/local/bin/node');
    expect(shellQuote('/Users/me/My Racing/data', 'darwin')).toBe("'/Users/me/My Racing/data'");
    expect(shellQuote("it's", 'linux')).toBe("'it'\\''s'");
  });

  it('quotes paths for cmd and PowerShell on Windows, where a single quote is no quote', () => {
    expect(shellQuote('C:\\Users\\me\\data', 'win32')).toBe('C:\\Users\\me\\data');
    expect(shellQuote('C:\\Program Files\\nodejs\\node.exe', 'win32')).toBe(
      '"C:\\Program Files\\nodejs\\node.exe"',
    );
    const info = connectInfo(
      {
        origin: 'http://127.0.0.1:4700',
        port: 4701,
        dataDir: 'C:\\My Data',
        cliCommand: ['C:\\Program Files\\nodejs\\node.exe', 'C:\\gt3\\bin.js'],
        platform: 'win32',
      },
      true,
    );
    expect(info.claude_code.stdio).toBe(
      'claude mcp add gt3 -- "C:\\Program Files\\nodejs\\node.exe" C:\\gt3\\bin.js mcp --data-dir "C:\\My Data" --port 4701',
    );
  });

  it('builds the Claude Code and Codex lines in the syntax their CLIs document', () => {
    const info = connectInfo(
      {
        origin: 'http://127.0.0.1:4700',
        port: 4700,
        dataDir: '/d/My Data',
        cliCommand: ['/n/node', '/p/bin.js'],
        platform: 'linux',
      },
      true,
    );
    // claude mcp add [options] <name> <commandOrUrl> [args...]; -t http for URLs, stdio after --.
    expect(info.claude_code).toEqual({
      http: 'claude mcp add --transport http gt3 http://127.0.0.1:4700/mcp',
      stdio: "claude mcp add gt3 -- /n/node /p/bin.js mcp --data-dir '/d/My Data'",
    });
    // codex mcp add <NAME> (--url <URL> | -- <COMMAND>...)
    expect(info.codex).toEqual({
      http: 'codex mcp add gt3 --url http://127.0.0.1:4700/mcp',
      stdio: "codex mcp add gt3 -- /n/node /p/bin.js mcp --data-dir '/d/My Data'",
    });
    const text = formatConnect(info);
    for (const line of [
      info.claude_code.http,
      info.codex.http,
      info.claude_code.stdio,
      info.codex.stdio,
    ]) {
      expect(text).toContain(line as string);
    }
    const anon = connectInfo(
      { origin: 'http://127.0.0.1:5000', port: 5000, dataDir: '/d', cliCommand: ['x'] },
      false,
    );
    expect(anon.claude_code.stdio).toBeUndefined();
    expect(formatConnect(anon)).not.toContain('stdio');
  });
});
