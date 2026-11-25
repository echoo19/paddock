/**
 * MCP front end. One tool list (TOOL_DEFINITIONS from @paddock/shared) and one
 * call path (callTool), served over stdio and Streamable HTTP. Tool inputs are
 * advertised as JSON Schema and checked by the tools themselves, so a malformed
 * call still reaches the session log and gets a specific error.
 */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  type CallToolResult,
} from '@modelcontextprotocol/sdk/types.js';
import { TOOL_DEFINITIONS, type ToolError } from '@paddock/shared';
import type { Paddock } from './paddock.js';
import { PADDOCK_VERSION } from './paddock.js';
import { longRequest, type LongResponse } from './client.js';
import { callTool, type ToolOutcome } from './tools.js';
import { errorMessage, isRecord } from './util.js';

/** Runs one tool call somewhere: in this process, or on a running server. */
export type ToolCaller = (name: string, args: unknown) => Promise<ToolOutcome>;

export function inProcessToolCaller(p: Paddock): ToolCaller {
  return (name, args) => callTool(p, name, args);
}

/**
 * Forwards tool calls to a running Paddock server's POST /api/tools/:tool. The
 * local stdio proxy passes the operator token, which the server accepts in
 * place of an agent key.
 */
export function httpToolCaller(baseUrl: string, token?: string): ToolCaller {
  return async (name, args) => {
    let res: LongResponse;
    try {
      // A tool call can wait on a long simulation; see longRequest.
      res = await longRequest(`${baseUrl}/api/tools/${encodeURIComponent(name)}`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(token ? { authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify(args ?? {}),
      });
    } catch (err) {
      return {
        ok: false,
        error: {
          code: 'internal',
          message: `The Paddock server at ${baseUrl} is unreachable: ${errorMessage(err)}`,
        },
      };
    }
    const body = res.json;
    if (res.status >= 200 && res.status < 300) return { ok: true, result: body };
    if (isRecord(body) && isRecord(body.error))
      return { ok: false, error: body.error as unknown as ToolError };
    return {
      ok: false,
      error: { code: 'internal', message: `The Paddock server answered HTTP ${res.status}.` },
    };
  };
}

export const MCP_INSTRUCTIONS =
  'Paddock is a 2D racing arena. You design a car as a JSON document; a standard driver drives it. ' +
  'Start with begin_session (declare model, harness, and mode), then get_rules and list_tracks. ' +
  'Iterate with validate_design (free) and run_test (uses test budget in benchmark mode). ' +
  'Finish with submit_entry, which freezes one design with your name and design notes.';

function toCallToolResult(outcome: ToolOutcome): CallToolResult {
  if (outcome.ok) {
    const structured = isRecord(outcome.result) ? outcome.result : { result: outcome.result };
    return {
      content: [{ type: 'text', text: JSON.stringify(outcome.result) }],
      structuredContent: structured,
    };
  }
  const body = { error: outcome.error };
  return {
    isError: true,
    content: [{ type: 'text', text: JSON.stringify(body) }],
    structuredContent: body,
  };
}

/** A new MCP server bound to `call`. Each transport connection needs its own. */
export function createMcpServer(call: ToolCaller): McpServer {
  const mcp = new McpServer(
    { name: 'paddock', title: 'Paddock', version: PADDOCK_VERSION },
    { capabilities: { tools: {} }, instructions: MCP_INSTRUCTIONS },
  );
  mcp.server.setRequestHandler(ListToolsRequestSchema, () => ({
    tools: TOOL_DEFINITIONS.map((t) => ({
      name: t.name,
      title: t.title,
      description: t.description,
      inputSchema: t.inputSchema,
    })),
  }));
  mcp.server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const outcome = await call(request.params.name, request.params.arguments ?? {});
    return toCallToolResult(outcome);
  });
  return mcp;
}

/** Serves MCP over this process's stdin and stdout until stdin closes. */
export async function runStdioMcp(call: ToolCaller): Promise<void> {
  const mcp = createMcpServer(call);
  const transport = new StdioServerTransport();
  const closed = new Promise<void>((resolve) => {
    transport.onclose = () => resolve();
    process.stdin.once('end', () => resolve());
  });
  await mcp.connect(transport);
  await closed;
  await mcp.close();
}
