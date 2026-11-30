/**
 * Claude Code's stream-json output (`claude -p --output-format stream-json --verbose`), as the launcher in
 * scripts/real-agent.sh writes it: the run is the stream's `session_id`, the `system` `init` line names the
 * model, a hook event is a harness note, and the final `result` line's errors and permission denials are
 * harness errors.
 */
import { describe, expect, it } from 'vitest';
import { parseTranscript } from '../src/team-transcripts.js';

const SID = '3f1c9a52-7b1e-4c55-9d0e-2a6b8f0c1d23';
const line = (o: object): string => JSON.stringify(o);

function stream(result: object, extra: object[] = []): string {
  return [
    line({
      type: 'system',
      subtype: 'init',
      session_id: SID,
      model: 'claude-sample-1',
      tools: ['mcp__gt3__join_team'],
      mcp_servers: [{ name: 'gt3', status: 'connected' }],
    }),
    ...extra.map(line),
    line({
      type: 'assistant',
      session_id: SID,
      message: {
        id: 'msg_1',
        role: 'assistant',
        content: [
          { type: 'thinking', thinking: 'I should join first.' },
          { type: 'text', text: 'Joining.' },
          {
            type: 'tool_use',
            id: 'toolu_1',
            name: 'mcp__gt3__join_team',
            input: { seat_code: 'x' },
          },
        ],
        usage: { input_tokens: 10, output_tokens: 5 },
      },
    }),
    line({
      type: 'user',
      session_id: SID,
      message: {
        role: 'user',
        content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: '{"role":"aero"}' }],
      },
    }),
    line({ type: 'result', session_id: SID, ...result }),
  ].join('\n');
}

describe('a Claude Code stream-json transcript', () => {
  it('names its run by session_id and keeps the init model as the observed one', () => {
    const p = parseTranscript(stream({ subtype: 'success', is_error: false, result: 'Done.' }));
    expect(p.harness).toBe('claude_code');
    expect(p.runs).toHaveLength(1);
    expect(p.runs[0]).toMatchObject({ thread_id: SID, model: 'claude-sample-1' });
    expect(p.items.map((i) => i.kind)).toEqual(['reasoning', 'message', 'call']);
    // A clean result adds nothing, and its text (the final answer) is not kept.
    expect(JSON.stringify(p.items)).not.toContain('Done.');
  });

  it('turns a result in error and denied permissions into harness errors', () => {
    const p = parseTranscript(
      stream({
        subtype: 'error_max_turns',
        is_error: true,
        api_error_status: 529,
        permission_denials: [
          { tool_name: 'Bash', tool_use_id: 'toolu_9', tool_input: { command: 'ls' } },
          { tool_name: 'Bash', tool_use_id: 'toolu_10', tool_input: { command: 'cat x' } },
        ],
      }),
    );
    const errors = p.items.filter((i) => i.kind === 'harness_error').map((i) => i.text ?? '');
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain('error_max_turns');
    expect(errors[0]).toContain('529');
    expect(errors[0]).toContain('2 tool calls were denied permission (Bash)');
    // What the denied calls would have run is not kept.
    expect(errors[0]).not.toContain('cat x');
  });

  it('records a hook event as a harness note, by name only', () => {
    const p = parseTranscript(
      stream({ subtype: 'success', is_error: false }, [
        {
          type: 'system',
          subtype: 'hook_response',
          session_id: SID,
          hook_name: 'PreToolUse:Bash',
          output: 'SECRET HOOK OUTPUT',
        },
      ]),
    );
    const notes = p.items.filter((i) => i.kind === 'harness_error').map((i) => i.text ?? '');
    expect(notes).toHaveLength(1);
    expect(notes[0]).toContain('hook_response');
    expect(notes[0]).toContain('PreToolUse:Bash');
    expect(JSON.stringify(p)).not.toContain('SECRET HOOK OUTPUT');
  });

  it('keeps reading the session transcript format, whose runs are sessionId', () => {
    const text = [
      line({
        type: 'assistant',
        sessionId: 'sess-a',
        message: {
          id: 'm',
          role: 'assistant',
          model: 'claude-x',
          content: [{ type: 'text', text: 'Hi.' }],
        },
      }),
    ].join('\n');
    const p = parseTranscript(text);
    expect(p.runs[0]).toMatchObject({ thread_id: 'sess-a', model: 'claude-x' });
  });
});
