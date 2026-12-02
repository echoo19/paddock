/**
 * The best known total time for a setup (tracks, laps, ruleset, simulator), from recorded
 * optimizer runs only: the balance run's public winner in data/balance.json and the team-setup
 * runs in data/best-known.json. A record matches only when simulator, ruleset hash, laps and
 * track contents all match exactly; a number is never carried over to another setup.
 *
 * Seeds are not part of the key: the standard driver drives a time trial the same way at every
 * seed. The test suite checks that on the kit car.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Design, Ruleset } from '@gt3/shared';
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

export interface BestKnownRecord {
  source: string;
  sim_version: string;
  ruleset_hash: string;
  laps: number;
  /** With each track file's content hash at the time. */
  tracks: { id: string; hash: string }[];
  /** Sum of scored times, seconds; a DNF scores the full limit. */
  total_s: number;
  design: Design;
}

export interface BestKnownFile {
  format: 'gt3-best-known-1';
  records: (BestKnownRecord & {
    ruleset_id: string;
    /** Time trials do not depend on it. */
    run_seed: number;
    per_track: { track_id: string; scored_s: number; status: string }[];
    search: Record<string, unknown>;
  })[];
}

export const BEST_KNOWN_FORMAT = 'gt3-best-known-1';
export const BEST_KNOWN_PATH = (): string => join(pkgDir(), 'data', 'best-known.json');
const BALANCE_PATH = (): string => join(pkgDir(), 'data', 'balance.json');

interface BalanceSlice {
  sim_version?: string;
  ruleset_hash?: string;
  protocol?: { laps?: number; tracks?: { id: string; held_out: boolean; hash: string }[] };
  winners?: { public?: { total_s?: number; design?: Design } };
}

/** Null if the file lacks a field it needs. */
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

/** Sorted ids, or null if an id repeats. */
function trackSet(ids: readonly string[]): string[] | null {
  const sorted = [...ids].sort();
  for (let i = 1; i < sorted.length; i++) if (sorted[i] === sorted[i - 1]) return null;
  return sorted;
}

/** A record whose track differs from `currentTrackHashes`, or is missing there, does not match. */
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

export function bestKnownRecord(q: BestKnownQuery): BestKnownRecord | null {
  const { records, hashes } = loaded();
  return lookupBestKnown(records, q, hashes);
}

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

/** Replaces a record of the same setup only when faster, so a rerun never makes it worse. */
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
  seed: number;
  /** Merged into the search and re-scored, never trusted. */
  inject: readonly { label: string; design: Design }[];
  log?: (m: string) => void;
}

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

/** Seconds, or null when nothing is recorded for exactly this setup. */
export function bestKnownTime(q: BestKnownQuery): number | null {
  return bestKnownRecord(q)?.total_s ?? null;
}
