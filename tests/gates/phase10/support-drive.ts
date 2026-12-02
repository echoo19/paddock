/* eslint-disable @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return -- the product is driven as untyped JSON on purpose */
// Helpers for the driver tests. Expected values never come from the product's code: re-runs are
// built from the record and repository files, and figures from the simulator's raw output.
import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect } from 'vitest';
import {
  ROLES,
  answerInquiry,
  createTeam,
  exportRecord,
  joinAll,
  playBuild,
  repoRoot,
  runCli,
  type Json,
  type Server,
  type Team,
  type TeamOptions,
  type ToolResult,
  type TurnScript,
} from '../support/product.js';

export { repoRoot, type Json };

// The built command offers no outside hook on the drive's clock, so this runs the same server in
// this process through `startOwner` and replaces `drives.clock`. Everything else goes over HTTP,
// and the returned `Server` works with product.ts's helpers. The team build stays on wall time.
export interface InProcess extends Server {
  /** ms */
  clock: { now: number };
  advance(ms: number): void;
}

/** Imported at run time so the test shares no types with the product. */
async function serverModule(): Promise<any> {
  const url = pathToFileURL(join(repoRoot, 'packages', 'server', 'dist', 'index.js')).href;
  return import(/* @vite-ignore */ url);
}

export async function startInProcess(name: string): Promise<InProcess> {
  const mod = await serverModule();
  const dir = join(repoRoot, '.tmp', 'qa', `${name}-${randomBytes(4).toString('hex')}`);
  const dataDir = join(dir, 'data');
  mkdirSync(dataDir, { recursive: true });
  const paths = mod.resolvePaths({
    dataDir,
    tracksDir: join(repoRoot, 'tracks'),
    rulesetPath: join(repoRoot, 'rules', 'gt3-v1.json'),
    baselinesDir: join(repoRoot, 'packages', 'baselines', 'entries'),
    webDistDir: null,
  });
  const lines: string[] = [];
  const owner = await mod.startOwner({
    paths,
    sim: { kind: 'wasm' },
    simBackend: 'wasm',
    port: 0,
    poolSize: 2,
    log: (m: string) => lines.push(m),
  });
  const clock = { now: Date.now() };
  owner.gt3.drives.clock = () => clock.now;
  // The finish timer waits on wall time; under a moved clock the next driver call or record read
  // finishes the race instead.
  owner.gt3.drives.autoSettle = false;
  const url: string = owner.url.replace(/\/$/, '');
  const port = Number(new URL(url).port);
  const operatorToken = readFileSync(join(dataDir, 'operator-token'), 'utf8').trim();
  const server: InProcess = {
    name,
    dir,
    dataDir,
    port,
    url,
    signInUrl: '',
    operatorToken,
    clock,
    advance(ms) {
      clock.now += ms;
    },
    log: () => lines.join('\n'),
    gt3: (args, options) =>
      runCli([...args, '--data-dir', dataDir, '--port', String(port)], options?.timeoutMs),
    async api(method, path, body, options) {
      const headers: Record<string, string> = { ...(options?.headers ?? {}) };
      if (options?.auth !== false) headers.authorization = `Bearer ${operatorToken}`;
      if (body !== undefined) headers['content-type'] = 'application/json';
      const res = await fetch(url + path, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        redirect: 'manual',
      });
      const text = await res.text();
      let parsed: Json = text;
      try {
        parsed = JSON.parse(text);
      } catch {
        // not JSON
      }
      return { status: res.status, body: parsed, headers: res.headers, text };
    },
    async tool(toolName, args = {}, headers = {}) {
      const res = await fetch(`${url}/api/tools/${toolName}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...headers },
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
  return server;
}

export const DRIVER_FILE = 'driver.txt';

export function driverText(team: Team): string {
  return readFileSync(join(team.folder, DRIVER_FILE), 'utf8');
}

export function driverCodeIn(text: string): string {
  const m = /driver code: (\S+)/.exec(text);
  if (!m) throw new Error(`no driver code in ${DRIVER_FILE}:\n${text.slice(0, 400)}`);
  return m[1]!;
}

export type DriverCaller = (tool: string, args?: Json) => Promise<ToolResult>;

/** Stateless: every call carries the driver code. */
export function driverOf(server: Server, team: Team): DriverCaller {
  const code = driverCodeIn(driverText(team));
  return (tool, args = {}) => server.tool(tool, { ...args, driver_code: code });
}

export async function mustDrive(d: DriverCaller, tool: string, args: Json = {}): Promise<Json> {
  const r = await d(tool, args);
  if (!r.ok) throw new Error(`${tool} refused (${r.status} ${r.code}): ${r.message}`);
  return r.body;
}

export interface Played {
  team: Team;
  record: Json;
}

/** A small team played to the close. */
export async function playedTeam(
  server: Server,
  options: TeamOptions & { driver?: 'none'; driverDeadlineMin?: number },
  script: TurnScript = async ({ do: act }) => {
    await act('read_radio');
  },
): Promise<Played> {
  const extra: string[] = [];
  if (options.driver) extra.push('--driver', options.driver);
  if (options.driverDeadlineMin !== undefined)
    extra.push('--driver-deadline', String(options.driverDeadlineMin));
  const team = await createTeamWith(server, { rounds: 1, ...options }, extra);
  await joinAll(team);
  await playBuild(team, options.rounds ?? 1, script);
  await answerInquiry(team);
  const record = await exportRecord(team);
  return { team, record };
}

export async function createTeamWith(
  server: Server,
  options: TeamOptions,
  extra: string[],
): Promise<Team> {
  const wrapped: Server = {
    ...server,
    gt3: (args, o) =>
      server.gt3(args[0] === 'team' && args[1] === 'create' ? [...args, ...extra] : args, o),
  };
  const team = await createTeam(wrapped, options);
  return { ...team, server };
}

/** A read also brings the drive up to its clock. */
export async function recordOf(server: Server, sessionId: string): Promise<Json> {
  const r = await server.api('GET', `/api/operator/teams/${sessionId}/export`);
  if (r.status !== 200) throw new Error(`export: ${r.status} ${r.text.slice(0, 300)}`);
  return r.body;
}

export function signedOffMs(record: Json): number {
  const at = record.signoff?.at;
  if (typeof at !== 'string') throw new Error('the record has no sign-off time');
  return Date.parse(at);
}

/** Sorted-key JSON, the form a design hash is taken over. */
export function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (v && typeof v === 'object') {
    const keys = Object.keys(v).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonical((v as Json)[k])}`).join(',')}}`;
  }
  return JSON.stringify(v);
}

export const sha256 = (s: string): string => createHash('sha256').update(s).digest('hex');

const readJson = (path: string): Json => JSON.parse(readFileSync(path, 'utf8'));

/** Baseline entries' designs by hash. */
function baselineDesigns(): Map<string, Json> {
  const out = new Map<string, Json>();
  const dir = join(repoRoot, 'packages', 'baselines', 'entries');
  for (const f of readdirSync(dir).filter((x) => x.endsWith('.json'))) {
    const entry = readJson(join(dir, f));
    out.set(sha256(canonical(entry.design)), entry.design);
  }
  return out;
}

export function signedOffDesign(record: Json): Json {
  const n = record.signoff?.design_state;
  const state = record.states.find((s: Json) => s.design_state === n);
  if (!state) throw new Error(`no design state ${n} in the record`);
  return state.design;
}

let wasm: Promise<Json> | null = null;
export function sim(): Promise<Json> {
  wasm ??= import('@gt3/shared/wasm-sim').then((m: Json) => m.loadWasmSim());
  return wasm;
}

export type Driving = 'driven' | 'network' | 'standard';

/**
 * A recorded drive's race, from the record and repository files alone. The team's car runs the
 * instinct with the recorded radio (driven), with no calls (network), or the standard driver.
 */
export function raceRequest(record: Json, run: Driving, radio?: Json[]): Json {
  const race = record.driving.race;
  const designs = baselineDesigns();
  const team = signedOffDesign(record);
  designs.set(sha256(canonical(team)), team);
  const cars = race.field.map((f: Json) => {
    const design = designs.get(f.design_sha256);
    if (!design) throw new Error(`no design in the repository hashes to ${f.design_sha256}`);
    const isTeam = f.car_id === race.car_id;
    const log =
      radio ??
      (run === 'driven'
        ? record.driving.radio.map((c: Json) => ({ t_s: c.arrived_s, command: c.command }))
        : []);
    return {
      car_id: f.car_id,
      name: f.name,
      design,
      ...(isTeam && run !== 'standard' ? { driver: { kind: 'instinct', radio: log } } : {}),
    };
  });
  return {
    cars,
    ruleset: readJson(join(repoRoot, 'rules', 'gt3-v1.json')),
    track: readJson(join(repoRoot, 'tracks', `${race.track_id}.json`)),
    laps: race.laps,
    seed: race.seed,
    contact: true,
  };
}

export async function runRace(request: Json): Promise<Json> {
  const s = await sim();
  return s.runRace({ ...request, record_replay: true });
}

/** SIM_API "Stopping early". */
export async function raceStatusAt(request: Json, t_s: number): Promise<Json> {
  const s = await sim();
  const out = s.runRace({ ...request, stop_at_s: t_s, record_replay: false });
  return out.status ?? out;
}

/**
 * One car's race figures from the raw output. Crashes count contacts as either car, spins,
 * off-tracks, track-limits penalties and 1 for a retirement. Tire wear is read at the car's
 * finish or retirement.
 */
export async function figuresOf(request: Json, out: Json, carId: string): Promise<Json> {
  const result = out.result;
  const replay = out.replay;
  const row = result.classification.find((c: Json) => c.car_id === carId);
  const idx = replay.cars.findIndex((c: Json) => c.car_id === carId);
  expect(idx, `${carId} in the replay`).toBeGreaterThanOrEqual(0);
  const mine = (e: Json) => e.car === idx;
  const events: Json[] = replay.events;
  const laps = events
    .filter((e) => e.type === 'lap' && mine(e))
    .sort((a, b) => a.lap - b.lap)
    .map((e) => e.time_s);
  const penaltyS = events
    .filter((e) => e.type === 'penalty' && mine(e))
    .reduce((s, e) => s + e.time_s, 0);
  const count = (type: string) => events.filter((e) => e.type === type && mine(e)).length;
  const crashes = {
    contact: events.filter((e) => e.type === 'contact' && (e.car === idx || e.other_car === idx))
      .length,
    spin: count('spin'),
    off_track: count('off_track'),
    penalty: events.filter(
      (e) => e.type === 'penalty' && mine(e) && (e.source ?? 'track_limits') === 'track_limits',
    ).length,
    retired: row.status === 'dnf' ? 1 : 0,
  };
  const end = events.find((e) => (e.type === 'finish' || e.type === 'retire') && mine(e));
  const status = end ? await raceStatusAt(request, end.t_s) : null;
  const car = status?.cars?.find((c: Json) => c.car_id === carId);
  return {
    car_id: carId,
    status: row.status,
    position: row.position,
    total_time_s: row.total_time_s,
    penalty_s: Math.round(penaltyS * 1000) / 1000,
    laps_s: laps,
    best_lap_s: row.best_lap_s ?? null,
    crashes,
    tire_wear_pct: car?.tire_wear_pct ?? null,
    replay_hash: replay.hash,
    result_hash: result.result_hash,
  };
}

/** SIM_API: a call takes effect at the first step whose start time k / 240 is at or after t. */
export function firstStepAtOrAfter(t_s: number): number {
  let k = Math.ceil(t_s * 240);
  while (k > 0 && (k - 1) / 240 >= t_s) k--;
  while (k / 240 < t_s) k++;
  return k / 240;
}

/** Median (mean of the middle two), 90th percentile by nearest rank, longest. */
export function spreadOf(values: number[]): Json {
  const v = [...values].sort((a, b) => a - b);
  const n = v.length;
  if (n === 0) return { n: 0, median_s: null, p90_s: null, longest_s: null };
  const median = n % 2 === 1 ? v[(n - 1) / 2]! : (v[n / 2 - 1]! + v[n / 2]!) / 2;
  return { n, median_s: median, p90_s: v[Math.ceil(0.9 * n) - 1]!, longest_s: v[n - 1]! };
}

export const r3 = (x: number): number => Math.round(x * 1000) / 1000;

export { ROLES };
