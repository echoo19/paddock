// One tool list and one call path, served over stdio and Streamable HTTP. Tools check their own
// inputs, so a malformed call still reaches the session log with a specific error.
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  type CallToolResult,
} from '@modelcontextprotocol/sdk/types.js';
import { TOOL_DEFINITIONS, type ToolDefinition, type ToolError } from '@gt3/shared';
import type { Gt3 } from './gt3.js';
import { GT3_VERSION } from './gt3.js';
import { longRequest, type LongResponse } from './client.js';
import { callTool, type ToolOutcome } from './tools.js';
import { toolsFor } from './team.js';
import { errorMessage, isRecord } from './util.js';

export type ToolCaller = (name: string, args: unknown, boundSeat?: string) => Promise<ToolOutcome>;

/** `address` is the caller's network address; wrong seat codes are counted per address. */
export function inProcessToolCaller(p: Gt3, address?: string): ToolCaller {
  return (name, args, boundSeat) =>
    callTool(p, name, args, {
      ...(boundSeat ? { boundSeat } : {}),
      ...(address !== undefined ? { address } : {}),
    });
}

export type ToolLister = (seatCode?: string) => Promise<readonly ToolDefinition[]>;

export function inProcessToolLister(p: Gt3): ToolLister {
  return (seatCode) => Promise.resolve(toolsFor(p, seatCode));
}

/** Reads GET /api/tools, so a stdio proxy advertises exactly what /mcp does. */
export function httpToolLister(baseUrl: string, token?: string): ToolLister {
  return async (seatCode) => {
    try {
      const res = await fetch(`${baseUrl}/api/tools`, {
        headers: {
          ...(token ? { authorization: `Bearer ${token}` } : {}),
          ...(seatCode ? { 'x-gt3-seat': seatCode } : {}),
        },
      });
      if (res.ok) {
        const body = (await res.json()) as unknown;
        if (Array.isArray(body)) return body as ToolDefinition[];
      }
    } catch {
      // Unreachable: fall through to the default wording; the calls themselves will report it.
    }
    return TOOL_DEFINITIONS;
  };
}

/** The stdio proxy passes the operator token, which the server accepts in place of an agent key. */
export function httpToolCaller(baseUrl: string, token?: string): ToolCaller {
  return async (name, args, boundSeat) => {
    let res: LongResponse;
    try {
      // A tool call can wait on a long simulation; see longRequest.
      res = await longRequest(`${baseUrl}/api/tools/${encodeURIComponent(name)}`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(token ? { authorization: `Bearer ${token}` } : {}),
          ...(boundSeat ? { 'x-gt3-seat': boundSeat } : {}),
        },
        body: JSON.stringify(args ?? {}),
      });
    } catch (err) {
      return {
        ok: false,
        error: {
          code: 'internal',
          message: `The Project: GT3 server at ${baseUrl} is unreachable: ${errorMessage(err)}`,
        },
      };
    }
    const body = res.json;
    if (res.status >= 200 && res.status < 300) return { ok: true, result: body };
    if (isRecord(body) && isRecord(body.error))
      return { ok: false, error: body.error as unknown as ToolError };
    return {
      ok: false,
      error: { code: 'internal', message: `The Project: GT3 server answered HTTP ${res.status}.` },
    };
  };
}

export const MCP_INSTRUCTIONS =
  'Project: GT3 is a 2D racing arena. You design a car as a JSON document; a standard driver drives it. ' +
  'Start with begin_session (declare model, harness, and mode), then get_rules and get_briefing. ' +
  'Iterate with validate_design (free) and run_test (uses test budget in study mode), keeping a build log. ' +
  'Finish with submit_entry, which freezes one design with your name and design notes. ' +
  'If you were given a seat code for a team, call join_team with it instead and follow your prompt; with a ' +
  'driver code, join_drive; with a lab code, join_lab.';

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

/** Each transport connection needs its own server. */
export function createMcpServer(call: ToolCaller, list: ToolLister): McpServer {
  const mcp = new McpServer(
    { name: 'gt3', title: 'Project: GT3', version: GT3_VERSION },
    { capabilities: { tools: { listChanged: true } }, instructions: MCP_INSTRUCTIONS },
  );
  // A connection remembers the seat, driver or lab code it joined with and fills it in later.
  let seatCode: string | undefined;
  let driverCode: string | undefined;
  let labCode: string | undefined;
  mcp.server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: (await list(seatCode ?? driverCode ?? labCode)).map((t) => ({
      name: t.name,
      title: t.title,
      description: t.description,
      inputSchema: t.inputSchema,
    })),
  }));
  mcp.server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const name = request.params.name;
    let args: unknown = request.params.arguments ?? {};
    // A connection that joined a team calls only team tools, even after the session closes. Anything
    // else goes out with its seat code, so the server refuses it and logs it against the seat.
    if (seatCode && isRecord(args) && args.seat_code === undefined)
      args = { ...args, seat_code: seatCode };
    else if (seatCode && !isRecord(args)) args = { seat_code: seatCode };
    else if (driverCode && isRecord(args) && args.driver_code === undefined)
      args = { ...args, driver_code: driverCode };
    else if (driverCode && !isRecord(args)) args = { driver_code: driverCode };
    else if (labCode && isRecord(args) && args.lab_code === undefined)
      args = { ...args, lab_code: labCode };
    else if (labCode && !isRecord(args)) args = { lab_code: labCode };
    const outcome = await call(name, args, seatCode ?? driverCode ?? labCode);
    if (
      name === 'join_lab' &&
      outcome.ok &&
      !seatCode &&
      !driverCode &&
      isRecord(args) &&
      typeof args.lab_code === 'string'
    ) {
      const changed = labCode !== args.lab_code;
      labCode = args.lab_code;
      if (changed) void mcp.sendToolListChanged();
    }
    if (
      name === 'join_drive' &&
      outcome.ok &&
      !seatCode &&
      isRecord(args) &&
      typeof args.driver_code === 'string'
    ) {
      const changed = driverCode !== args.driver_code;
      driverCode = args.driver_code;
      if (changed) void mcp.sendToolListChanged();
    }
    if (
      name === 'join_team' &&
      outcome.ok &&
      isRecord(args) &&
      typeof args.seat_code === 'string'
    ) {
      const changed = seatCode !== args.seat_code;
      seatCode = args.seat_code;
      if (changed) void mcp.sendToolListChanged();
    }
    return toCallToolResult(outcome);
  });
  return mcp;
}

export async function runStdioMcp(
  call: ToolCaller,
  list: ToolLister,
  stop?: Promise<void>,
): Promise<void> {
  const mcp = createMcpServer(call, list);
  const transport = new StdioServerTransport();
  const closed = new Promise<void>((resolve) => {
    transport.onclose = () => resolve();
    process.stdin.once('end', () => resolve());
    void stop?.then(() => resolve());
  });
  await mcp.connect(transport);
  await closed;
  await mcp.close();
}
