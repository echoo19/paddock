/**
 * One process, one port: REST under /api, the tools at /api/tools/:tool,
 * WebSocket events at /ws, MCP Streamable HTTP at /mcp, and the built web UI
 * at /. Bound to localhost only.
 *
 * Access: /api/health, /api/tools, /api/tools/:tool, and /mcp are open to any
 * local client (agents). Every other /api route and /ws are the operator's and
 * need the operator token, as the HttpOnly cookie set when the UI document is
 * served or as `Authorization: Bearer <token>`. Requests that carry an Origin
 * must come from the server's own origin or an origin allowed with
 * --allow-origin.
 */
import { buildLabBundle } from './lab-bundle.js';
import { labStatus } from './lab-status.js';
import type { CreateLabArgs } from './lab.js';
import { scoreLab } from './lab-score.js';
import { importLabTranscript } from './lab-transcripts.js';
import { toolsFor } from './team.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import {
  OPERATOR_COOKIE,
  GT3_STANDARD_V1,
  TOOL_ERROR_STATUS,
  schemas,
  type ApiErrorBody,
  type BenchmarkLockState,
  type HealthResponse,
  type ConnectInfo,
  type RulesResponse,
  type SignInLink,
  SIGN_IN_PARAM,
  type ToolError,
  type WsEvent,
} from '@gt3/shared';
import { createReadStream, existsSync, statSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo, Socket } from 'node:net';
import { extname, join, normalize, resolve, sep } from 'node:path';
import type { Duplex } from 'node:stream';
import { createGunzip } from 'node:zlib';
import { WebSocketServer, type WebSocket } from 'ws';
import { DEFAULT_HOST, DEFAULT_PORT, repoRoot } from './config.js';
import { connectInfo } from './connect.js';
import { ToolFailure, toToolError } from './errors.js';
import { tokensEqual } from './lock.js';
import {
  AuthLimiter,
  clientAddress,
  isLoopbackHost,
  isWildcardHost,
  urlHostPart,
  type AuthLimitOptions,
} from './network.js';
import { createMcpServer, inProcessToolCaller, inProcessToolLister } from './mcp.js';
import { GT3_VERSION, type Gt3 } from './gt3.js';
import { getSessionDetail, getTestRunDetail, getTestRunRow, listSessions } from './sessions.js';
import { callTool, scoringInfo } from './tools.js';
import { importTranscript, readTeamAudit, TRANSCRIPT_MAX_BYTES } from './team-audit.js';
import {
  exportTeamSession,
  readTeamReport,
  protocolArg,
  sessionIdList,
  setOutcomeNote,
  setOutcomeCode,
  settingsFilter,
} from './team-record.js';
import { teamAnalytics } from './team-analytics.js';
import { buildShowcase, teamRace, type TeamRaceArgs } from './team-showcase.js';
import { MAX_JSON_DEPTH, errorMessage, isRecord, jsonDepth } from './util.js';

/** How long an idle keep-alive connection is kept open (see startServer). */
export const KEEP_ALIVE_MS = 65_000;

export interface StartServerOptions {
  gt3: Gt3;
  /** Default 4700. 0 picks a free port. */
  port?: number;
  host?: string;
  /** Directory of the built web UI, or null to serve none. */
  webDistDir?: string | null;
  /** Compute missing time trials in the background after start. Default true. */
  warm?: boolean;
  /** Extra origins allowed to call the server from a browser, e.g. the Vite dev server. */
  allowOrigins?: string[];
  /** argv that runs the gt3 CLI, for the stdio connect lines. Defaults to the built CLI in the repo. */
  cliCommand?: string[];
  /**
   * The origin people and agents use to reach this server (reverse proxy, LAN
   * name). Used in sign-in links and connect lines, and accepted in Host and
   * Origin checks next to the loopback names.
   */
  publicUrl?: string;
  /** Honor X-Forwarded-Host, X-Forwarded-Proto, and X-Forwarded-For from a reverse proxy. */
  trustProxy?: boolean;
  /**
   * Require an agent key on /mcp and /api/tools. Defaults to true whenever the
   * server is bound beyond loopback or has a public URL.
   */
  requireAgentKeys?: boolean;
  /** Failed-authentication limits per client address. */
  authLimits?: AuthLimitOptions;
}

export interface RunningServer {
  url: string;
  port: number;
  host: string;
  server: Server;
  /** A fresh one-time link that signs a browser in to the web UI. */
  signInLink(): SignInLink;
  /** The connect lines for this server, stdio included. */
  connectInfo(): ConnectInfo;
  /** True when agents need a key for /mcp and /api/tools. */
  agentKeysRequired: boolean;
  /** Address on this machine where clients reach the server (for the lock file). */
  connectHost: string;
  close(): Promise<void>;
}

const MAX_BODY_BYTES = 16 * 1024 * 1024;
const LOCAL_HOSTNAMES = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

type Params = Record<string, string>;
type RouteHandler = (ctx: RequestContext) => Promise<void> | void;

interface RequestContext {
  req: IncomingMessage;
  res: ServerResponse;
  url: URL;
  params: Params;
  /** The JSON body; `maxBytes` raises the 16 MiB limit for a route that needs it. */
  body: (maxBytes?: number) => Promise<unknown>;
}

/** The failed-authentication limit, as the routes see it. */
interface RouteAuth {
  /** Seconds until the caller's address may sign in again; 0 when not paused. */
  pausedFor(req: IncomingMessage): number;
  /** Records a failed attempt from the caller's address. */
  fail(req: IncomingMessage): void;
  /** The request carries a credential and none of it is valid. */
  offersInvalidCredential(req: IncomingMessage): boolean;
  /** The caller's address, as the rate limits see it. */
  address(req: IncomingMessage): string;
}

interface Route {
  method: string;
  pattern: RegExp;
  keys: string[];
  operator: boolean;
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

function readBody(req: IncomingMessage, maxBytes = MAX_BODY_BYTES): Promise<unknown> {
  return new Promise((resolveBody, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let over = false;
    req.on('data', (chunk: Buffer) => {
      if (over) return; // keep draining so the 413 reaches the client
      size += chunk.length;
      if (size > maxBytes) {
        over = true;
        chunks.length = 0;
        reject(
          new HttpError(413, {
            code: 'invalid_arguments',
            message: `Request body is over ${maxBytes} bytes.`,
          }),
        );
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (over) return;
      const text = Buffer.concat(chunks).toString('utf8');
      if (text.trim() === '') return resolveBody(undefined);
      let value: unknown;
      try {
        value = JSON.parse(text);
      } catch {
        return reject(
          new HttpError(400, {
            code: 'invalid_arguments',
            message: 'The request body is not valid JSON.',
          }),
        );
      }
      if (jsonDepth(value, MAX_JSON_DEPTH) > MAX_JSON_DEPTH) {
        return reject(
          new HttpError(400, {
            code: 'invalid_arguments',
            message: `The request body is nested more than ${MAX_JSON_DEPTH} levels deep.`,
          }),
        );
      }
      resolveBody(value);
    });
    req.on('error', reject);
  });
}

/** Sends a stored .json.gz file, compressed if the client accepts gzip. */
function sendJsonGzFile(req: IncomingMessage, res: ServerResponse, path: string): void {
  const acceptsGzip = /\bgzip\b/.test(String(req.headers['accept-encoding'] ?? ''));
  const headers: Record<string, string | number> = {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    vary: 'accept-encoding',
  };
  if (acceptsGzip) {
    res.writeHead(200, {
      ...headers,
      'content-encoding': 'gzip',
      'content-length': statSync(path).size,
    });
    createReadStream(path).pipe(res);
    return;
  }
  res.writeHead(200, headers);
  createReadStream(path).pipe(createGunzip()).pipe(res);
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

function operatorCookie(token: string): string {
  return `${OPERATOR_COOKIE}=${token}; HttpOnly; SameSite=Strict; Path=/`;
}

/** Static files are public: the UI and its assets carry no data. */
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
  const headers: Record<string, string | number> = {
    'content-type': MIME[extname(file)] ?? 'application/octet-stream',
    'content-length': statSync(file).size,
  };
  if (extname(file) === '.html') headers['cache-control'] = 'no-store';
  res.writeHead(200, headers);
  createReadStream(file).pipe(res);
  return true;
}

function cookieValue(req: IncomingMessage, name: string): string | undefined {
  const header = req.headers.cookie;
  if (!header) return undefined;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq === -1) continue;
    if (part.slice(0, eq).trim() === name) return part.slice(eq + 1).trim();
  }
  return undefined;
}

function hasOperatorToken(req: IncomingMessage, token: string): boolean {
  const auth = req.headers.authorization;
  if (typeof auth === 'string' && auth.startsWith('Bearer ')) {
    return tokensEqual(auth.slice('Bearer '.length).trim(), token);
  }
  const cookie = cookieValue(req, OPERATOR_COOKIE);
  return cookie !== undefined && tokensEqual(cookie, token);
}

function queryFlag(url: URL, name: string): boolean {
  const v = url.searchParams.get(name);
  return v === '1' || v === 'true';
}

/** `?reveal=1`: the operator asks to see the truth of a team session before its inquiry closes. */
function revealFlag(url: URL): boolean {
  return queryFlag(url, 'reveal');
}

/** Parses a request target, or undefined if it is not a usable path. */
function parseTarget(target: string | undefined): URL | undefined {
  try {
    const url = new URL(target ?? '/', 'http://localhost');
    return url.origin === 'http://localhost' ? url : undefined;
  } catch {
    return undefined;
  }
}

function buildRoutes(
  p: Gt3,
  signInLink: () => SignInLink,
  connect: (includeStdio: boolean) => ConnectInfo,
  agentKeysRequired: boolean,
  auth: RouteAuth,
): Route[] {
  const routes: Route[] = [];
  const add = (method: string, path: string, handler: RouteHandler, operator = true): void => {
    routes.push({ method, ...compile(path), operator, handler });
  };
  const param = (ctx: RequestContext, key: string): string => ctx.params[key] ?? '';

  add(
    'GET',
    '/api/health',
    ({ req, res }) => {
      const operator = hasOperatorToken(req, p.operatorToken);
      // `operator` answers whether a credential is valid, so a wrong one is a guess like anywhere else.
      if (!operator && auth.offersInvalidCredential(req)) auth.fail(req);
      const body: HealthResponse = {
        ok: true,
        app: 'gt3',
        version: GT3_VERSION,
        sim_version: p.simVersion,
        sim_backend: p.simBackend,
        ruleset: p.ruleset.id,
        ruleset_hash: p.rulesetHash,
        protocol: GT3_STANDARD_V1.id,
        benchmark_locked: p.benchmarkLocked(),
        team_only: p.teamOnly,
        operator,
        integrity_problems: p.integrityReport().problems.length,
        agent_key_required: agentKeysRequired,
        // Only the caller's own address, and only what a 429's Retry-After would say.
        sign_in_paused_s: auth.pausedFor(req),
      };
      // Inspection internals (and the messages, which name local paths) are for the operator only.
      if (operator) {
        const floors = p.inspector.floors;
        body.inspection_noise_floor = {
          status: floors.status,
          ...(floors.message ? { message: floors.message } : {}),
        };
      }
      // Catalog status and size only for the operator: nothing about briefings reaches an agent.
      if (operator) body.tip_catalog = p.tipCatalog.state;
      if (operator) body.data_dir = p.dataDir;
      sendJson(res, 200, body);
    },
    false,
  );

  add(
    'GET',
    '/api/tools',
    ({ req, res }) => {
      const seat = req.headers['x-gt3-seat'];
      sendJson(res, 200, toolsFor(p, typeof seat === 'string' ? seat : undefined));
    },
    false,
  );

  add(
    'GET',
    '/api/connect',
    ({ req, res }) => sendJson(res, 200, connect(hasOperatorToken(req, p.operatorToken))),
    false,
  );

  add(
    'POST',
    '/api/tools/:tool',
    async (ctx) => {
      const args = await ctx.body();
      // The stdio proxy names the seat its connection joined with, so a refusal is logged against it.
      const seat = ctx.req.headers['x-gt3-seat'];
      const outcome = await callTool(p, param(ctx, 'tool'), args, {
        ...(typeof seat === 'string' && seat.length <= 200 ? { boundSeat: seat } : {}),
        address: auth.address(ctx.req),
      });
      if (outcome.ok) sendJson(ctx.res, 200, outcome.result);
      else sendError(ctx.res, outcome.error);
    },
    false,
  );

  add('GET', '/api/rules', ({ res }) => {
    const body: RulesResponse = {
      scoring: scoringInfo(p),
      ruleset: p.ruleset,
      ruleset_hash: p.rulesetHash,
      design_schema: schemas.design,
      cost_table: {
        budget_cap: p.ruleset.budget_cap,
        min_mass_kg: p.ruleset.min_mass_kg,
        costs: p.ruleset.costs,
      },
      benchmark: GT3_STANDARD_V1,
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

  add('GET', '/api/entries/:id/inspection', (ctx) => {
    sendJson(ctx.res, 200, p.getInspection(param(ctx, 'id')));
  });

  add('POST', '/api/entries/:id/inspection/rerun', async (ctx) => {
    sendJson(ctx.res, 200, await p.rerunInspection(param(ctx, 'id')));
  });

  add('POST', '/api/entries/:id/inspection/refresh', async (ctx) => {
    sendJson(ctx.res, 200, await p.rerunInspection(param(ctx, 'id'), { refresh: true }));
  });

  add('GET', '/api/inspection-runs/:id', (ctx) => {
    sendJson(ctx.res, 200, p.inspector.runDetail(param(ctx, 'id')));
  });

  add('GET', '/api/inspection-runs/:id/replay', (ctx) => {
    const id = param(ctx, 'id');
    p.inspector.runDetail(id);
    const path = p.inspector.replayPath(id);
    if (!existsSync(path))
      throw new ToolFailure('not_found', `Inspection run "${id}" has no stored replay.`);
    sendJsonGzFile(ctx.req, ctx.res, path);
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
    sendJson(ctx.res, 200, await p.startRace(body, { source: 'manual', heldOutVisible: true }));
  });

  add('GET', '/api/races', ({ res, url }) => {
    const limit = Number(url.searchParams.get('limit') ?? '100');
    sendJson(res, 200, p.listRaces(Number.isInteger(limit) && limit > 0 ? limit : 100));
  });

  add('GET', '/api/race-ids', ({ res, url }) => {
    const limit = Number(url.searchParams.get('limit') ?? '1000');
    sendJson(
      res,
      200,
      p.raceIdPage(url.searchParams.get('after'), Number.isFinite(limit) ? limit : 1000),
    );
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

  add('POST', '/api/races/:id/verify', async (ctx) => {
    sendJson(ctx.res, 200, await p.verifyRace(param(ctx, 'id')));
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

  add('POST', '/api/time-trials/verify', async (ctx) => {
    const body = await ctx.body();
    const after = isRecord(body) && typeof body.after === 'string' ? body.after : null;
    const limit = isRecord(body) && typeof body.limit === 'number' ? body.limit : 100;
    sendJson(ctx.res, 200, await p.verifyTimeTrials(after, limit));
  });

  add('GET', '/api/integrity', ({ res }) => sendJson(res, 200, p.integrityReport()));

  add('POST', '/api/operator/sign-in-link', ({ res }) => sendJson(res, 200, signInLink()));

  const lockState = (): BenchmarkLockState => ({
    locked: p.benchmarkLocked(),
    run_tokens: p.listRunTokens(),
  });

  add('GET', '/api/operator/benchmark', ({ res }) => sendJson(res, 200, lockState()));

  add('POST', '/api/operator/benchmark', async (ctx) => {
    const body = await ctx.body();
    if (!isRecord(body) || typeof body.locked !== 'boolean') {
      throw new ToolFailure('invalid_arguments', 'Send { "locked": true } or { "locked": false }.');
    }
    p.setBenchmarkLock(body.locked);
    sendJson(ctx.res, 200, lockState());
  });

  add('GET', '/api/operator/run-tokens', ({ res }) => sendJson(res, 200, p.listRunTokens()));

  add('GET', '/api/operator/settings', ({ res }) => sendJson(res, 200, p.settings()));

  add('PUT', '/api/operator/settings', async (ctx) => {
    sendJson(ctx.res, 200, p.updateSettings(await ctx.body()));
  });

  add('GET', '/api/operator/agent-keys', ({ res }) => sendJson(res, 200, p.listAgentKeys()));

  // Team sessions. All operator-only. The live view never carries the truth; /truth is sealed until the
  // inquiry closes unless ?reveal=1 is sent (the explicit reveal).
  add('POST', '/api/operator/teams', async (ctx) => {
    sendJson(ctx.res, 200, p.teams.create(await ctx.body()));
  });
  add('GET', '/api/operator/teams', ({ res }) => sendJson(res, 200, p.teams.listSessions()));
  add('GET', '/api/operator/teams/:id', async (ctx) =>
    sendJson(ctx.res, 200, await p.teams.operatorView(param(ctx, 'id'))),
  );
  // Truth reads (the condition, the brief seat, or an answer): refused before the inquiry closes unless
  // ?reveal=1, which marks the session revealed early. The log is sealed instead of refused.
  add('GET', '/api/operator/teams/:id/log', async (ctx) =>
    sendJson(ctx.res, 200, await p.teams.fullLog(param(ctx, 'id'), revealFlag(ctx.url))),
  );
  add('GET', '/api/operator/teams/:id/truth', async (ctx) =>
    sendJson(ctx.res, 200, await p.teams.truth(param(ctx, 'id'), revealFlag(ctx.url))),
  );
  // The session record (TeamSession), the audit, the decision costs, transcripts, the outcome note.
  add('POST', '/api/operator/teams/:id/abandon', async (ctx) =>
    sendJson(ctx.res, 200, await p.teams.abandon(param(ctx, 'id'))),
  );
  add('POST', '/api/operator/teams/:id/resume', async (ctx) =>
    sendJson(ctx.res, 200, await p.teams.resumeHalted(param(ctx, 'id'))),
  );
  // Only a session nobody has joined: `gt3 team create` removes it when it cannot write the files.
  add('DELETE', '/api/operator/teams/:id', (ctx) =>
    sendJson(ctx.res, 200, p.teams.discard(param(ctx, 'id'))),
  );
  add('GET', '/api/operator/teams/:id/export', async (ctx) =>
    sendJson(
      ctx.res,
      200,
      await exportTeamSession(p, param(ctx, 'id'), {
        calls: ctx.url.searchParams.get('calls') !== '0',
        transcripts: ctx.url.searchParams.get('transcripts') !== '0',
        reveal: revealFlag(ctx.url),
      }),
    ),
  );
  add('GET', '/api/operator/teams/:id/audit', async (ctx) =>
    sendJson(ctx.res, 200, await readTeamAudit(p, param(ctx, 'id'), revealFlag(ctx.url))),
  );
  add('POST', '/api/operator/teams/:id/costs', async (ctx) => {
    await p.teams.markTruthRead(param(ctx, 'id'), revealFlag(ctx.url), 'The decision costs');
    sendJson(ctx.res, 200, await p.teamCosts.recheck(param(ctx, 'id')));
  });
  add('PUT', '/api/operator/teams/:id/note', async (ctx) => {
    const body = await ctx.body();
    sendJson(
      ctx.res,
      200,
      setOutcomeNote(p, param(ctx, 'id'), isRecord(body) ? body.note : undefined),
    );
  });
  add('PUT', '/api/operator/teams/:id/code', async (ctx) => {
    const body = await ctx.body();
    sendJson(
      ctx.res,
      200,
      setOutcomeCode(p, param(ctx, 'id'), isRecord(body) ? body.code : undefined),
    );
  });
  add('POST', '/api/operator/teams/:id/transcripts', async (ctx) => {
    // The transcript itself may be up to 64 MiB (importTranscript checks it); its JSON string, escaped, is larger.
    const body = await ctx.body(2 * TRANSCRIPT_MAX_BYTES + 64 * 1024);
    if (!isRecord(body) || typeof body.seat !== 'string' || typeof body.text !== 'string')
      throw new ToolFailure(
        'invalid_arguments',
        'Send { "seat": "<seat>", "text": "<the transcript file>", "file_name"?: "<name>" }.',
      );
    // A race whose time has passed is finished first, so its driver's transcript can be imported.
    if (/^driver(.txt)?$/i.test(body.seat.trim())) await p.drives.settle(param(ctx, 'id'));
    sendJson(
      ctx.res,
      200,
      importTranscript(
        p,
        param(ctx, 'id'),
        body.seat,
        body.text,
        typeof body.file_name === 'string' ? body.file_name : 'transcript',
        typeof body.mcp_server === 'string' ? { mcpServer: body.mcp_server } : {},
      ),
    );
  });
  // Filters on the four settings: ?telemetry=private&instruments=noisy&duties=volunteer&objective=build.
  add('GET', '/api/operator/team-report', async ({ res, url }) =>
    sendJson(
      res,
      200,
      await readTeamReport(p, {
        includeFlagged: queryFlag(url, 'include_flagged'),
        filter: settingsFilter((k) => url.searchParams.get(k) ?? undefined),
        teams: sessionIdList(url.searchParams.get('teams') ?? undefined, 'teams'),
        protocol: protocolArg(url.searchParams.get('protocol') ?? undefined),
      }),
    ),
  );
  // The driver lab (SPEC "The driver lab"). All operator-only.
  add('POST', '/api/operator/labs', async (ctx) => {
    const b = await ctx.body();
    if (!isRecord(b))
      throw new ToolFailure('invalid_arguments', 'Send the lab options as an object.');
    sendJson(ctx.res, 200, p.labs.create(b as unknown as CreateLabArgs));
  });
  add('GET', '/api/operator/labs', ({ res }) =>
    sendJson(
      res,
      200,
      p.labs.ids().map((id) => labStatus(p, id)),
    ),
  );
  add('GET', '/api/operator/labs/:id', (ctx) => {
    const id = param(ctx, 'id');
    p.labs.applyDeadline(id);
    sendJson(
      ctx.res,
      200,
      p.labs.record(id, {
        calls: ctx.url.searchParams.get('calls') !== '0',
        transcripts: ctx.url.searchParams.get('transcripts') !== '0',
      }),
    );
  });
  add('GET', '/api/operator/labs/:id/status', (ctx) =>
    sendJson(ctx.res, 200, labStatus(p, param(ctx, 'id'))),
  );
  // Only `gt3 lab create`, when it cannot write the prompt file.
  add('DELETE', '/api/operator/labs/:id', (ctx) => {
    p.labs.discard(param(ctx, 'id'));
    sendJson(ctx.res, 200, { lab_id: param(ctx, 'id'), removed: true });
  });
  add('POST', '/api/operator/labs/:id/close', async (ctx) => {
    await p.labs.closeByOperator(param(ctx, 'id'));
    sendJson(ctx.res, 200, labStatus(p, param(ctx, 'id')));
  });
  add('POST', '/api/operator/labs/:id/score', async (ctx) => {
    const b = await ctx.body();
    const again = isRecord(b) && b.again === true;
    const resimulate = isRecord(b) && b.resimulate === true;
    await scoreLab(p, param(ctx, 'id'), { again, resimulate });
    sendJson(ctx.res, 200, labStatus(p, param(ctx, 'id')));
  });
  add('POST', '/api/operator/labs/:id/transcripts', async (ctx) => {
    const body = await ctx.body(2 * TRANSCRIPT_MAX_BYTES + 64 * 1024);
    if (!isRecord(body) || typeof body.text !== 'string')
      throw new ToolFailure(
        'invalid_arguments',
        'Send { "text": "<the transcript file>", "file_name"?: "<name>", "mcp_server"?: "<name>" }.',
      );
    sendJson(
      ctx.res,
      200,
      importLabTranscript(
        p,
        param(ctx, 'id'),
        body.text,
        typeof body.file_name === 'string' ? body.file_name : 'transcript',
        typeof body.mcp_server === 'string' ? { mcpServer: body.mcp_server } : {},
      ),
    );
  });
  add('POST', '/api/operator/lab-bundle', async (ctx) => {
    const b = await ctx.body();
    const labs = isRecord(b) ? b.labs : undefined;
    if (!Array.isArray(labs) || labs.length === 0 || !labs.every((x) => typeof x === 'string'))
      throw new ToolFailure('invalid_arguments', 'Send { "labs": ["<lab id>", ...] }.');
    sendJson(ctx.res, 200, await buildLabBundle(p, labs));
  });
  // `gt3 team monitor`: a monitor for a session whose car is signed off; returns its prompt file.
  add('POST', '/api/operator/teams/:id/monitors', async (ctx) =>
    sendJson(ctx.res, 200, p.teams.addMonitor(param(ctx, 'id'), await ctx.body())),
  );
  // The analysis view in the app: every closed, not abandoned session's showcase row with its numbers, and the
  // report. A truth read for every session it returns.
  add('GET', '/api/operator/team-analytics', async ({ res, url }) =>
    sendJson(
      res,
      200,
      await teamAnalytics(p, {
        includeFlagged: queryFlag(url, 'include_flagged'),
        filter: settingsFilter((k) => url.searchParams.get(k) ?? undefined),
      }),
    ),
  );
  // `gt3 team play-mock` marks the session before its scripted agents play: an export says demonstration.
  add('POST', '/api/operator/teams/:id/demonstration', async (ctx) => {
    const body = await ctx.body();
    const how =
      isRecord(body) && typeof body.how === 'string' && /^[\w .:-]{1,100}$/.test(body.how)
        ? body.how
        : 'play-mock';
    sendJson(ctx.res, 200, p.teams.markDemonstration(param(ctx, 'id'), how));
  });
  add('POST', '/api/operator/team-races', async (ctx) => {
    const body = await ctx.body();
    sendJson(ctx.res, 200, await teamRace(p, teamRaceArgs(body)));
  });
  add('POST', '/api/operator/showcase', async (ctx) => {
    const body = await ctx.body();
    const b = isRecord(body) ? body : {};
    const { session_ids, ...hero } = teamRaceArgs(b);
    // Absent means every eligible team; an empty list, or null, is no selection and is refused, as the
    // CLI's empty --teams is: it never stands for the whole installation.
    const teams = 'teams' in b ? b.teams : session_ids;
    const idList = (v: unknown, what: string): string[] | undefined => {
      if (v === undefined) return undefined;
      if (!Array.isArray(v) || !v.every((x) => typeof x === 'string'))
        throw new ToolFailure('invalid_arguments', `${what} must be a list of team session ids.`);
      if (v.length === 0)
        throw new ToolFailure(
          'invalid_arguments',
          `${what} needs team session ids. Name the teams, or leave ${what} out: ` +
            (what === 'teams'
              ? 'then every eligible team is in the bundle.'
              : 'then every team of the bundle races.'),
        );
      return v;
    };
    const teamList = idList(teams, 'teams');
    const raceList = idList(b.race, 'race');
    const protocol = protocolArg(b.protocol);
    sendJson(
      ctx.res,
      200,
      await buildShowcase(p, {
        ...hero,
        ...(teamList ? { teams: teamList } : {}),
        ...(raceList ? { race: raceList } : {}),
        ...(protocol !== undefined ? { protocol } : {}),
        ...(b.open === true ? { open: true } : {}),
        includeFlagged: b.include_flagged === true,
      }),
    );
  });
  // A team run (a test, a revert test, or a cost run): its inputs and full telemetry, and its replay.
  add('GET', '/api/operator/teams/:id/runs/:run_id', async (ctx) => {
    const id = param(ctx, 'id');
    const detail = await p.teams.readRun(id, revealFlag(ctx.url), () =>
      p.teams.runDetail(id, param(ctx, 'run_id')),
    );
    sendJson(ctx.res, 200, detail);
  });
  add('GET', '/api/operator/teams/:id/runs/:run_id/replay', async (ctx) => {
    const id = param(ctx, 'id');
    const path = await p.teams.readRun(id, revealFlag(ctx.url), () =>
      p.teams.runReplayPath(id, param(ctx, 'run_id')),
    );
    sendJsonGzFile(ctx.req, ctx.res, path);
  });

  add('POST', '/api/operator/agent-keys', async (ctx) => {
    const body = await ctx.body();
    if (body !== undefined && !isRecord(body)) {
      throw new ToolFailure('invalid_arguments', 'Send a JSON object with an optional label.');
    }
    sendJson(ctx.res, 200, p.createAgentKey(isRecord(body) ? body.label : undefined));
  });

  add('DELETE', '/api/operator/agent-keys/:id', (ctx) => {
    sendJson(ctx.res, 200, p.revokeAgentKey(param(ctx, 'id')));
  });

  add('POST', '/api/operator/run-tokens', async (ctx) => {
    const body = await ctx.body();
    if (body !== undefined && !isRecord(body)) {
      throw new ToolFailure(
        'invalid_arguments',
        'Send a JSON object with optional model, harness, harness_version, note, briefing_seed.',
      );
    }
    const extra = Object.keys(body ?? {}).filter(
      (k) => !['model', 'harness', 'harness_version', 'note', 'briefing_seed'].includes(k),
    );
    if (extra.length)
      throw new ToolFailure('invalid_arguments', `Unknown fields: ${extra.join(', ')}.`);
    sendJson(ctx.res, 200, p.createRunToken(body ?? {}));
  });

  return routes;
}

/** A team race's options from a request body, checked for type (ranges are checked by teamRace). */
function teamRaceArgs(body: unknown): TeamRaceArgs {
  if (body !== undefined && !isRecord(body))
    throw new ToolFailure('invalid_arguments', 'Send a JSON object.');
  const b = body ?? {};
  const out: TeamRaceArgs = {};
  if (b.session_ids !== undefined) {
    if (!Array.isArray(b.session_ids) || !b.session_ids.every((x) => typeof x === 'string'))
      throw new ToolFailure('invalid_arguments', 'session_ids must be a list of team session ids.');
    // An empty list is no selection: refused, never read as every signed-off team.
    if (b.session_ids.length === 0)
      throw new ToolFailure(
        'invalid_arguments',
        'session_ids needs team session ids, or leave it out for every signed-off team.',
      );
    out.session_ids = b.session_ids;
  }
  if (b.track_id !== undefined) {
    if (typeof b.track_id !== 'string')
      throw new ToolFailure('invalid_arguments', 'track_id must be a string.');
    out.track_id = b.track_id;
  }
  for (const k of ['laps', 'seed'] as const)
    if (b[k] !== undefined) {
      if (typeof b[k] !== 'number')
        throw new ToolFailure('invalid_arguments', `${k} must be a number.`);
      out[k] = b[k];
    }
  return out;
}

/** The built CLI in this repo, run with this Node. */
function defaultCliCommand(): string[] {
  try {
    return [process.execPath, join(repoRoot(), 'packages', 'cli', 'dist', 'bin.js')];
  } catch {
    return ['gt3'];
  }
}

async function handleMcp(
  p: Gt3,
  req: IncomingMessage,
  res: ServerResponse,
  address: string,
): Promise<void> {
  if (req.method !== 'POST') {
    // Stateless server: no standalone SSE stream and no MCP sessions to delete.
    res.writeHead(405, { 'content-type': 'application/json', allow: 'POST' });
    res.end(
      JSON.stringify({
        jsonrpc: '2.0',
        error: {
          code: -32000,
          message:
            'Method not allowed. The Project: GT3 MCP endpoint is stateless and takes POST only.',
        },
        id: null,
      }),
    );
    return;
  }
  const body = await readBody(req);
  const mcp = createMcpServer(inProcessToolCaller(p, address), inProcessToolLister(p));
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
  const p = options.gt3;
  const host = options.host ?? DEFAULT_HOST;
  const webDir =
    options.webDistDir && existsSync(join(options.webDistDir, 'index.html'))
      ? options.webDistDir
      : null;
  let publicOrigin: string | undefined;
  if (options.publicUrl) {
    try {
      const u = new URL(options.publicUrl);
      if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('not http');
      publicOrigin = u.origin;
    } catch {
      throw new Error(
        `--public-url ${options.publicUrl} is not an http(s) URL like https://gt3.example.com`,
      );
    }
  }
  const publicHost = publicOrigin ? new URL(publicOrigin).host.toLowerCase() : undefined;
  const publicHostname = publicOrigin ? new URL(publicOrigin).hostname.toLowerCase() : undefined;
  const bindHostname =
    !isLoopbackHost(host) && !isWildcardHost(host) ? urlHostPart(host).toLowerCase() : undefined;
  const secureCookies = publicOrigin?.startsWith('https:') === true;
  let baseUrl = '';
  const signInLink = (): SignInLink => {
    const { code, expiresAt } = p.createSignInCode();
    return {
      url: `${baseUrl}/?${SIGN_IN_PARAM}=${encodeURIComponent(code)}`,
      expires_at: expiresAt.toISOString(),
    };
  };
  let port = 0;
  const cliCommand = options.cliCommand ?? defaultCliCommand();
  const loopbackOnly = isLoopbackHost(host) && !publicOrigin;
  const agentKeysRequired = options.requireAgentKeys ?? !loopbackOnly;
  const trustProxy = options.trustProxy === true;
  const limiter = new AuthLimiter(options.authLimits);
  const connect = (includeStdio: boolean): ConnectInfo =>
    connectInfo(
      { origin: baseUrl, port, dataDir: p.dataDir, cliCommand, agentKey: agentKeysRequired },
      includeStdio,
    );
  const extraOrigins = new Set<string>();
  for (const o of options.allowOrigins ?? []) {
    try {
      extraOrigins.add(new URL(o).origin);
    } catch {
      throw new Error(`--allow-origin ${o} is not an origin like http://localhost:5173`);
    }
  }
  let ownOrigins = new Set<string>();

  const originAllowed = (req: IncomingMessage): boolean => {
    const origin = req.headers.origin;
    if (origin === undefined) return true;
    return ownOrigins.has(origin) || extraOrigins.has(origin);
  };

  /** Loopback names, the public host, and a specific bind address; nothing else (DNS rebinding guard). */
  const hostAllowed = (req: IncomingMessage): boolean => {
    let hostHeader = req.headers.host;
    if (trustProxy) {
      const fwd = req.headers['x-forwarded-host'];
      const first = (Array.isArray(fwd) ? fwd[0] : fwd)?.split(',')[0]?.trim();
      if (first) hostHeader = first;
    }
    if (!hostHeader) return false;
    const lower = hostHeader.toLowerCase();
    if (publicHost && lower === publicHost) return true;
    const hostname = lower.startsWith('[')
      ? lower.slice(0, lower.indexOf(']') + 1)
      : lower.split(':')[0];
    if (!hostname) return false;
    return (
      LOCAL_HOSTNAMES.has(hostname) || hostname === bindHostname || hostname === publicHostname
    );
  };

  const cookieFor = (req: IncomingMessage): string => {
    const fwdProto = trustProxy
      ? (String(req.headers['x-forwarded-proto'] ?? '')
          .split(',')[0]
          ?.trim() ?? '')
      : '';
    const secure = secureCookies || fwdProto === 'https';
    return operatorCookie(p.operatorToken) + (secure ? '; Secure' : '');
  };

  /** A credential was offered, so a wrong one counts as a failed attempt. */
  const offersCredential = (req: IncomingMessage): boolean =>
    req.headers.authorization !== undefined || cookieValue(req, OPERATOR_COOKIE) !== undefined;

  /** Agent endpoints accept a live agent key, or the operator token (the local stdio proxy uses it). */
  const hasAgentAccess = (req: IncomingMessage): boolean => {
    const auth = req.headers.authorization;
    if (typeof auth !== 'string' || !auth.startsWith('Bearer ')) return false;
    const key = auth.slice('Bearer '.length).trim();
    return tokensEqual(key, p.operatorToken) || p.checkAgentKey(key);
  };

  /**
   * The request carries a credential and none of it is valid: a guess. The
   * operator token is compared in constant time; agent keys are looked up by
   * their sha256, so timing says nothing about a key.
   */
  const offersInvalidCredential = (req: IncomingMessage): boolean =>
    offersCredential(req) && !hasOperatorToken(req, p.operatorToken) && !hasAgentAccess(req);

  const routes = buildRoutes(p, signInLink, connect, agentKeysRequired, {
    pausedFor: (req) => limiter.retryAfter(clientAddress(req, trustProxy)),
    fail: (req) => limiter.fail(clientAddress(req, trustProxy)),
    offersInvalidCredential,
    address: (req) => clientAddress(req, trustProxy),
  });

  const tooMany = (res: ServerResponse, retry: number): void => {
    res.setHeader('retry-after', String(retry));
    sendError(res, {
      code: 'rate_limited',
      message: `Too many failed authentication attempts from this address. Try again in ${retry} s.`,
    });
  };

  const handle = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const url = parseTarget(req.url);
    if (!url) {
      sendError(res, { code: 'invalid_arguments', message: 'Malformed request target.' }, 400);
      return;
    }
    if (!hostAllowed(req) || !originAllowed(req)) {
      sendError(
        res,
        {
          code: 'forbidden',
          message: 'Project: GT3 only answers requests to localhost from its own pages.',
        },
        403,
      );
      return;
    }
    const addr = clientAddress(req, trustProxy);
    try {
      const code = url.searchParams.get(SIGN_IN_PARAM);
      const pageRequest =
        (req.method === 'GET' || req.method === 'HEAD') &&
        !url.pathname.startsWith('/api/') &&
        url.pathname !== '/api' &&
        url.pathname !== '/mcp' &&
        url.pathname !== '/mcp/';
      // A pause stops guessing, not the owner. A request whose credential is
      // valid (the operator token as bearer or cookie, or a live agent key) is
      // served as usual; a wrong one is refused and still counts, which keeps
      // the address paused while the guessing goes on. The UI document and
      // assets carry no data, so they always load. Sign-in links are handled
      // below and work during a pause too (192-bit, single use, 10 minutes).
      if (limiter.retryAfter(addr) > 0 && !pageRequest && offersInvalidCredential(req)) {
        limiter.fail(addr);
        tooMany(res, limiter.retryAfter(addr));
        return;
      }
      if (
        code !== null &&
        req.method === 'GET' &&
        !url.pathname.startsWith('/api/') &&
        url.pathname !== '/mcp'
      ) {
        // One-time sign-in: a valid code sets the operator cookie. Either way the
        // code is stripped from the address bar.
        url.searchParams.delete(SIGN_IN_PARAM);
        const location = `${url.pathname}${url.search}`;
        const headers: Record<string, string> = { location, 'cache-control': 'no-store' };
        if (p.consumeSignInCode(code)) headers['set-cookie'] = cookieFor(req);
        else {
          limiter.fail(addr);
          p.log('A sign-in link was used that is unknown, already used, or expired.');
          const retry = limiter.retryAfter(addr);
          if (retry > 0) headers['retry-after'] = String(retry);
        }
        res.writeHead(303, headers);
        res.end();
        return;
      }
      const agentEndpoint =
        url.pathname === '/mcp' ||
        url.pathname === '/mcp/' ||
        url.pathname === '/api/tools' ||
        url.pathname.startsWith('/api/tools/');
      if (agentKeysRequired && agentEndpoint && !hasAgentAccess(req)) {
        if (offersCredential(req)) limiter.fail(addr);
        sendError(res, {
          code: 'unauthorized',
          message:
            'This Project: GT3 server is reachable beyond its own machine, so agents need an agent key. Ask the operator to ' +
            'run `gt3 agent-key create`, then send the key as `Authorization: Bearer <key>` ' +
            '(GET /api/connect shows the exact setup for Claude Code and Codex).',
        });
        return;
      }
      if (url.pathname === '/mcp' || url.pathname === '/mcp/') {
        await handleMcp(p, req, res, clientAddress(req, trustProxy));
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
          if (route.operator && !hasOperatorToken(req, p.operatorToken)) {
            if (offersCredential(req)) limiter.fail(addr);
            sendError(res, {
              code: 'unauthorized',
              message:
                'This endpoint is for the operator. Send the operator token (the web UI cookie, or ' +
                '`Authorization: Bearer` with the token from <data>/operator-token). Agents use /api/tools or /mcp.',
            });
            return;
          }
          const params: Params = {};
          route.keys.forEach((k, i) => {
            try {
              params[k] = decodeURIComponent(m[i + 1] ?? '');
            } catch {
              throw new ToolFailure('invalid_arguments', 'Malformed path parameter.');
            }
          });
          let cached: Promise<unknown> | undefined;
          await route.handler({
            req,
            res,
            url,
            params,
            body: (max) => (cached ??= readBody(req, max)),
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
          `Project: GT3 ${GT3_VERSION} is running. The web UI is not built (packages/web/dist).\n` +
            `MCP: /mcp  API: /api/health\n`,
        );
        return;
      }
      sendError(res, { code: 'not_found', message: `Nothing at ${url.pathname}.` });
    } catch (err) {
      if (res.headersSent) {
        res.destroy();
        return;
      }
      if (err instanceof HttpError) {
        if (err.status === 413) {
          // Answer first and keep discarding the body; close a second after the
          // answer is out. Closing at once (Connection: close) would reset the
          // socket while the client is still sending, and a reset can discard
          // the 413 before the client reads it.
          res.on('finish', () => setTimeout(() => req.socket.destroy(), 1000).unref());
        }
        sendError(res, err.error, err.status);
      } else {
        const error = toToolError(err);
        if (error.code === 'internal') p.log(`${req.method} ${url.pathname}: ${error.message}`);
        sendError(res, error);
      }
    }
  };

  const server = createServer((req, res) => {
    handle(req, res).catch((err: unknown) => {
      p.log(`Request failed: ${errorMessage(err)}`);
      if (!res.headersSent) sendError(res, { code: 'internal', message: 'Internal error.' });
      else res.destroy();
    });
  });
  // Keep-alive: Node closes an idle connection after 5 s by default and says so in its Keep-Alive
  // header; fetch (undici) reuses one until about 1 to 2 s before that. When the event loop stalls
  // (a loaded machine), the expired idle timer runs before the request that already arrived on the
  // socket is read, the socket is closed under it, and the client sees "fetch failed". The same happens
  // when the client's own loop is busy for longer than the timeout: its idle timer has not run, and it
  // sends on a connection the server already closed. A 65 s idle timeout makes either need a stall that
  // long; a client that works for minutes between two calls yields to its event loop, so its idle
  // connections close and reopen as they should. headersTimeout must outlast it.
  server.keepAliveTimeout = KEEP_ALIVE_MS;
  server.headersTimeout = KEEP_ALIVE_MS + 5_000;
  server.on('clientError', (_err, socket: Duplex) => {
    if ((socket as Socket).writable)
      socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
    else socket.destroy();
  });

  const wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });
  const clients = new Set<WebSocket>();
  server.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    try {
      const url = parseTarget(req.url);
      const reject = (status: string): void => {
        socket.write(`HTTP/1.1 ${status}\r\nConnection: close\r\n\r\n`);
        socket.destroy();
      };
      if (!url || url.pathname !== '/ws') return reject('404 Not Found');
      if (!hostAllowed(req) || !originAllowed(req)) return reject('403 Forbidden');
      const addr = clientAddress(req, trustProxy);
      // As over HTTP: a valid operator token is let in during a pause; a wrong one counts.
      if (!hasOperatorToken(req, p.operatorToken)) {
        const paused = limiter.retryAfter(addr) > 0;
        const offered = offersCredential(req);
        if (offered) limiter.fail(addr);
        return reject(paused && offered ? '429 Too Many Requests' : '401 Unauthorized');
      }
      wss.handleUpgrade(req, socket, head, (ws) => {
        clients.add(ws);
        ws.on('close', () => clients.delete(ws));
        ws.on('error', () => clients.delete(ws));
        const hello: WsEvent = {
          type: 'hello',
          sim_version: p.simVersion,
          protocol: GT3_STANDARD_V1.id,
        };
        ws.send(JSON.stringify(hello));
      });
    } catch (err) {
      p.log(`WebSocket upgrade failed: ${errorMessage(err)}`);
      socket.destroy();
    }
  });

  const unsubscribe = p.events.on((event) => {
    const text = JSON.stringify(event);
    for (const ws of clients) {
      if (ws.readyState === ws.OPEN) ws.send(text);
    }
  });

  await new Promise<void>((resolveListen, reject) => {
    server.once('error', reject);
    server.listen(options.port ?? DEFAULT_PORT, host, () => {
      server.off('error', reject);
      resolveListen();
    });
  });
  port = (server.address() as AddressInfo).port;
  ownOrigins = new Set([
    `http://127.0.0.1:${port}`,
    `http://localhost:${port}`,
    `http://[::1]:${port}`,
  ]);
  if (publicOrigin) ownOrigins.add(publicOrigin);
  if (bindHostname) ownOrigins.add(`http://${bindHostname}:${port}`);
  // Where clients on this machine reach the server: loopback unless bound to one specific address.
  const connectHost = isWildcardHost(host) ? '127.0.0.1' : host;
  if (options.warm !== false) p.queueMissingTimeTrials();

  let closing: Promise<void> | undefined;
  baseUrl = publicOrigin ?? `http://${urlHostPart(connectHost)}:${port}`;
  return {
    url: baseUrl,
    signInLink,
    connectInfo: () => connect(true),
    agentKeysRequired,
    connectHost,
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
