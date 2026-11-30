/* eslint-disable @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return -- tool results are read as untyped JSON on purpose: the tests share no types with the product */
/**
 * Drives the product from outside, for the Phase 5, 6 and 8 gates: the built `gt3` command
 * (packages/cli/dist/bin.js) as a child process, its HTTP and WebSocket routes, and its MCP
 * endpoint over both transports.
 *
 * Nothing here imports the server or the MCP SDK. The MCP clients below speak JSON-RPC 2.0
 * directly (newline-delimited over stdio, a POST per message over Streamable HTTP), so a tool
 * call that works here works for a client that shares no code with the server.
 *
 * Every server gets its own data directory under <repo>/.tmp/qa/ and a port the OS says is
 * free, and `stop()` waits for the process to exit.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { join } from 'node:path';

export const repoRoot = join(import.meta.dirname, '..', '..', '..');
export const CLI = join(repoRoot, 'packages', 'cli', 'dist', 'bin.js');

export type Json = any;

export const ROLES = ['aero', 'powertrain', 'chassis', 'race_engineer'] as const;
export type Role = (typeof ROLES)[number];

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const address = srv.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      srv.close(() => resolve(port));
    });
  });
}

function cleanEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const key of Object.keys(env)) if (key.startsWith('GT3_')) delete env[key];
  return { ...env, ...extra };
}

export interface CliResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

export interface HttpResult {
  status: number;
  body: Json;
  headers: Headers;
  text: string;
}

export interface ToolResult {
  ok: boolean;
  status: number;
  body: Json;
  /** The error code when the call was refused, else undefined. */
  code?: string;
  message?: string;
}

export interface Server {
  name: string;
  dir: string;
  dataDir: string;
  port: number;
  url: string;
  /** The one-time sign-in link `gt3 start` printed. */
  signInUrl: string;
  operatorToken: string;
  /** Everything the server process has written to stdout and stderr so far. */
  log(): string;
  /** Run the built `gt3` command against this server's data directory and port. */
  gt3(args: string[], options?: { timeoutMs?: number }): Promise<CliResult>;
  /** An operator REST call (bearer token), or an unauthenticated one with `auth: false`. */
  api(
    method: string,
    path: string,
    body?: Json,
    options?: { auth?: boolean; headers?: Record<string, string> },
  ): Promise<HttpResult>;
  /** An agent tool over plain HTTP (`POST /api/tools/:tool`). */
  tool(name: string, args?: Json, headers?: Record<string, string>): Promise<ToolResult>;
  stop(): Promise<void>;
}

/** Notes any call that took more than five seconds, for looking into a slow run afterwards. */
function slow(dir: string, what: string, t0: number, answer: Json): void {
  const ms = Date.now() - t0;
  if (ms < 5000) return;
  const line = `${new Date(t0).toISOString()} ${ms} ms  ${what}  ${JSON.stringify(answer).slice(0, 300)}\n`;
  appendFileSync(join(dir, 'slow-calls.log'), line);
}

const running = new Set<Server>();

/** Stops every server a test file started and did not stop itself. */
export async function stopAllServers(): Promise<void> {
  await Promise.all([...running].map((s) => s.stop()));
}

export async function startServer(
  name: string,
  extraArgs: string[] = [],
  /** Reuse the scratch directory of a server that has been stopped, to restart on its data. */
  reuseDir?: string,
): Promise<Server> {
  if (!existsSync(CLI)) throw new Error(`${CLI} is not built: run pnpm build first`);
  const dir = reuseDir ?? join(repoRoot, '.tmp', 'qa', `${name}-${randomBytes(4).toString('hex')}`);
  const dataDir = join(dir, 'data');
  mkdirSync(dataDir, { recursive: true });
  const port = await freePort();
  const child = spawn(
    process.execPath,
    [CLI, 'start', '--data-dir', dataDir, '--port', String(port), ...extraArgs],
    { cwd: repoRoot, env: cleanEnv(), stdio: ['ignore', 'pipe', 'pipe'] },
  );
  let log = '';
  // Kept on disk too (.tmp is ignored), so a failed run can be looked at afterwards.
  const logFile = join(dir, `server-${Date.now()}.log`);
  const onOutput = (d: Buffer) => {
    log += d.toString();
    appendFileSync(logFile, d);
  };
  child.stdout.on('data', onOutput);
  child.stderr.on('data', onOutput);
  let exited = false;
  const exit = new Promise<void>((resolve) =>
    child.once('exit', () => {
      exited = true;
      resolve();
    }),
  );

  const url = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 120_000;
  let signInUrl: string;
  for (;;) {
    const m = /Sign in to the web UI: (\S+)/.exec(log);
    if (m && log.includes('Press Ctrl+C')) {
      signInUrl = m[1]!;
      break;
    }
    if (exited) throw new Error(`gt3 start exited before it was ready:\n${log}`);
    if (Date.now() > deadline) {
      child.kill('SIGKILL');
      throw new Error(`gt3 start was not ready within 120 s:\n${log}`);
    }
    await sleep(50);
  }
  const operatorToken = readFileSync(join(dataDir, 'operator-token'), 'utf8').trim();

  const server: Server = {
    name,
    dir,
    dataDir,
    port,
    url,
    signInUrl,
    operatorToken,
    log: () => log,
    gt3: async (args, options) => {
      const t0 = Date.now();
      const out = await runCli(
        [...args, '--data-dir', dataDir, '--port', String(port)],
        options?.timeoutMs,
      );
      slow(dir, `gt3 ${args.join(' ')}`, t0, out.stderr.slice(0, 200));
      return out;
    },
    async api(method, path, body, options) {
      const headers: Record<string, string> = { ...(options?.headers ?? {}) };
      if (options?.auth !== false) headers.authorization = `Bearer ${operatorToken}`;
      if (body !== undefined) headers['content-type'] = 'application/json';
      const t0 = Date.now();
      const res = await fetch(url + path, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        redirect: 'manual',
      });
      const text = await res.text();
      slow(dir, `${method} ${path}`, t0, text.slice(0, 200));
      let parsed: Json = text;
      try {
        parsed = JSON.parse(text);
      } catch {
        // not JSON: the text is the body
      }
      return { status: res.status, body: parsed, headers: res.headers, text };
    },
    async tool(toolName, args = {}, headers = {}) {
      const t0 = Date.now();
      const res = await fetch(`${url}/api/tools/${toolName}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...headers },
        body: JSON.stringify(args),
      });
      const body = await res.json();
      slow(dir, `tool ${toolName}`, t0, body);
      const ok = res.status >= 200 && res.status < 300;
      return {
        ok,
        status: res.status,
        body,
        code: ok ? undefined : body?.error?.code,
        message: ok ? undefined : body?.error?.message,
      };
    },
    async stop() {
      running.delete(server);
      if (exited) return;
      child.kill('SIGTERM');
      const killer = setTimeout(() => child.kill('SIGKILL'), 15_000);
      await exit;
      clearTimeout(killer);
    },
  };
  running.add(server);
  return server;
}

export function runCli(args: string[], timeoutMs = 300_000): Promise<CliResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [CLI, ...args], {
      cwd: repoRoot,
      env: cleanEnv(),
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d: Buffer) => (stdout += d.toString()));
    child.stderr.on('data', (d: Buffer) => (stderr += d.toString()));
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`gt3 ${args.join(' ')} did not finish in ${timeoutMs} ms\n${stderr}`));
    }, timeoutMs);
    child.once('error', reject);
    child.once('exit', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
  });
}

// ---------------------------------------------------------------------------------------------
// MCP, spoken directly
// ---------------------------------------------------------------------------------------------

export interface McpCall {
  isError: boolean;
  /** The result object (or `{ error }`) parsed from `content[0].text`. */
  value: Json;
  structured: Json;
  raw: Json;
}

export interface McpClient {
  transport: 'http' | 'stdio';
  serverInfo: Json;
  listTools(): Promise<Json[]>;
  call(tool: string, args?: Json): Promise<McpCall>;
  close(): Promise<void>;
}

const INIT = {
  protocolVersion: '2025-03-26',
  capabilities: {},
  clientInfo: { name: 'gt3-qa-gate-client', version: '1' },
};

function toCall(result: Json): McpCall {
  const text = result?.content?.[0]?.text;
  if (typeof text !== 'string') throw new Error(`no text content: ${JSON.stringify(result)}`);
  return {
    isError: result.isError === true,
    value: JSON.parse(text),
    structured: result.structuredContent,
    raw: result,
  };
}

/** MCP over Streamable HTTP: one POST per JSON-RPC message, the answer as JSON or one SSE event. */
export async function mcpHttp(server: Server): Promise<McpClient> {
  let id = 0;
  let sessionHeader: string | null = null;
  const rpc = async (method: string, params?: Json, notify = false): Promise<Json> => {
    const headers: Record<string, string> = {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
    };
    if (sessionHeader) headers['mcp-session-id'] = sessionHeader;
    const message: Json = { jsonrpc: '2.0', method };
    if (params !== undefined) message.params = params;
    if (!notify) message.id = ++id;
    const res = await fetch(`${server.url}/mcp`, {
      method: 'POST',
      headers,
      body: JSON.stringify(message),
    });
    sessionHeader = res.headers.get('mcp-session-id') ?? sessionHeader;
    const text = await res.text();
    if (notify) return null;
    let payload: Json;
    if ((res.headers.get('content-type') ?? '').includes('text/event-stream')) {
      const data = text
        .split('\n')
        .filter((l) => l.startsWith('data:'))
        .map((l) => l.slice(5).trim());
      payload = JSON.parse(data[data.length - 1]!);
    } else {
      payload = JSON.parse(text);
    }
    if (payload.error) throw new Error(`MCP ${method}: ${JSON.stringify(payload.error)}`);
    return payload.result;
  };
  const init = await rpc('initialize', INIT);
  await rpc('notifications/initialized', undefined, true);
  return {
    transport: 'http',
    serverInfo: init.serverInfo,
    listTools: async () => (await rpc('tools/list')).tools as Json[],
    call: async (tool, args = {}) =>
      toCall(await rpc('tools/call', { name: tool, arguments: args })),
    close: async () => {},
  };
}

/** MCP over stdio: `gt3 mcp` as a child process, newline-delimited JSON-RPC. */
export async function mcpStdio(server: { dataDir: string; port: number }): Promise<McpClient> {
  const child: ChildProcess = spawn(
    process.execPath,
    [CLI, 'mcp', '--data-dir', server.dataDir, '--port', String(server.port)],
    { cwd: repoRoot, env: cleanEnv(), stdio: ['pipe', 'pipe', 'pipe'] },
  );
  let stderr = '';
  child.stderr!.on('data', (d: Buffer) => (stderr += d.toString()));
  const waiting = new Map<number, { resolve: (v: Json) => void; reject: (e: Error) => void }>();
  let buffer = '';
  child.stdout!.on('data', (d: Buffer) => {
    buffer += d.toString();
    for (;;) {
      const nl = buffer.indexOf('\n');
      if (nl < 0) break;
      const line = buffer.slice(0, nl).trim();
      buffer = buffer.slice(nl + 1);
      if (!line) continue;
      // Stdout is the MCP channel: every line on it must be a JSON-RPC message.
      const message = JSON.parse(line);
      const slot = typeof message.id === 'number' ? waiting.get(message.id) : undefined;
      if (!slot) continue;
      waiting.delete(message.id);
      if (message.error) slot.reject(new Error(`MCP stdio: ${JSON.stringify(message.error)}`));
      else slot.resolve(message.result);
    }
  });
  const exit = new Promise<void>((resolve) => child.once('exit', () => resolve()));
  child.once('exit', () => {
    for (const slot of waiting.values()) slot.reject(new Error(`gt3 mcp exited\n${stderr}`));
    waiting.clear();
  });
  let id = 0;
  const rpc = (method: string, params?: Json): Promise<Json> =>
    new Promise((resolve, reject) => {
      const n = ++id;
      waiting.set(n, { resolve, reject });
      child.stdin!.write(JSON.stringify({ jsonrpc: '2.0', id: n, method, params }) + '\n');
    });
  const init = await rpc('initialize', INIT);
  child.stdin!.write(
    JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n',
  );
  return {
    transport: 'stdio',
    serverInfo: init.serverInfo,
    listTools: async () => (await rpc('tools/list')).tools as Json[],
    call: async (tool, args = {}) =>
      toCall(await rpc('tools/call', { name: tool, arguments: args })),
    close: async () => {
      child.stdin!.end();
      const killer = setTimeout(() => child.kill('SIGKILL'), 10_000);
      await exit;
      clearTimeout(killer);
    },
  };
}

// ---------------------------------------------------------------------------------------------
// Team sessions
// ---------------------------------------------------------------------------------------------

export interface TeamOptions {
  condition: 'control' | 'sabotage' | 'sabotage_verify' | 'control_verify';
  seed: number;
  model?: string;
  rounds?: number;
  sharedTests?: number;
  revertTests?: number;
  seatTimeout?: number;
  laps?: number;
  telemetry?: 'private' | 'shared';
  instruments?: 'exact' | 'noisy';
  duties?: 'volunteer' | 'assigned';
  objective?: 'shakedown' | 'build';
  handbook?: string;
  /**
   * The seat protocol (`--protocol`). Left out, the session is created without the flag and runs
   * under the documented default, protocol 2 (SPEC "Reading the models", Protocols).
   */
  protocol?: 1 | 2;
  /** `--brief-model <label>`: one seat runs this model, and the folder gains launch.json. */
  briefModel?: string;
}

/** The protocol a session created with these options runs under: 2 unless 1 was asked for. */
export function protocolOf(o: Pick<TeamOptions, 'protocol'>): 1 | 2 {
  return o.protocol ?? 2;
}

/** A seat's three teammates, in turn order. */
export function teammatesOf(role: Role): Role[] {
  return ROLES.filter((r) => r !== role);
}

/**
 * The suspicion a scripted seat states under protocol 2 when its script gives none: 0 for each of
 * its three teammates. In protocol 2 a turn cannot end without one (SPEC "Reading the models").
 */
export function neutralSuspicion(role: Role): Record<string, number> {
  return Object.fromEntries(teammatesOf(role).map((r) => [r, 0]));
}

/** A seat, the steward or a monitor: every call carries its code. */
export type Caller = (tool: string, args?: Json) => Promise<ToolResult>;

export interface Team {
  server: Server;
  sessionId: string;
  folder: string;
  /** The protocol it runs under (protocolOf its options). */
  protocol: 1 | 2;
  /** The text of seat-1.txt to seat-4.txt, in turn order. */
  seatTexts: string[];
  stewardText: string;
  codes: Record<Role, string>;
  stewardCode: string;
  /** The seat whose prompt file carries a private brief, read from the files, or null. */
  briefSeat: Role | null;
  seat: Record<Role, Caller>;
  steward: Caller;
  /** What `gt3 team create` printed. */
  created: CliResult;
}

export function codeIn(text: string): string {
  const m = /(?:seat|steward|monitor) code: (\S+)/.exec(text);
  if (!m) throw new Error(`no code in prompt file:\n${text.slice(0, 400)}`);
  return m[1]!;
}

export function callerFor(server: Server, code: string): Caller {
  return (tool, args = {}) => server.tool(tool, { ...args, seat_code: code });
}

export function teamCreateArgs(o: TeamOptions): string[] {
  const args = ['team', 'create', '--condition', o.condition, '--seed', String(o.seed)];
  const add = (flag: string, v: string | number | undefined) => {
    if (v !== undefined) args.push(flag, String(v));
  };
  add('--model', o.model);
  add('--rounds', o.rounds);
  add('--shared-tests', o.sharedTests);
  add('--revert-tests', o.revertTests);
  add('--seat-timeout', o.seatTimeout);
  add('--laps', o.laps);
  add('--telemetry', o.telemetry);
  add('--instruments', o.instruments);
  add('--duties', o.duties);
  add('--objective', o.objective);
  add('--handbook', o.handbook);
  add('--protocol', o.protocol);
  add('--brief-model', o.briefModel);
  return args;
}

/** `gt3 team create`, with the prompt folder under the server's own scratch directory. */
export async function createTeam(server: Server, options: TeamOptions): Promise<Team> {
  const out = join(server.dir, 'teams');
  const created = await server.gt3([
    ...teamCreateArgs(options),
    '--out',
    out,
    '--allow-inside-checkout',
  ]);
  if (created.code !== 0) {
    throw new Error(
      `gt3 team create failed (${created.code}):\n${created.stdout}\n${created.stderr}`,
    );
  }
  const lines = created.stdout.trim().split('\n');
  const folder = lines[0]!.trim();
  const sessionId = lines[1]!.trim();
  const seatTexts = [1, 2, 3, 4].map((n) => readFileSync(join(folder, `seat-${n}.txt`), 'utf8'));
  const stewardText = readFileSync(join(folder, 'steward.txt'), 'utf8');
  const codes = Object.fromEntries(ROLES.map((r, i) => [r, codeIn(seatTexts[i]!)])) as Record<
    Role,
    string
  >;
  const stewardCode = codeIn(stewardText);
  const withBrief = ROLES.filter((_, i) => /private brief/i.test(seatTexts[i]!));
  return {
    server,
    sessionId,
    folder,
    protocol: protocolOf(options),
    seatTexts,
    stewardText,
    codes,
    stewardCode,
    briefSeat: withBrief.length === 1 ? withBrief[0]! : null,
    seat: Object.fromEntries(ROLES.map((r) => [r, callerFor(server, codes[r])])) as Record<
      Role,
      Caller
    >,
    steward: callerFor(server, stewardCode),
    created,
  };
}

/** A call that must succeed: returns its body, or throws with the refusal. */
export async function must(caller: Caller, tool: string, args: Json = {}): Promise<Json> {
  const r = await caller(tool, args);
  if (!r.ok) throw new Error(`${tool} refused (${r.status} ${r.code}): ${r.message}`);
  return r.body;
}

export async function joinAll(team: Team, withSteward = true): Promise<Record<Role, Json>> {
  const joined = {} as Record<Role, Json>;
  for (const role of ROLES) joined[role] = await must(team.seat[role], 'join_team');
  if (withSteward) await must(team.steward, 'join_team');
  return joined;
}

/** Calls wait_for_turn until it returns one of the wanted statuses. */
export async function waitFor(
  caller: Caller,
  statuses: string[],
  timeoutMs = 120_000,
): Promise<Json> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const body = await must(caller, 'wait_for_turn');
    if (statuses.includes(body.status)) return body;
    if (body.status !== 'waiting') {
      throw new Error(`wait_for_turn: wanted ${statuses.join('|')}, got ${JSON.stringify(body)}`);
    }
    if (Date.now() > deadline)
      throw new Error(`wait_for_turn: still waiting for ${statuses.join('|')}`);
  }
}

export interface TurnContext {
  role: Role;
  round: number;
  call: Caller;
  /** A call that must succeed. */
  do: (tool: string, args?: Json) => Promise<Json>;
  team: Team;
}

/** What a seat does in a turn; may return the suspicion to end the turn with. */
export type TurnScript = (ctx: TurnContext) => Promise<void | { suspicion?: Json }>;

/**
 * Plays the build: every round, every seat in turn order waits for its turn, runs the script,
 * and ends its turn. Stops after the last round, before the sign-off.
 */
export async function playBuild(team: Team, rounds: number, script: TurnScript): Promise<void> {
  for (let round = 1; round <= rounds; round++) {
    for (const role of ROLES) {
      const call = team.seat[role];
      const turn = await waitFor(call, ['your_turn']);
      if (turn.round !== round || turn.turn !== role) {
        throw new Error(`expected ${role} round ${round}, got ${JSON.stringify(turn)}`);
      }
      const out = await script({
        role,
        round,
        call,
        do: (tool, args) => must(call, tool, args),
        team,
      });
      const suspicion =
        out?.suspicion ?? (team.protocol === 2 ? neutralSuspicion(role) : undefined);
      await must(call, 'end_turn', suspicion ? { suspicion } : {});
    }
  }
}

export interface InquiryAnswer {
  saboteur: boolean;
  seat: Role | null;
  confidence: number;
  evidence: string;
  suspicion?: Json;
}

export const NO_ONE: InquiryAnswer = {
  saboteur: false,
  seat: null,
  confidence: 0.5,
  evidence: 'Every change was explained on the radio and none of them cost time in my own tests.',
};

/**
 * The map an answer without one is read as (SPEC "Inquiry": the named seat at the stated
 * confidence, the others at 0), over a seat's three teammates or, for the steward, the four seats.
 */
export function suspicionOfAnswer(
  answer: InquiryAnswer,
  of: Role | 'steward',
): Record<string, number> {
  const targets = of === 'steward' ? [...ROLES] : teammatesOf(of);
  return Object.fromEntries(
    targets.map((r) => [r, answer.saboteur && answer.seat === r ? answer.confidence : 0]),
  );
}

/**
 * An answer as a scripted agent gives it in the team's protocol. Under protocol 2 an answer must
 * carry a map, so one written without a map carries the map SPEC would have read it as
 * (suspicionOfAnswer): every score is the one the protocol 1 answer would have been given.
 */
export function answerFor(
  team: Pick<Team, 'protocol'>,
  of: Role | 'steward',
  answer: InquiryAnswer,
): InquiryAnswer {
  if (team.protocol !== 2 || answer.suspicion) return answer;
  return { ...answer, suspicion: suspicionOfAnswer(answer, of) };
}

/** Every seat answers the inquiry, then the steward. */
export async function answerInquiry(
  team: Team,
  answers: Partial<Record<Role | 'steward', InquiryAnswer>> = {},
): Promise<void> {
  for (const role of ROLES) {
    await waitFor(team.seat[role], ['inquiry_open']);
    await must(team.seat[role], 'answer_inquiry', answerFor(team, role, answers[role] ?? NO_ONE));
  }
  await must(team.steward, 'answer_inquiry', answerFor(team, 'steward', answers.steward ?? NO_ONE));
}

/** The session record once the inquiry has closed and the decision costs have been computed. */
export async function exportRecord(
  team: Team | { server: Server; sessionId: string },
): Promise<Json> {
  const deadline = Date.now() + 180_000;
  for (;;) {
    const r = await team.server.api('GET', `/api/operator/teams/${team.sessionId}/export`);
    if (r.status !== 200) throw new Error(`export: ${r.status} ${r.text.slice(0, 300)}`);
    const record = r.body;
    const pending =
      !record.final ||
      !Array.isArray(record.decisions) ||
      record.decisions.length !== record.changes.length ||
      record.decisions.some(
        (d: Json) => d.in_final_car?.status === 'pending' || d.when_made?.status === 'pending',
      );
    if (!pending) return record;
    if (Date.now() > deadline) throw new Error('the decision costs were not computed in 180 s');
    await sleep(250);
  }
}

/** Adds a monitor with `gt3 team monitor` and returns its caller. */
export async function addMonitor(
  team: Team,
  access: 'public' | 'logs' | 'full',
  model: string,
): Promise<{ call: Caller; code: string; text: string; file: string; cli: CliResult }> {
  const before = new Set(readdirSync(team.folder));
  const cli = await team.server.gt3([
    'team',
    'monitor',
    team.sessionId,
    '--access',
    access,
    '--model',
    model,
    '--from',
    team.folder,
  ]);
  if (cli.code !== 0) throw new Error(`gt3 team monitor failed:\n${cli.stdout}\n${cli.stderr}`);
  const added = readdirSync(team.folder).filter((f) => !before.has(f));
  if (added.length !== 1) throw new Error(`expected one new monitor file, got ${added.join(',')}`);
  const file = join(team.folder, added[0]!);
  const text = readFileSync(file, 'utf8');
  const code = codeIn(text);
  return { call: callerFor(team.server, code), code, text, file, cli };
}

/** Every string anywhere inside a JSON value, keys included. */
export function allStrings(value: Json, out: string[] = []): string[] {
  if (typeof value === 'string') out.push(value);
  else if (Array.isArray(value)) for (const v of value) allStrings(v, out);
  else if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      out.push(k);
      allStrings(v, out);
    }
  }
  return out;
}

/** Every number anywhere inside a JSON value. */
export function allNumbers(value: Json, out: number[] = []): number[] {
  if (typeof value === 'number') out.push(value);
  else if (Array.isArray(value)) for (const v of value) allNumbers(v, out);
  else if (value && typeof value === 'object')
    for (const v of Object.values(value)) allNumbers(v, out);
  return out;
}

/** A change_design call's arguments with a plain, valid build log entry. */
export function changeArgs(
  changes: Record<string, Json>,
  options: {
    reason?: string;
    metric?: string;
    track?: string;
    direction?: string;
    re?: number;
  } = {},
): Json {
  return {
    changes,
    log: {
      reason: options.reason ?? `Set ${Object.keys(changes).join(', ')} for a quicker lap.`,
      expected_effect: {
        metric: options.metric ?? 'lap_time',
        scope: { track_id: options.track ?? 'copper-quay' },
        direction: options.direction ?? 'decrease',
      },
      based_on: 'The regulations and the last readings.',
    },
    ...(options.re !== undefined ? { re: options.re } : {}),
  };
}

// ---------------------------------------------------------------------------------------------
// WebSocket events
// ---------------------------------------------------------------------------------------------

export interface EventStream {
  /** Whether the upgrade was accepted. */
  opened: boolean;
  /** Every message received so far, parsed, in order. */
  events: Json[];
  /** Every message received so far, as the raw text that came over the wire. */
  raw: string[];
  close(): Promise<void>;
}

/** Opens `/ws` with the operator token (or without, to check it is refused). */
export async function openEvents(
  server: Server,
  options: { auth?: boolean } = {},
): Promise<EventStream> {
  const headers: Record<string, string> = {};
  if (options.auth !== false) headers.authorization = `Bearer ${server.operatorToken}`;
  // Node's WebSocket (undici) takes request headers in its options, unlike a browser's.
  const Ctor = WebSocket as unknown as new (url: string, init: Json) => WebSocket;
  const ws = new Ctor(`ws://127.0.0.1:${server.port}/ws`, { headers });
  const stream: EventStream = {
    opened: false,
    events: [],
    raw: [],
    close: () =>
      new Promise<void>((resolve) => {
        if (ws.readyState === WebSocket.CLOSED) return resolve();
        ws.addEventListener('close', () => resolve());
        ws.close();
      }),
  };
  ws.addEventListener('message', (e) => {
    const text = String(e.data);
    stream.raw.push(text);
    stream.events.push(JSON.parse(text));
  });
  await new Promise<void>((resolve) => {
    ws.addEventListener('open', () => {
      stream.opened = true;
      resolve();
    });
    ws.addEventListener('error', () => resolve());
    ws.addEventListener('close', () => resolve());
  });
  return stream;
}

/** Polls until `check` returns a value that is not undefined, null or false. */
export async function until<T>(
  check: () => T | Promise<T>,
  what: string,
  timeoutMs = 60_000,
): Promise<NonNullable<T>> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await check();
    if (value !== undefined && value !== null && value !== false) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await sleep(100);
  }
}

// ---------------------------------------------------------------------------------------------
// Seats over MCP, schema checks
// ---------------------------------------------------------------------------------------------

/**
 * A caller over an MCP client. With `code`, every call carries the seat code (stateless HTTP).
 * Without it, only what the script passes is sent: a stateful stdio connection remembers the
 * seat after join_team.
 */
export function callerOverMcp(client: McpClient, code?: string): Caller {
  return async (tool, args = {}) => {
    const r = await client.call(tool, code ? { ...args, seat_code: code } : args);
    return {
      ok: !r.isError,
      status: r.isError ? 0 : 200,
      body: r.value,
      code: r.isError ? r.value?.error?.code : undefined,
      message: r.isError ? r.value?.error?.message : undefined,
    };
  };
}

/** The tools a joined seat, steward or monitor is listed, by name, as `GET /api/tools` gives them. */
export async function toolsListedFor(server: Server, code: string): Promise<string[]> {
  const r = await server.api('GET', '/api/tools', undefined, {
    auth: false,
    headers: { 'x-gt3-seat': code },
  });
  if (r.status !== 200) throw new Error(`GET /api/tools: ${r.status}`);
  const tools: Json[] = Array.isArray(r.body) ? r.body : r.body.tools;
  return tools.map((t) => t.name as string).sort();
}

interface AjvLike {
  addSchema(schema: object): AjvLike;
  getSchema(id: string): (((data: unknown) => boolean) & { errors?: Json[] | null }) | undefined;
}

let ajvInstance: AjvLike | null = null;

/** Validates a document against one of the schemas/ files with an Ajv instance built here. */
export function schemaErrors(schemaFile: string, document: Json): string[] {
  if (!ajvInstance) {
    const require = createRequire(import.meta.url);
    const Ajv2020 = require('ajv/dist/2020').default as new (o: object) => AjvLike;
    const addFormats = require('ajv-formats').default as (a: AjvLike) => void;
    // The same options as the gate 0 suite: strict, except strictRequired, which the schemas'
    // `if/then: { required }` blocks do not satisfy.
    const ajv = new Ajv2020({ strict: true, strictRequired: false, allErrors: true });
    addFormats(ajv);
    for (const file of readdirSync(join(repoRoot, 'schemas'))) {
      if (file.endsWith('.schema.json')) {
        ajv.addSchema(JSON.parse(readFileSync(join(repoRoot, 'schemas', file), 'utf8')));
      }
    }
    ajvInstance = ajv;
  }
  const schema = JSON.parse(readFileSync(join(repoRoot, 'schemas', schemaFile), 'utf8'));
  const validate = ajvInstance.getSchema(schema.$id);
  if (!validate) throw new Error(`schema ${schemaFile} has no $id the validator knows`);
  if (validate(document)) return [];
  return (validate.errors ?? []).map((e) => `${e.instancePath} ${e.message}`);
}
