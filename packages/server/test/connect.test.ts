import { describe, expect, it } from 'vitest';
import { connectInfo, formatConnect, shellQuote } from '../src/connect.js';

describe('connect lines', () => {
  it('quotes paths for a POSIX shell only when needed', () => {
    expect(shellQuote('/usr/local/bin/node')).toBe('/usr/local/bin/node');
    expect(shellQuote('/Users/me/My Paddock/data')).toBe("'/Users/me/My Paddock/data'");
    expect(shellQuote("it's")).toBe("'it'\\''s'");
  });

  it('builds the Claude Code and Codex lines in the syntax their CLIs document', () => {
    const info = connectInfo(
      {
        origin: 'http://127.0.0.1:4700',
        port: 4700,
        dataDir: '/d/My Data',
        cliCommand: ['/n/node', '/p/bin.js'],
      },
      true,
    );
    // claude mcp add [options] <name> <commandOrUrl> [args...]; -t http for URLs, stdio after --.
    expect(info.claude_code).toEqual({
      http: 'claude mcp add --transport http paddock http://127.0.0.1:4700/mcp',
      stdio: "claude mcp add paddock -- /n/node /p/bin.js mcp --data-dir '/d/My Data'",
    });
    // codex mcp add <NAME> (--url <URL> | -- <COMMAND>...)
    expect(info.codex).toEqual({
      http: 'codex mcp add paddock --url http://127.0.0.1:4700/mcp',
      stdio: "codex mcp add paddock -- /n/node /p/bin.js mcp --data-dir '/d/My Data'",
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
