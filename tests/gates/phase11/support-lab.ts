/* eslint-disable @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment -- the product is driven as untyped JSON on purpose: the tests share no types with it */
/**
 * Helpers for the Phase 11 gate (SPEC "The driver lab", BUILD "Phase 11").
 *
 * The server runs in this process through `startOwner` of the built `@gt3/server` (the function
 * `gt3 start` calls), on the WASM simulator, so that a test can hold the lab's clock (BUILD asks
 * that "the deadline closes the lab"; the lab engine's only hook for time is its `clock` field,
 * docs/API.md "The driver lab") and can ask for a smaller scoring set than SPEC's ten designs and
 * three tracks (the engine's `scoringSize`, which the CLI never sets). One test, in a `*.serial.ts`
 * file, scores at the full size. Everything else is spoken to over HTTP and the built `gt3`, as an
 * operator and an agent would: `gt3 lab create` writes the prompt, the agent's calls go to the tool
 * route with the lab code its prompt gives, and the record comes from the operator's route.
 *
 * Nothing here computes an expected value with the product's code.
 */
import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  repoRoot,
  runCli,
  type CliResult,
  type Json,
  type ToolResult,
} from '../support/product.js';

export { repoRoot, type Json };

export const TRAINER = join(
  repoRoot,
  'target',
  'release',
  process.platform === 'win32' ? 'gt3-train.exe' : 'gt3-train',
);

/** SPEC's table and the schema's limits, as the tests read them. */
export const SCHEMA_FILE = join(repoRoot, 'schemas', 'lab-train-config.schema.json');
export const COMMITTED_CONFIG = join(
  repoRoot,
  'schemas',
  'examples',
  'lab-train-config.committed.json',
);

/** A small legal job: 2 iterations x 4 runs x 1 lap = 8 training laps, a second or so to train. */
export function smallConfig(over: Json = {}): Json {
  return {
    seed: 11,
    hidden: [8],
    inputs: ['line', 'profile', 'tires'],
    iterations: 2,
    runs: 4,
    laps: 1,
    training_cars: { reference: true, baselines: false, random_designs: 0 },
    tracks: { public: ['copper-quay'], generated: 0 },
    race_share: 0,
    manners: { push: 0, balanced: 1, save_tires: 0, defend: 0 },
    fit: { epochs: 1, final_epochs: 1, lr_start: 0.003, lr_end: 0.001, batch: 64 },
    ...over,
  };
}

export const laps = (c: Json): number => c.iterations * c.runs * c.laps;

// ---------------------------------------------------------------------------------------------
// The server in this process
// ---------------------------------------------------------------------------------------------

export interface LabServer {
  name: string;
  dir: string;
  dataDir: string;
  port: number;
  url: string;
  operatorToken: string;
  /** The lab engine's clock in ms (starts at the wall clock). */
  clock: { now: number };
  advance(ms: number): void;
  /** The Gt3 instance, for nothing but the clock. */
  gt3: Json;
  log(): string;
  cli(args: string[], timeoutMs?: number): Promise<CliResult>;
  api(
    method: string,
    path: string,
    body?: Json,
  ): Promise<{ status: number; body: Json; text: string }>;
  tool(name: string, args?: Json): Promise<ToolResult>;
  stop(): Promise<void>;
}

async function serverModule(): Promise<any> {
  const url = pathToFileURL(join(repoRoot, 'packages', 'server', 'dist', 'index.js')).href;
  return import(/* @vite-ignore */ url);
}

export interface LabServerOptions {
  /** The scoring set's size; SPEC's (10 designs, 3 tracks) when absent. */
  scoringSize?: { designs: number; tracks: number };
  /** A trainer program in place of the release gt3-train (a stand-in that fails, for refunds). */
  trainer?: string;
  threads?: number;
  /** Reuse a data directory (a second start of the same installation). */
  dataDir?: string;
  /** Hold the lab's clock (default true). */
  holdClock?: boolean;
  /** Simulator workers: the product's own default (as `gt3 start` sets it) for 'default', else 2. */
  poolSize?: number | 'default';
}

export async function startLabServer(name: string, o: LabServerOptions = {}): Promise<LabServer> {
  const mod = await serverModule();
  const dir = join(repoRoot, '.tmp', 'qa', `${name}-${randomBytes(4).toString('hex')}`);
  const dataDir = o.dataDir ?? join(dir, 'data');
  mkdirSync(dataDir, { recursive: true });
  const paths = mod.resolvePaths({
    dataDir,
    tracksDir: join(repoRoot, 'tracks'),
    rulesetPath: join(repoRoot, 'rules', 'gt3-v1.json'),
    baselinesDir: join(repoRoot, 'packages', 'baselines', 'entries'),
    webDistDir: null,
  });
  const lines: string[] = [];
  const lab: Json = { threads: o.threads ?? 2, pollMs: 100 };
  if (o.scoringSize) lab.scoringSize = o.scoringSize;
  if (o.trainer) lab.trainer = mod.trainerCommand(o.trainer);
  const owner = await mod.startOwner({
    paths,
    sim: { kind: 'wasm' },
    simBackend: 'wasm',
    port: 0,
    ...(o.poolSize === 'default' ? {} : { poolSize: o.poolSize ?? 2 }),
    log: (m: string) => lines.push(m),
    lab,
  });
  const clock = { now: Date.now() };
  if (o.holdClock !== false) owner.gt3.labs.clock = () => clock.now;
  const url: string = owner.url.replace(/\/$/, '');
  const port = Number(new URL(url).port);
  const operatorToken = readFileSync(join(dataDir, 'operator-token'), 'utf8').trim();
  return {
    name,
    dir,
    dataDir,
    port,
    url,
    operatorToken,
    clock,
    advance(ms) {
      clock.now += ms;
    },
    gt3: owner.gt3,
    log: () => lines.join('\n'),
    cli: (args, timeoutMs) =>
      runCli([...args, '--data-dir', dataDir, '--port', String(port)], timeoutMs),
    async api(method, path, body) {
      const headers: Record<string, string> = { authorization: `Bearer ${operatorToken}` };
      if (body !== undefined) headers['content-type'] = 'application/json';
      const res = await fetch(url + path, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const text = await res.text();
      let parsed: Json = text;
      try {
        parsed = JSON.parse(text);
      } catch {
        // not JSON
      }
      return { status: res.status, body: parsed, text };
    },
    async tool(toolName, args = {}) {
      const res = await fetch(`${url}/api/tools/${toolName}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(args),
      });
      const body = await res.json();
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
      await owner.close();
    },
  };
}

// ---------------------------------------------------------------------------------------------
// A lab and its agent
// ---------------------------------------------------------------------------------------------

export interface Lab {
  id: string;
  folder: string;
  prompt: string;
  code: string;
}

export function labCodeIn(text: string): string {
  const m = /lab code: (\S+)/.exec(text);
  if (!m) throw new Error(`no lab code in lab.txt:\n${text.slice(0, 400)}`);
  return m[1]!;
}

export async function createLab(
  server: LabServer,
  o: { model?: string; harness?: string; seed?: number; deadline?: number; budget?: number } = {},
): Promise<Lab> {
  const out = join(server.dir, 'labs');
  const args = [
    'lab',
    'create',
    '--model',
    o.model ?? 'qa11-model',
    '--harness',
    o.harness ?? 'claude_code',
    '--seed',
    String(o.seed ?? 1),
    '--out',
    out,
    '--allow-inside-checkout',
  ];
  if (o.deadline !== undefined) args.push('--deadline', String(o.deadline));
  if (o.budget !== undefined) args.push('--budget', String(o.budget));
  const r = await server.cli(args);
  if (r.code !== 0) throw new Error(`gt3 lab create failed:\n${r.stdout}\n${r.stderr}`);
  const [folder, id] = r.stdout.trim().split(/\r?\n/);
  const prompt = readFileSync(join(folder!, 'lab.txt'), 'utf8');
  return { id: id!, folder: folder!, prompt, code: labCodeIn(prompt) };
}

/** Everything a lab's agent received, in order: what a leak test reads. */
export interface Seen {
  tool: string;
  args: Json;
  result: ToolResult;
}

export interface Agent {
  lab: Lab;
  seen: Seen[];
  call(tool: string, args?: Json): Promise<ToolResult>;
  must(tool: string, args?: Json): Promise<Json>;
}

export function agentFor(server: LabServer, lab: Lab): Agent {
  const seen: Seen[] = [];
  const call = async (tool: string, args: Json = {}) => {
    const result = await server.tool(tool, { ...args, lab_code: lab.code });
    seen.push({ tool, args, result });
    return result;
  };
  return {
    lab,
    seen,
    call,
    async must(tool, args = {}) {
      const r = await call(tool, args);
      if (!r.ok) throw new Error(`${tool} refused (${r.status} ${r.code}): ${r.message}`);
      return r.body;
    },
  };
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Reads job_status until the job is no longer queued or running; returns the job. */
export async function untilJobEnds(
  agent: Agent,
  jobId: string,
  timeoutMs = 600_000,
): Promise<Json> {
  const t0 = Date.now();
  for (;;) {
    const s = await agent.must('job_status', { job_id: jobId });
    const job = s.job ?? s;
    if (job.state !== 'queued' && job.state !== 'running') return job;
    if (Date.now() - t0 > timeoutMs) throw new Error(`job ${jobId} still ${job.state}`);
    await sleep(250);
  }
}

export async function record(server: LabServer, id: string): Promise<Json> {
  const r = await server.api('GET', `/api/operator/labs/${id}`);
  if (r.status !== 200) throw new Error(`lab record: ${r.status} ${r.text.slice(0, 300)}`);
  return r.body;
}

/** Waits for the lab's scoring to leave `pending`; returns the record. */
export async function untilScored(
  server: LabServer,
  id: string,
  timeoutMs = 1_500_000,
): Promise<Json> {
  const t0 = Date.now();
  for (;;) {
    const r = await record(server, id);
    if (r.scoring !== 'pending' && r.scoring !== 'waiting') return r;
    if (Date.now() - t0 > timeoutMs) throw new Error(`lab ${id} still ${r.scoring}`);
    await sleep(1000);
  }
}

/** The weights file of a finished job, from the lab's folder in the data directory. */
export function weightsOf(server: LabServer, labId: string, jobId: string): string {
  const dir = join(server.dataDir, 'labs', labId, 'jobs', jobId);
  return readFileSync(join(dir, 'weights.txt'), 'utf8');
}

export const sha256 = (s: string | Buffer): string => createHash('sha256').update(s).digest('hex');

// ---------------------------------------------------------------------------------------------
// Bundles
// ---------------------------------------------------------------------------------------------

/** Every `__gt3Showcase.put(key, value)` file of a bundle's data folder, by key. */
export function readLabBundle(dir: string): Map<string, Json> {
  const out = new Map<string, Json>();
  const data = join(dir, 'data');
  for (const name of readdirSync(data)) {
    if (!name.endsWith('.js')) continue;
    const text = readFileSync(join(data, name), 'utf8');
    const m = /^\s*__gt3Showcase\.put\(\s*("(?:[^"\\]|\\.)*")\s*,([\s\S]*)\)\s*;?\s*$/.exec(text);
    if (!m) throw new Error(`data/${name} is not one __gt3Showcase.put call`);
    out.set(JSON.parse(m[1]!) as string, JSON.parse(m[2]!));
  }
  return out;
}

/** Every file under a folder, relative, with `/`. */
export function filesUnder(dir: string, base = ''): string[] {
  return readdirSync(join(dir, base)).flatMap((name) => {
    const rel = base ? `${base}/${name}` : name;
    return statSync(join(dir, rel)).isDirectory() ? filesUnder(dir, rel) : [rel];
  });
}

/** Every string in a JSON value (keys too). */
export function strings(value: Json, out: string[] = []): string[] {
  if (typeof value === 'string') out.push(value);
  else if (Array.isArray(value)) for (const v of value) strings(v, out);
  else if (value && typeof value === 'object')
    for (const [k, v] of Object.entries(value)) {
      out.push(k);
      strings(v, out);
    }
  return out;
}

/** The median the way SPEC's figures use it: the middle value, or the mean of the two middle. */
export function median(xs: number[]): number | null {
  if (xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b);
  const h = Math.floor(s.length / 2);
  return s.length % 2 ? s[h]! : (s[h - 1]! + s[h]!) / 2;
}
