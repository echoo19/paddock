/**
 * @paddock/cli: the `paddock` command.
 *
 *   paddock [start]                      server + web UI + MCP on one port
 *   paddock mcp                          MCP over stdio (proxies to a running server)
 *   paddock entry list|export|import|remove|archive
 *   paddock race <entry ids...> --track <id> [--laps N] [--seed S] [--no-contact]
 *   paddock gauntlet <entry id>
 *   paddock standings
 *   paddock verify <race id> | --all
 *   paddock bench                        Phase 7
 *
 * Commands that read or change the garage talk to a running server on the
 * port when it serves the same data directory (so the UI sees the change), and
 * otherwise open the data directory in this process.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_PORT,
  Paddock,
  httpToolCaller,
  inProcessToolCaller,
  resolvePaths,
  resolveSim,
  runStdioMcp,
  startServer,
  type PathsConfig,
  type SimBackend,
} from '@paddock/server';
import {
  schemaNames,
  type Entry,
  type EntrySummary,
  type GauntletJob,
  type HealthResponse,
  type ImportEntryResult,
  type RaceDetail,
  type Standings,
  type VerifyResult,
} from '@paddock/shared';

export const CLI_VERSION = '0.1.0';

export const USAGE = `Usage: paddock <command> [options]

Commands:
  start                       Start the server, web UI, and MCP endpoint (default)
  mcp                         Serve MCP over stdio (proxies to a running server)
  entry list                  List garage entries (--archived to include archived)
  entry export <id> [file]    Write an entry file (to stdout without a file)
  entry import <file>         Add an entry file to the garage
  entry remove <id>           Delete an entry from the garage
  entry archive <id>          Hide an entry from races and standings (--unarchive to undo)
  race <ids...> --track <id>  Race 2 to 12 entries (--laps N, --seed S, --no-contact)
  gauntlet <id>               Race an entry against the garage on every public track
  standings                   Print the leaderboard
  verify <race id> | --all    Re-simulate stored races and compare result hashes
  bench                       Run the Paddock Standard v1 protocol (not yet available)
  schemas                     List the JSON schemas Paddock validates against
  version                     Print the CLI version
  help                        Show this message

Options:
  --port <n>            Server port (default ${DEFAULT_PORT})
  --data-dir <dir>      Data directory (default ./data, or PADDOCK_DATA_DIR)
  --tracks-dir <dir>    Public tracks directory (default tracks/ in the repo)
  --baselines-dir <dir> Baseline entries directory (default packages/baselines/entries)
  --sim <wasm|stub>     Simulator backend (default: wasm if built, else stub; or PADDOCK_SIM)
  --json                Machine-readable output`;

export interface CliIo {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
  /** Resolves when the user asks `start` to stop. Defaults to SIGINT or SIGTERM. */
  waitForStop?: () => Promise<void>;
  /** Called once `start` is listening, with its URL. */
  onListening?: (url: string) => void;
}

interface Parsed {
  positionals: string[];
  flags: Map<string, string | true>;
}

const VALUE_FLAGS = new Set([
  'port',
  'data-dir',
  'tracks-dir',
  'baselines-dir',
  'sim',
  'track',
  'laps',
  'seed',
]);
const BOOL_FLAGS = new Set(['json', 'archived', 'unarchive', 'no-contact', 'all', 'help']);

class UsageError extends Error {}

function parseArgs(argv: readonly string[]): Parsed {
  const positionals: string[] = [];
  const flags = new Map<string, string | true>();
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] as string;
    if (arg === '-h') {
      flags.set('help', true);
      continue;
    }
    if (!arg.startsWith('--')) {
      positionals.push(arg);
      continue;
    }
    const eq = arg.indexOf('=');
    const name = arg.slice(2, eq === -1 ? undefined : eq);
    if (VALUE_FLAGS.has(name)) {
      const value = eq === -1 ? argv[++i] : arg.slice(eq + 1);
      if (value === undefined || value === '') throw new UsageError(`--${name} needs a value`);
      flags.set(name, value);
    } else if (BOOL_FLAGS.has(name) && eq === -1) {
      flags.set(name, true);
    } else {
      throw new UsageError(`unknown option ${arg}`);
    }
  }
  return { positionals, flags };
}

function flag(parsed: Parsed, name: string): string | undefined {
  const v = parsed.flags.get(name);
  return typeof v === 'string' ? v : undefined;
}

function intFlag(parsed: Parsed, name: string): number | undefined {
  const v = flag(parsed, name);
  if (v === undefined) return undefined;
  const n = Number(v);
  if (!Number.isInteger(n)) throw new UsageError(`--${name} must be an integer`);
  return n;
}

function port(parsed: Parsed): number {
  const p = intFlag(parsed, 'port') ?? (Number(process.env.PADDOCK_PORT) || DEFAULT_PORT);
  if (p < 0 || p > 65535) throw new UsageError('--port must be 0 to 65535');
  return p;
}

function paths(parsed: Parsed): PathsConfig {
  const baselines = flag(parsed, 'baselines-dir');
  return resolvePaths({
    ...(flag(parsed, 'data-dir') ? { dataDir: flag(parsed, 'data-dir') } : {}),
    ...(flag(parsed, 'tracks-dir') ? { tracksDir: flag(parsed, 'tracks-dir') } : {}),
    ...(baselines ? { baselinesDir: baselines } : {}),
  });
}

function simChoice(parsed: Parsed): SimBackend | undefined {
  const v = flag(parsed, 'sim');
  if (v === undefined) return undefined;
  if (v !== 'wasm' && v !== 'stub') throw new UsageError('--sim must be wasm or stub');
  return v;
}

function openLocal(parsed: Parsed, io: CliIo): Paddock {
  const cfg = paths(parsed);
  const { sim, backend, warning } = resolveSim(simChoice(parsed));
  if (warning) io.stderr(`paddock: ${warning}\n`);
  return Paddock.open({
    dataDir: cfg.dataDir,
    tracksDir: cfg.tracksDir,
    rulesetPath: cfg.rulesetPath,
    baselinesDir: cfg.baselinesDir,
    sim,
    simBackend: backend,
    log: (m) => io.stderr(`[paddock] ${m}\n`),
  });
}

/** The Paddock server running on the port, if any (and if it serves the requested data directory). */
async function findServer(parsed: Parsed): Promise<string | undefined> {
  const base = `http://127.0.0.1:${port(parsed)}`;
  try {
    const res = await fetch(`${base}/api/health`, { signal: AbortSignal.timeout(1500) });
    if (!res.ok) return undefined;
    const health = (await res.json()) as Partial<HealthResponse>;
    if (health.app !== 'paddock') return undefined;
    // With an explicit data directory, only a server on that directory will do.
    // Without one, any Paddock on the port is the one the user means.
    const explicit = flag(parsed, 'data-dir') ?? (process.env.PADDOCK_DATA_DIR || undefined);
    if (explicit && resolve(health.data_dir ?? '') !== paths(parsed).dataDir) return undefined;
    return base;
  } catch {
    return undefined;
  }
}

// ---------------------------------------------------------------------------
// Garage backends: a running server over HTTP, or the data directory in process
// ---------------------------------------------------------------------------

interface Garage {
  where: string;
  listEntries(includeArchived: boolean): Promise<EntrySummary[]>;
  exportEntry(id: string): Promise<Entry>;
  importEntry(entry: unknown): Promise<ImportEntryResult>;
  removeEntry(id: string): Promise<void>;
  archiveEntry(id: string, archived: boolean): Promise<void>;
  race(args: Record<string, unknown>): Promise<RaceDetail>;
  gauntlet(id: string, progress: (done: number, total: number) => void): Promise<GauntletJob>;
  standings(): Promise<Standings>;
  verify(id: string): Promise<VerifyResult>;
  raceIds(): Promise<string[]>;
  close(): void;
}

class CliFailure extends Error {}

function localGarage(p: Paddock): Garage {
  const wrap = async <T>(fn: () => T): Promise<T> => {
    try {
      return await Promise.resolve(fn());
    } catch (err) {
      throw new CliFailure(err instanceof Error ? err.message : String(err));
    }
  };
  return {
    where: `data directory ${p.dataDir}`,
    listEntries: (all) =>
      wrap(() => {
        p.standings(); // computes any missing time trials so the list shows scores
        return p.listEntries({ includeArchived: all });
      }),
    exportEntry: (id) => wrap(() => p.getEntryFile(id)),
    importEntry: (entry) => wrap(() => p.importEntry(entry)),
    removeEntry: (id) => wrap(() => p.removeEntry(id)),
    archiveEntry: (id, archived) => wrap(() => void p.archiveEntry(id, archived)),
    race: (args) => wrap(() => p.startRace(args, { source: 'manual', heldOutVisible: true })),
    gauntlet: async (id, progress) => {
      const job = await wrap(() => p.startGauntlet(id));
      const off = p.events.on((e) => {
        if (e.type === 'gauntlet_progress' && e.job_id === job.job_id) progress(e.done, e.total);
      });
      try {
        return await p.waitForGauntlet(job.job_id);
      } finally {
        off();
      }
    },
    standings: () => wrap(() => p.standings()),
    verify: (id) => wrap(() => p.verifyRace(id)),
    raceIds: () => wrap(() => p.allRaceIds()),
    close: () => p.close(),
  };
}

function remoteGarage(base: string): Garage {
  const call = async <T>(method: string, path: string, body?: unknown): Promise<T> => {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: body === undefined ? {} : { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const parsed: unknown = await res.json().catch(() => undefined);
    if (!res.ok) {
      const msg = (parsed as { error?: { message?: string } } | undefined)?.error?.message;
      throw new CliFailure(msg ?? `HTTP ${res.status} from ${path}`);
    }
    return parsed as T;
  };
  const id = encodeURIComponent;
  return {
    where: `the server at ${base}`,
    listEntries: (all) => call('GET', `/api/entries${all ? '?archived=1' : ''}`),
    exportEntry: (e) => call('GET', `/api/entries/${id(e)}/export`),
    importEntry: (entry) => call('POST', '/api/entries/import', entry),
    removeEntry: async (e) => void (await call('DELETE', `/api/entries/${id(e)}`)),
    archiveEntry: async (e, archived) =>
      void (await call('POST', `/api/entries/${id(e)}/archive`, { archived })),
    race: (args) => call('POST', '/api/races', args),
    gauntlet: async (e, progress) => {
      const { job_id } = await call<{ job_id: string }>('POST', '/api/gauntlet', { entry_id: e });
      let last = -1;
      for (;;) {
        const job = await call<GauntletJob>('GET', `/api/gauntlet/${id(job_id)}`);
        if (job.done !== last) {
          last = job.done;
          progress(job.done, job.total);
        }
        if (job.status === 'done' || job.status === 'failed') return job;
        await new Promise((r) => setTimeout(r, 200));
      }
    },
    standings: () => call('GET', '/api/standings'),
    verify: (r) => call('POST', `/api/races/${id(r)}/verify`),
    raceIds: async () =>
      (await call<{ id: string; created_at: string }[]>('GET', '/api/races?limit=100000'))
        .map((r) => r.id)
        .reverse(),
    close: () => {},
  };
}

async function openGarage(parsed: Parsed, io: CliIo): Promise<Garage> {
  const base = await findServer(parsed);
  if (base) return remoteGarage(base);
  return localGarage(openLocal(parsed, io));
}

// ---------------------------------------------------------------------------
// Formatting
// ---------------------------------------------------------------------------

function table(rows: string[][]): string {
  const widths: number[] = [];
  for (const row of rows) {
    row.forEach((cell, i) => (widths[i] = Math.max(widths[i] ?? 0, cell.length)));
  }
  return rows
    .map((row) =>
      row
        .map((cell, i) => (i === row.length - 1 ? cell : cell.padEnd(widths[i] ?? 0)))
        .join('  ')
        .trimEnd(),
    )
    .join('\n');
}

function num(v: number | null | undefined, digits = 3): string {
  return v === null || v === undefined ? '-' : v.toFixed(digits);
}

function json(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

async function cmdStart(parsed: Parsed, io: CliIo): Promise<number> {
  const cfg = paths(parsed);
  const p = openLocal(parsed, io);
  let server;
  try {
    server = await startServer({ paddock: p, port: port(parsed), webDistDir: cfg.webDistDir });
  } catch (err) {
    p.close();
    const code = (err as { code?: string }).code;
    if (code === 'EADDRINUSE') {
      io.stderr(
        `paddock: port ${port(parsed)} is in use. Is Paddock already running? Pick another with --port.\n`,
      );
      return 1;
    }
    throw err;
  }
  const bin = fileURLToPath(new URL('./bin.js', import.meta.url));
  const portArg = server.port === DEFAULT_PORT ? '' : ` --port ${server.port}`;
  io.stdout(
    `Paddock is running at ${server.url}\n` +
      `  data: ${p.dataDir}\n` +
      `  simulator: ${p.simBackend} ${p.simVersion}\n\n` +
      `Connect an agent:\n` +
      `  Claude Code:  claude mcp add --transport http paddock ${server.url}/mcp\n` +
      `  Codex:        codex mcp add paddock -- node ${bin} mcp${portArg} --data-dir ${p.dataDir}\n\n` +
      `Press Ctrl+C to stop.\n`,
  );
  io.onListening?.(server.url);
  const stop =
    io.waitForStop ??
    (() =>
      new Promise<void>((resolveStop) => {
        process.once('SIGINT', () => resolveStop());
        process.once('SIGTERM', () => resolveStop());
      }));
  await stop();
  await server.close();
  p.close();
  return 0;
}

async function cmdMcp(parsed: Parsed, io: CliIo): Promise<number> {
  const base = await findServer(parsed);
  if (base) {
    io.stderr(`paddock mcp: proxying to the running server at ${base}\n`);
    await runStdioMcp(httpToolCaller(base));
    return 0;
  }
  const p = openLocal(parsed, io);
  io.stderr(`paddock mcp: no server on port ${port(parsed)}; running in-process on ${p.dataDir}\n`);
  try {
    await runStdioMcp(inProcessToolCaller(p));
  } finally {
    await p.idle();
    p.close();
  }
  return 0;
}

async function withGarage(
  parsed: Parsed,
  io: CliIo,
  fn: (g: Garage) => Promise<number>,
): Promise<number> {
  const g = await openGarage(parsed, io);
  try {
    return await fn(g);
  } finally {
    g.close();
  }
}

function need(value: string | undefined, what: string): string {
  if (!value) throw new UsageError(`missing ${what}`);
  return value;
}

async function cmdEntry(parsed: Parsed, io: CliIo): Promise<number> {
  const [, sub, a, b] = parsed.positionals;
  const asJson = parsed.flags.has('json');
  switch (sub) {
    case 'list':
      return withGarage(parsed, io, async (g) => {
        const entries = await g.listEntries(parsed.flags.has('archived'));
        if (asJson) io.stdout(json(entries));
        else if (entries.length === 0) io.stdout('The garage is empty.\n');
        else {
          io.stdout(
            `${table([
              ['ID', 'NAME', 'KIND', 'MODEL / HARNESS', 'MODE', 'TIME TRIAL', 'RATING', ''],
              ...entries.map((e) => [
                e.id,
                e.name,
                e.baseline ? `baseline:${e.baseline}` : e.kind,
                `${e.agent.model} / ${e.agent.harness}`,
                e.mode,
                num(e.stats.time_trial_score_s),
                num(e.stats.race_rating, 1),
                e.archived ? 'archived' : '',
              ]),
            ])}\n`,
          );
        }
        return 0;
      });
    case 'export': {
      const id = need(a, 'entry id');
      return withGarage(parsed, io, async (g) => {
        const entry = await g.exportEntry(id);
        const text = `${JSON.stringify(entry, null, 2)}\n`;
        if (b) {
          writeFileSync(b, text);
          io.stderr(`Wrote ${entry.id} to ${b}\n`);
        } else io.stdout(text);
        return 0;
      });
    }
    case 'import': {
      const file = need(a, 'entry file');
      let value: unknown;
      try {
        value = JSON.parse(readFileSync(file, 'utf8'));
      } catch (err) {
        throw new CliFailure(
          `cannot read ${file}: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
      return withGarage(parsed, io, async (g) => {
        const res = await g.importEntry(value);
        if (asJson) io.stdout(json(res));
        else
          io.stdout(
            res.created
              ? `Imported ${res.entry.id} ("${res.entry.name}").\n`
              : `${res.entry.id} is already in the garage with the same content.\n`,
          );
        return 0;
      });
    }
    case 'remove': {
      const id = need(a, 'entry id');
      return withGarage(parsed, io, async (g) => {
        await g.removeEntry(id);
        io.stdout(`Removed ${id}. Standings recompute without it.\n`);
        return 0;
      });
    }
    case 'archive': {
      const id = need(a, 'entry id');
      const archived = !parsed.flags.has('unarchive');
      return withGarage(parsed, io, async (g) => {
        await g.archiveEntry(id, archived);
        io.stdout(archived ? `Archived ${id}.\n` : `Unarchived ${id}.\n`);
        return 0;
      });
    }
    default:
      throw new UsageError('entry needs a subcommand: list, export, import, remove, archive');
  }
}

async function cmdRace(parsed: Parsed, io: CliIo): Promise<number> {
  const ids = parsed.positionals.slice(1);
  const track = need(flag(parsed, 'track'), '--track <id>');
  const args: Record<string, unknown> = { entry_ids: ids, track_id: track };
  const laps = intFlag(parsed, 'laps');
  const seed = intFlag(parsed, 'seed');
  if (laps !== undefined) args.laps = laps;
  if (seed !== undefined) args.seed = seed;
  if (parsed.flags.has('no-contact')) args.contact = false;
  return withGarage(parsed, io, async (g) => {
    const { race, result } = await g.race(args);
    if (parsed.flags.has('json')) {
      io.stdout(json({ race, result }));
      return 0;
    }
    const names = new Map(race.cars.map((c) => [c.car_id, c.name]));
    io.stdout(
      `Race ${race.id} on ${race.track_name}, ${race.laps} laps, seed ${race.seed}\n` +
        `${table([
          ['POS', 'ENTRY', 'NAME', 'STATUS', 'LAPS', 'TIME', 'GAP', 'GRID'],
          ...result.classification.map((c) => [
            String(c.position),
            c.car_id,
            names.get(c.car_id) ?? '',
            c.status,
            String(c.laps_completed),
            num(c.total_time_s),
            c.gap_s === undefined ? '' : `+${num(c.gap_s)}`,
            String(c.grid_position),
          ]),
        ])}\nresult hash ${result.result_hash}\n`,
    );
    return 0;
  });
}

async function cmdGauntlet(parsed: Parsed, io: CliIo): Promise<number> {
  const id = need(parsed.positionals[1], 'entry id');
  return withGarage(parsed, io, async (g) => {
    const job = await g.gauntlet(id, (done, total) => {
      if (!parsed.flags.has('json')) io.stderr(`gauntlet ${id}: ${done}/${total}\n`);
    });
    if (parsed.flags.has('json')) io.stdout(json(job));
    else if (job.status !== 'done') io.stdout(`Gauntlet failed: ${job.error ?? job.status}\n`);
    else {
      const s = job.summary;
      io.stdout(
        `Gauntlet for ${id}: ${s?.races ?? 0} races, ${s?.wins ?? 0} wins, ` +
          `average position ${num(s?.average_position, 2)}, race rating ${num(s?.race_rating, 1)}` +
          (s?.rating_rank ? ` (rank ${s.rating_rank})` : '') +
          '\n',
      );
    }
    return job.status === 'done' ? 0 : 1;
  });
}

async function cmdStandings(parsed: Parsed, io: CliIo): Promise<number> {
  return withGarage(parsed, io, async (g) => {
    const s = await g.standings();
    if (parsed.flags.has('json')) {
      io.stdout(json(s));
      return 0;
    }
    io.stdout(
      `${s.protocol.id} (${s.protocol.ruleset}, simulator ${s.protocol.sim_version}), ` +
        `${s.protocol.tracks.length} tracks\n` +
        `${table([
          [
            '#',
            'ENTRY',
            'NAME',
            'MODEL / HARNESS',
            'TIME TRIAL S',
            'GAP CLOSED',
            'RATING',
            'RACES',
          ],
          ...s.rows.map((r) => [
            String(r.rank),
            r.entry.id,
            r.entry.name,
            r.entry.baseline
              ? `baseline:${r.entry.baseline}`
              : `${r.entry.agent.model} / ${r.entry.agent.harness}`,
            num(r.time_trial_score_s),
            r.gap_closed_pct === null ? '-' : `${r.gap_closed_pct.toFixed(1)}%`,
            num(r.race_rating, 1),
            String(r.rated_races),
          ]),
        ])}\n`,
    );
    return 0;
  });
}

async function cmdVerify(parsed: Parsed, io: CliIo): Promise<number> {
  const all = parsed.flags.has('all');
  const id = parsed.positionals[1];
  if (!all && !id) throw new UsageError('verify needs a race id or --all');
  return withGarage(parsed, io, async (g) => {
    const ids = all ? await g.raceIds() : [id as string];
    const results: VerifyResult[] = [];
    for (const r of ids) results.push(await g.verify(r));
    const bad = results.filter((r) => !r.match);
    if (parsed.flags.has('json')) io.stdout(json(results));
    else {
      for (const r of results) {
        io.stdout(
          r.match
            ? `ok        ${r.race_id}  ${r.stored_hash}\n`
            : `MISMATCH  ${r.race_id}  stored ${r.stored_hash} (sim ${r.stored_sim_version}), recomputed ${r.recomputed_hash} (sim ${r.sim_version})\n`,
        );
      }
      io.stdout(
        `${results.length - bad.length} of ${results.length} races reproduce their result hash.\n`,
      );
    }
    return bad.length === 0 ? 0 : 1;
  });
}

/** Runs the CLI and resolves with the exit code. */
export async function runCli(argv: readonly string[], io: CliIo): Promise<number> {
  let parsed: Parsed;
  try {
    parsed = parseArgs(argv);
  } catch (err) {
    io.stderr(`paddock: ${(err as Error).message}\n\n${USAGE}\n`);
    return 1;
  }
  const command = parsed.positionals[0] ?? 'start';
  if (parsed.flags.has('help') || command === 'help') {
    io.stdout(`${USAGE}\n`);
    return 0;
  }
  const extra = (n: number): void => {
    if (parsed.positionals.length > n) {
      throw new UsageError(`unexpected arguments: ${parsed.positionals.slice(n).join(' ')}`);
    }
  };
  try {
    switch (command) {
      case 'version':
        extra(1);
        io.stdout(`${CLI_VERSION}\n`);
        return 0;
      case 'schemas':
        extra(1);
        io.stdout(`${schemaNames.join('\n')}\n`);
        return 0;
      case 'start':
        extra(1);
        return await cmdStart(parsed, io);
      case 'mcp':
        extra(1);
        return await cmdMcp(parsed, io);
      case 'entry':
        extra(4);
        return await cmdEntry(parsed, io);
      case 'race':
        return await cmdRace(parsed, io);
      case 'gauntlet':
        extra(2);
        return await cmdGauntlet(parsed, io);
      case 'standings':
        extra(1);
        return await cmdStandings(parsed, io);
      case 'verify':
        extra(2);
        return await cmdVerify(parsed, io);
      case 'bench':
        // Phase 7 wires the protocol runner here, on top of Paddock.timeTrialScore,
        // the gauntlet, and PADDOCK_STANDARD_V1.
        io.stderr(
          'paddock bench: the Paddock Standard v1 runner is not built yet. ' +
            'Use `paddock standings` for time-trial scores, ratings, and gap closed.\n',
        );
        return 2;
      default:
        throw new UsageError(`unknown command "${command}"`);
    }
  } catch (err) {
    if (err instanceof UsageError) {
      io.stderr(`paddock ${command}: ${err.message}\n\n${USAGE}\n`);
      return 1;
    }
    if (err instanceof CliFailure) {
      io.stderr(`paddock ${command}: ${err.message}\n`);
      return 1;
    }
    throw err;
  }
}
