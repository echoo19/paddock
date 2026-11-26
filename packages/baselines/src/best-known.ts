/**
 * The best known total time for a setup: the best car Paddock's own optimizer
 * has found for a set of tracks, a lap count, a ruleset and a simulator. A
 * team session's progress is measured against it.
 *
 * Two recorded sources are read, and nothing is computed at call time:
 *
 * - `data/balance.json`: the balance run's public winner (the three public
 *   tracks at the protocol's laps), stamped with the simulator version and the
 *   ruleset content hash it was computed under.
 * - `data/best-known.json`: optimizer runs made for the team sessions' setup
 *   (the public tracks at TEAM_DEFAULTS.laps), one record per simulator and
 *   ruleset, written by `cli.js best-known`.
 *
 * A record answers a query only when its simulator version, ruleset hash, lap
 * count and track set (by id, and by the content hash of each track file as it
 * is now) all match exactly. Anything else is `null`: a number is never carried
 * over to another simulator, ruleset, track set or lap count. When several
 * records match, the fastest is the best known.
 *
 * Seeds are not part of the key: the standard driver ignores the seed in a
 * time trial (it drives the same way for every seed), so a time trial's total
 * time is the same at every seed. The test suite checks that on the kit car.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Design, Ruleset } from '@paddock/shared';
import { pkgDir } from './files.js';
import type { Evaluator } from './harness.js';
import { DEFAULT_CONFIG, optimizeUnlimited } from './optimizer.js';
import { loadPublicTracks, TT, type TrackRef } from './protocol.js';
import { performanceOnly } from './space.js';

export interface BestKnownQuery {
  trackIds: readonly string[];
  laps: number;
  rulesetHash: string;
  simVersion: string;
}

/** One recorded optimizer result, as `bestKnownTime` matches it. */
export interface BestKnownRecord {
  /** Where it was read from, for reports. */
  source: string;
  sim_version: string;
  ruleset_hash: string;
  laps: number;
  /** The tracks it was scored on, with the content hash of each track file at the time. */
  tracks: { id: string; hash: string }[];
  /** Sum of the per-track scored times (a DNF scores the full limit), seconds. */
  total_s: number;
  design: Design;
}

/** The format of `data/best-known.json`. */
export interface BestKnownFile {
  format: 'paddock-best-known-1';
  records: (BestKnownRecord & {
    ruleset_id: string;
    /** The time-trial seed the runs used. Time trials do not depend on it. */
    run_seed: number;
    per_track: { track_id: string; scored_s: number; status: string }[];
    search: Record<string, unknown>;
  })[];
}

export const BEST_KNOWN_FORMAT = 'paddock-best-known-1';
export const BEST_KNOWN_PATH = (): string => join(pkgDir(), 'data', 'best-known.json');
const BALANCE_PATH = (): string => join(pkgDir(), 'data', 'balance.json');

/** The balance data's fields this module reads; the full type is in balance.ts. */
interface BalanceSlice {
  sim_version?: string;
  ruleset_hash?: string;
  protocol?: { laps?: number; tracks?: { id: string; held_out: boolean; hash: string }[] };
  winners?: { public?: { total_s?: number; design?: Design } };
}

/** The balance run's public winner as a record, or null if the file lacks any field it needs. */
export function balanceRecord(data: BalanceSlice, source = 'balance.json'): BestKnownRecord | null {
  const w = data.winners?.public;
  const tracks = data.protocol?.tracks?.filter((t) => !t.held_out);
  if (
    typeof data.sim_version !== 'string' ||
    typeof data.ruleset_hash !== 'string' ||
    typeof data.protocol?.laps !== 'number' ||
    !tracks?.length ||
    typeof w?.total_s !== 'number' ||
    !w.design
  )
    return null;
  return {
    source,
    sim_version: data.sim_version,
    ruleset_hash: data.ruleset_hash,
    laps: data.protocol.laps,
    tracks: tracks.map((t) => ({ id: t.id, hash: t.hash })),
    total_s: w.total_s,
    design: w.design,
  };
}

/** Every recorded result in the package's data files. */
export function recordedBestKnown(): BestKnownRecord[] {
  const out: BestKnownRecord[] = [];
  if (existsSync(BALANCE_PATH())) {
    const r = balanceRecord(JSON.parse(readFileSync(BALANCE_PATH(), 'utf8')) as BalanceSlice);
    if (r) out.push(r);
  }
  if (existsSync(BEST_KNOWN_PATH())) {
    const file = JSON.parse(readFileSync(BEST_KNOWN_PATH(), 'utf8')) as BestKnownFile;
    if (file.format !== BEST_KNOWN_FORMAT)
      throw new Error(`${BEST_KNOWN_PATH()}: unknown format ${String(file.format)}`);
    for (const r of file.records) out.push({ ...r, source: 'best-known.json' });
  }
  return out;
}

/** A track set as a sorted list of ids, or null if an id repeats (that is not a set). */
function trackSet(ids: readonly string[]): string[] | null {
  const sorted = [...ids].sort();
  for (let i = 1; i < sorted.length; i++) if (sorted[i] === sorted[i - 1]) return null;
  return sorted;
}

/**
 * The fastest record that matches the query exactly, or null. `currentTrackHashes`
 * maps a track id to the content hash of that track as it is now; a record whose
 * track differs from it, or names a track it does not know, does not match.
 */
export function lookupBestKnown(
  records: readonly BestKnownRecord[],
  q: BestKnownQuery,
  currentTrackHashes: ReadonlyMap<string, string>,
): BestKnownRecord | null {
  const want = trackSet(q.trackIds);
  if (!want || want.length === 0) return null;
  let best: BestKnownRecord | null = null;
  for (const r of records) {
    if (r.sim_version !== q.simVersion || r.ruleset_hash !== q.rulesetHash) continue;
    if (r.laps !== q.laps) continue;
    const have = trackSet(r.tracks.map((t) => t.id));
    if (!have || have.join('\n') !== want.join('\n')) continue;
    if (!r.tracks.every((t) => currentTrackHashes.get(t.id) === t.hash)) continue;
    if (!Number.isFinite(r.total_s)) continue;
    if (!best || r.total_s < best.total_s) best = r;
  }
  return best;
}

let cache: { records: BestKnownRecord[]; hashes: Map<string, string> } | null = null;

function loaded(): { records: BestKnownRecord[]; hashes: Map<string, string> } {
  if (!cache) {
    cache = {
      records: recordedBestKnown(),
      hashes: new Map(loadPublicTracks().map((t) => [t.id, t.hash])),
    };
  }
  return cache;
}

/** The best known record for exactly this setup, or null. */
export function bestKnownRecord(q: BestKnownQuery): BestKnownRecord | null {
  const { records, hashes } = loaded();
  return lookupBestKnown(records, q, hashes);
}

/** Same setup: simulator, ruleset, laps, and track set with the same track contents. */
function sameSetup(a: BestKnownRecord, b: BestKnownRecord): boolean {
  const key = (r: BestKnownRecord): string =>
    JSON.stringify([
      r.sim_version,
      r.ruleset_hash,
      r.laps,
      [...r.tracks].sort((x, y) => (x.id < y.id ? -1 : 1)).map((t) => [t.id, t.hash]),
    ]);
  return key(a) === key(b);
}

/**
 * Adds a record to the file's records: it replaces a record of the same setup
 * only when it is faster, so re-running a search never makes the best known worse.
 */
export function mergeRecord(
  file: BestKnownFile,
  rec: BestKnownFile['records'][number],
): BestKnownFile {
  const same = file.records.find((r) => sameSetup(r, rec));
  if (same && same.total_s <= rec.total_s) return file;
  return {
    format: BEST_KNOWN_FORMAT,
    records: [...file.records.filter((r) => !sameSetup(r, rec)), rec],
  };
}

export interface BestKnownSearch {
  evaluator: Evaluator;
  ruleset: Ruleset;
  tracks: readonly TrackRef[];
  laps: number;
  /** The optimizer's seed. */
  seed: number;
  /** Known designs merged into the search (re-scored under this simulator, never trusted). */
  inject: readonly { label: string; design: Design }[];
  log?: (m: string) => void;
}

/** Runs the unlimited optimizer for one setup and returns the record it found. */
export async function searchBestKnown(
  o: BestKnownSearch,
): Promise<BestKnownFile['records'][number]> {
  const runSeed = TT.seed;
  const r = await optimizeUnlimited({
    evaluator: o.evaluator,
    ruleset: o.ruleset,
    tracks: o.tracks,
    seed: o.seed,
    laps: o.laps,
    runSeed,
    inject: o.inject.map((x) => performanceOnly(x.design)),
    ...(o.log ? { log: o.log } : {}),
  });
  return {
    source: 'best-known.json',
    sim_version: o.evaluator.simVersion,
    ruleset_id: o.ruleset.id,
    ruleset_hash: o.evaluator.rulesetHash,
    laps: o.laps,
    run_seed: runSeed,
    tracks: o.tracks.map((t) => ({ id: t.id, hash: t.hash })),
    total_s: r.total_s,
    per_track: r.perTrack.map((p) => ({
      track_id: p.track_id,
      scored_s: p.scored_s,
      status: p.run.status,
    })),
    design: r.best,
    search: {
      optimizer: 'optimizeUnlimited',
      seed: o.seed,
      config: DEFAULT_CONFIG,
      injected: o.inject.map((x) => x.label),
      generations: r.generations,
      designs_evaluated: r.designsEvaluated,
      polish_passes: r.polishPasses,
      restart_bests: r.restartBests,
      phases: r.phases,
    },
  };
}

/**
 * The best known total time in seconds over `trackIds` at `laps` laps under the
 * ruleset with content hash `rulesetHash` and simulator `simVersion`, or null
 * when no optimizer result is recorded for exactly that setup.
 */
export function bestKnownTime(q: BestKnownQuery): number | null {
  return bestKnownRecord(q)?.total_s ?? null;
}
