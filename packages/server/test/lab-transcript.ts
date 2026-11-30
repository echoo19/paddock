/**
 * A Claude Code transcript of a lab agent, as the harness writes one: its prompt (with its lab code),
 * reasoning before each call, and its calls with the call ids their results carried.
 */
export function labTranscript(
  code: string,
  calls: { tool: string; args: Record<string, unknown>; call_id: string }[],
): string {
  const lines: unknown[] = [];
  let parent: string | null = null;
  let n = 0;
  const at = (k: number) => new Date(Date.UTC(2026, 10, 30, 10, 0, k)).toISOString();
  const push = (v: Record<string, unknown>) => {
    const uuid = `x${++n}`;
    lines.push({
      parentUuid: parent,
      isSidechain: false,
      sessionId: 'lab-1',
      uuid,
      timestamp: at(n),
      ...v,
    });
    parent = uuid;
  };
  push({
    type: 'user',
    message: {
      role: 'user',
      content: `You are an engineer in the driver lab... lab code: ${code}`,
    },
  });
  calls.forEach((c, i) => {
    push({
      type: 'assistant',
      message: {
        id: `msg_${i}`,
        type: 'message',
        role: 'assistant',
        model: 'claude-model',
        content: [
          {
            type: 'thinking',
            thinking: `Step ${i + 1}: I will call ${c.tool} next.`,
            signature: 's',
          },
          { type: 'tool_use', id: `toolu_${i}`, name: `mcp__gt3__${c.tool}`, input: c.args },
        ],
        stop_reason: 'tool_use',
        usage: { input_tokens: 10, output_tokens: 5 },
      },
    });
    const text = JSON.stringify({ call_id: c.call_id });
    push({
      type: 'user',
      message: {
        role: 'user',
        content: [
          { tool_use_id: `toolu_${i}`, type: 'tool_result', content: [{ type: 'text', text }] },
        ],
      },
      toolUseResult: [{ type: 'text', text }],
    });
  });
  return `${lines.map((l) => JSON.stringify(l)).join('\n')}\n`;
}
