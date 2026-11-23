/**
 * One process, one port: REST under /api, the tools at /api/tools/:tool,
 * WebSocket events at /ws, MCP Streamable HTTP at /mcp, and the built web UI
 * at /. Bound to localhost only.
 */
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import {
  PADDOCK_STANDARD_V1,
  TOOL_DEFINITIONS,
  TOOL_ERROR_STATUS,
  schemas,
  type ApiErrorBody,
  type HealthResponse,
  type RulesResponse,
  type ToolError,
  type WsEvent,
} from '@paddock/shared';
import { createReadStream, existsSync, statSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { extname, join, normalize, resolve, sep } from 'node:path';
import { WebSocketServer, type WebSocket } from 'ws';
import { DEFAULT_HOST, DEFAULT_PORT } from './config.js';
import { ToolFailure, toToolError } from './errors.js';
import { createMcpServer, inProcessToolCaller } from './mcp.js';
import { PADDOCK_VERSION, type Paddock } from './paddock.js';
import { getSessionDetail, getTestRunDetail, getTestRunRow, listSessions } from './sessions.js';
import { callTool } from './tools.js';
import { errorMessage, isRecord } from './util.js';

export interface StartServerOptions {
  paddock: Paddock;
  /** Default 4700. 0 picks a free port. */
  port?: number;
  host?: string;
  /** Directory of the built web UI, or null to serve none. */
  webDistDir?: string | null;
  /** Compute missing time trials in the background after start and after new entries. Default true. */
  warm?: boolean;
}

export interface RunningServer {
  url: string;
  port: number;
  host: string;
  server: Server;
  close(): Promise<void>;
}

const MAX_BODY_BYTES = 16 * 1024 * 1024;
const ALLOWED_HOSTNAMES = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

type Params = Record<string, string>;
type RouteHandler = (ctx: RequestContext) => Promise<void> | void;

interface RequestContext {
  req: IncomingMessage;
  res: ServerResponse;
  url: URL;
  params: Params;
  body: () => Promise<unknown>;
}

interface Route {
  method: string;
  pattern: RegExp;
  keys: string[];
  handler: RouteHandler;
}

class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly error: ToolError,
  ) {
    super(error.message);
  }
}

function compile(path: string): { pattern: RegExp; keys: string[] } {
  const keys: string[] = [];
  const source = path
    .split('/')
    .map((part) => {
      if (part.startsWith(':')) {
        keys.push(part.slice(1));
        return '([^/]+)';
      }
      return part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    })
    .join('/');
  return { pattern: new RegExp(`^${source}/?$`), keys };
}

function sendJson(res: ServerResponse, status: number, value: unknown): void {
  const body = JSON.stringify(value);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
  });
  res.end(body);
}

function sendError(res: ServerResponse, error: ToolError, status?: number): void {
  const body: ApiErrorBody = { error };
  sendJson(res, status ?? TOOL_ERROR_STATUS[error.code], body);
}

function readBody(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolveBody, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(
          new HttpError(413, {
            code: 'invalid_arguments',
            message: `Request body is over ${MAX_BODY_BYTES} bytes.`,
          }),
        );
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8');
      if (text.trim() === '') return resolveBody(undefined);
      try {
        resolveBody(JSON.parse(text));
      } catch {
        reject(
          new HttpError(400, {
            code: 'invalid_arguments',
            message: 'The request body is not valid JSON.',
          }),
        );
      }
    });
    req.on('error', reject);
  });
}

/** Sends a stored .json.gz file, compressed if the client accepts gzip. */
function sendJsonGzFile(req: IncomingMessage, res: ServerResponse, path: string): void {
  const acceptsGzip = /\bgzip\b/.test(String(req.headers['accept-encoding'] ?? ''));
  if (acceptsGzip) {
    res.writeHead(200, {
      'content-type': 'application/json; charset=utf-8',
      'content-encoding': 'gzip',
      'content-length': statSync(path).size,
      'cache-control': 'no-store',
      vary: 'accept-encoding',
    });
    createReadStream(path).pipe(res);
    return;
  }
  // Decompress for clients that do not accept gzip.
  void import('node:zlib').then(({ createGunzip }) => {
    res.writeHead(200, {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      vary: 'accept-encoding',
    });
    createReadStream(path).pipe(createGunzip()).pipe(res);
  });
}

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.wasm': 'application/wasm',
  '.map': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
};

function serveStatic(webDir: string, url: URL, res: ServerResponse): boolean {
  const root = resolve(webDir);
  let pathname: string;
  try {
    pathname = decodeURIComponent(url.pathname);
  } catch {
    return false;
  }
  const candidate = resolve(join(root, normalize(pathname)));
  if (candidate !== root && !candidate.startsWith(root + sep)) return false;
  let file = candidate;
  if (!existsSync(file) || statSync(file).isDirectory()) {
    const indexInDir = join(file, 'index.html');
    if (existsSync(file) && existsSync(indexInDir)) file = indexInDir;
    else if (extname(pathname) === '')
      file = join(root, 'index.html'); // SPA fallback
    else return false;
  }
  if (!existsSync(file)) return false;
  res.writeHead(200, {
    'content-type': MIME[extname(file)] ?? 'application/octet-stream',
    'content-length': statSync(file).size,
  });
  createReadStream(file).pipe(res);
  return true;
}

function hostAllowed(req: IncomingMessage): boolean {
  const host = req.headers.host;
  if (!host) return false;
  const hostname = host.startsWith('[') ? host.slice(0, host.indexOf(']') + 1) : host.split(':')[0];
  return ALLOWED_HOSTNAMES.has((hostname ?? '').toLowerCase());
}

/**
 * Browsers send Origin on cross-site requests. Only pages served from
 * localhost may call Paddock, so a web page elsewhere cannot drive the API
 * (CSRF) or the MCP endpoint. Requests without Origin (CLIs, agents) pass.
 */
function originAllowed(req: IncomingMessage): boolean {
  const origin = req.headers.origin;
  if (origin === undefined) return true;
  try {
    return ALLOWED_HOSTNAMES.has(new URL(origin).hostname.toLowerCase());
  } catch {
    return false;
  }
}

function queryFlag(url: URL, name: string): boolean {
  const v = url.searchParams.get(name);
  return v === '1' || v === 'true';
}

function buildRoutes(p: Paddock): Route[] {
  const routes: Route[] = [];
  const add = (method: string, path: string, handler: RouteHandler): void => {
    routes.push({ method, ...compile(path), handler });
  };
  const param = (ctx: RequestContext, key: string): string => ctx.params[key] ?? '';

  add('GET', '/api/health', ({ res }) => {
    const body: HealthResponse = {
      ok: true,
      app: 'paddock',
      version: PADDOCK_VERSION,
      sim_version: p.simVersion,
      sim_backend: p.simBackend,
      ruleset: p.ruleset.id,
      protocol: PADDOCK_STANDARD_V1.id,
      data_dir: p.dataDir,
    };
    sendJson(res, 200, body);
  });

  add('GET', '/api/rules', ({ res }) => {
    const body: RulesResponse = {
      ruleset: p.ruleset,
      design_schema: schemas.design,
      cost_table: {
        budget_cap: p.ruleset.budget_cap,
        min_mass_kg: p.ruleset.min_mass_kg,
        costs: p.ruleset.costs,
      },
      benchmark: PADDOCK_STANDARD_V1,
    };
    sendJson(res, 200, body);
  });

  add('GET', '/api/tracks', ({ res, url }) => {
    const tracks = queryFlag(url, 'held_out') ? p.tracks.protocolTracks() : p.tracks.publicTracks();
    sendJson(
      res,
      200,
      tracks.map((t) => t.summary),
    );
  });

  add('GET', '/api/tracks/:id', (ctx) => {
    const id = param(ctx, 'id');
    const lt = p.tracks.get(id, { heldOut: true });
    if (!lt) throw new ToolFailure('unknown_track', `No track "${id}".`);
    sendJson(ctx.res, 200, lt.geometry);
  });

  add('GET', '/api/entries', ({ res, url }) => {
    sendJson(res, 200, p.listEntries({ includeArchived: queryFlag(url, 'archived') }));
  });

  add('POST', '/api/entries/import', async (ctx) => {
    sendJson(ctx.res, 200, p.importEntry(await ctx.body()));
  });

  add('GET', '/api/entries/:id', (ctx) => {
    sendJson(ctx.res, 200, p.getEntry(param(ctx, 'id')));
  });

  add('GET', '/api/entries/:id/export', (ctx) => {
    const entry = p.getEntryFile(param(ctx, 'id'));
    const body = `${JSON.stringify(entry, null, 2)}\n`;
    ctx.res.writeHead(200, {
      'content-type': 'application/json; charset=utf-8',
      'content-disposition': `attachment; filename="${entry.id}.json"`,
      'content-length': Buffer.byteLength(body),
    });
    ctx.res.end(body);
  });

  add('POST', '/api/entries/:id/archive', async (ctx) => {
    const body = await ctx.body();
    const archived = isRecord(body) && body.archived !== undefined ? body.archived : true;
    if (typeof archived !== 'boolean') {
      throw new ToolFailure('invalid_arguments', 'archived must be true or false.');
    }
    sendJson(ctx.res, 200, p.archiveEntry(param(ctx, 'id'), archived));
  });

  add('DELETE', '/api/entries/:id', (ctx) => {
    const id = param(ctx, 'id');
    p.removeEntry(id);
    sendJson(ctx.res, 200, { entry_id: id, removed: true });
  });

  add('POST', '/api/races', async (ctx) => {
    const body = await ctx.body();
    if (!isRecord(body)) throw new ToolFailure('invalid_arguments', 'Send a JSON object.');
    sendJson(ctx.res, 200, p.startRace(body, { source: 'manual', heldOutVisible: true }));
  });

  add('GET', '/api/races', ({ res, url }) => {
    const limit = Number(url.searchParams.get('limit') ?? '100');
    sendJson(res, 200, p.listRaces(Number.isInteger(limit) && limit > 0 ? limit : 100));
  });

  add('GET', '/api/races/:id', (ctx) => {
    sendJson(ctx.res, 200, p.getRace(param(ctx, 'id')));
  });

  add('GET', '/api/races/:id/replay', (ctx) => {
    const id = param(ctx, 'id');
    p.getRace(id);
    const path = p.raceReplayPath(id);
    if (!existsSync(path)) throw new ToolFailure('not_found', `Race "${id}" has no stored replay.`);
    sendJsonGzFile(ctx.req, ctx.res, path);
  });

  add('POST', '/api/races/:id/verify', (ctx) => {
    sendJson(ctx.res, 200, p.verifyRace(param(ctx, 'id')));
  });

  add('GET', '/api/sample-race', ({ res }) => {
    const id = p.sampleRaceId();
    if (!id) throw new ToolFailure('not_found', 'There is no sample race yet.');
    sendJson(res, 200, { race_id: id });
  });

  add('POST', '/api/gauntlet', async (ctx) => {
    const body = await ctx.body();
    const job = p.startGauntlet(isRecord(body) ? body.entry_id : undefined);
    sendJson(ctx.res, 202, { job_id: job.job_id });
  });

  add('GET', '/api/gauntlet/:job_id', (ctx) => {
    sendJson(ctx.res, 200, p.getGauntlet(param(ctx, 'job_id')));
  });

  add('GET', '/api/standings', ({ res }) => {
    sendJson(res, 200, p.standings());
  });

  add('GET', '/api/sessions', ({ res }) => {
    sendJson(res, 200, listSessions(p));
  });

  add('GET', '/api/sessions/:id', (ctx) => {
    sendJson(ctx.res, 200, getSessionDetail(p, param(ctx, 'id')));
  });

  add('GET', '/api/test-runs/:id', (ctx) => {
    sendJson(ctx.res, 200, getTestRunDetail(p, param(ctx, 'id')));
  });

  add('GET', '/api/test-runs/:id/replay', (ctx) => {
    const id = param(ctx, 'id');
    if (!getTestRunRow(p, id)) throw new ToolFailure('not_found', `No test run "${id}".`);
    const path = p.testRunReplayPath(id);
    if (!existsSync(path))
      throw new ToolFailure('not_found', `Test run "${id}" has no stored replay.`);
    sendJsonGzFile(ctx.req, ctx.res, path);
  });

  add('GET', '/api/tools', ({ res }) => {
    sendJson(res, 200, TOOL_DEFINITIONS);
  });

  add('POST', '/api/tools/:tool', async (ctx) => {
    let args: unknown;
    try {
      args = await ctx.body();
    } catch (err) {
      if (err instanceof HttpError) throw err;
      throw new ToolFailure('invalid_arguments', errorMessage(err));
    }
    const outcome = callTool(p, param(ctx, 'tool'), args);
    if (outcome.ok) sendJson(ctx.res, 200, outcome.result);
    else sendError(ctx.res, outcome.error);
  });

  return routes;
}

async function handleMcp(p: Paddock, req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (req.method !== 'POST') {
    // Stateless server: no standalone SSE stream and no MCP sessions to delete.
    res.writeHead(405, { 'content-type': 'application/json', allow: 'POST' });
    res.end(
      JSON.stringify({
        jsonrpc: '2.0',
        error: {
          code: -32000,
          message: 'Method not allowed. Paddock MCP is stateless: POST only.',
        },
        id: null,
      }),
    );
    return;
  }
  const body = await readBody(req);
  const mcp = createMcpServer(inProcessToolCaller(p));
  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  res.on('close', () => {
    void transport.close();
    void mcp.close();
  });
  await mcp.connect(transport);
  await transport.handleRequest(req, res, body);
}

/** Starts the HTTP, WebSocket, and MCP server. Resolves once it is listening. */
export async function startServer(options: StartServerOptions): Promise<RunningServer> {
  const p = options.paddock;
  const host = options.host ?? DEFAULT_HOST;
  const webDir =
    options.webDistDir && existsSync(join(options.webDistDir, 'index.html'))
      ? options.webDistDir
      : null;
  const routes = buildRoutes(p);

  const server = createServer((req, res) => {
    void (async () => {
      const url = new URL(req.url ?? '/', 'http://localhost');
      try {
        if (!hostAllowed(req) || !originAllowed(req)) {
          sendError(
            res,
            {
              code: 'forbidden',
              message: 'Paddock only answers requests addressed to localhost from localhost pages.',
            },
            403,
          );
          return;
        }
        if (url.pathname === '/mcp' || url.pathname === '/mcp/') {
          await handleMcp(p, req, res);
          return;
        }
        if (url.pathname.startsWith('/api/') || url.pathname === '/api') {
          let methodMismatch = false;
          for (const route of routes) {
            const m = route.pattern.exec(url.pathname);
            if (!m) continue;
            if (route.method !== req.method) {
              methodMismatch = true;
              continue;
            }
            const params: Params = {};
            route.keys.forEach((k, i) => {
              params[k] = decodeURIComponent(m[i + 1] ?? '');
            });
            let cached: Promise<unknown> | undefined;
            await route.handler({
              req,
              res,
              url,
              params,
              body: () => (cached ??= readBody(req)),
            });
            return;
          }
          if (methodMismatch) {
            sendError(
              res,
              {
                code: 'invalid_arguments',
                message: `${req.method} is not allowed on ${url.pathname}.`,
              },
              405,
            );
          } else {
            sendError(res, {
              code: 'not_found',
              message: `No API endpoint ${req.method} ${url.pathname}.`,
            });
          }
          return;
        }
        if (
          (req.method === 'GET' || req.method === 'HEAD') &&
          webDir &&
          serveStatic(webDir, url, res)
        ) {
          return;
        }
        if (url.pathname === '/' && req.method === 'GET') {
          res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
          res.end(
            `Paddock ${PADDOCK_VERSION} is running. The web UI is not built (packages/web/dist).\n` +
              `MCP: ${'/mcp'}  API: /api/health\n`,
          );
          return;
        }
        sendError(res, { code: 'not_found', message: `Nothing at ${url.pathname}.` });
      } catch (err) {
        if (res.headersSent) {
          res.destroy();
          return;
        }
        if (err instanceof HttpError) sendError(res, err.error, err.status);
        else {
          const error = toToolError(err);
          if (error.code === 'internal') p.log(`${req.method} ${url.pathname}: ${error.message}`);
          sendError(res, error);
        }
      }
    })();
  });

  const wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });
  const clients = new Set<WebSocket>();
  server.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (url.pathname !== '/ws' || !hostAllowed(req) || !originAllowed(req)) {
      socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      clients.add(ws);
      ws.on('close', () => clients.delete(ws));
      ws.on('error', () => clients.delete(ws));
      const hello: WsEvent = {
        type: 'hello',
        sim_version: p.simVersion,
        protocol: PADDOCK_STANDARD_V1.id,
      };
      ws.send(JSON.stringify(hello));
    });
  });

  const warm = options.warm !== false;
  const unsubscribe = p.events.on((event) => {
    const text = JSON.stringify(event);
    for (const ws of clients) {
      if (ws.readyState === ws.OPEN) ws.send(text);
    }
    if (warm && (event.type === 'entry_submitted' || event.type === 'entry_imported')) {
      p.warmCaches();
    }
  });

  await new Promise<void>((resolveListen, reject) => {
    server.once('error', reject);
    server.listen(options.port ?? DEFAULT_PORT, host, () => {
      server.off('error', reject);
      resolveListen();
    });
  });
  const port = (server.address() as AddressInfo).port;
  const urlHost = host.includes(':') ? `[${host}]` : host;
  if (warm) p.warmCaches();

  let closing: Promise<void> | undefined;
  return {
    url: `http://${urlHost}:${port}`,
    port,
    host,
    server,
    close() {
      closing ??= new Promise<void>((resolveClose) => {
        unsubscribe();
        for (const ws of clients) ws.terminate();
        clients.clear();
        wss.close();
        server.close(() => resolveClose());
        server.closeAllConnections();
      });
      return closing;
    },
  };
}
