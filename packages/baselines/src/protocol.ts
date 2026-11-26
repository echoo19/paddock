/**
 * Loads the ruleset, the public tracks, and the Paddock Standard v1 held-out
 * tracks, and computes the content hashes the evaluation cache is keyed by.
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PADDOCK_STANDARD_V1, parse, type Ruleset, type Track } from '@paddock/shared';
import type { SimEngine } from '@paddock/shared';

/** The repo root: the directory holding pnpm-workspace.yaml, found from this file. */
export function repoRoot(): string {
  let dir = dirname(fileURLToPath(import.meta.url));
  for (;;) {
    if (existsSync(join(dir, 'pnpm-workspace.yaml'))) return dir;
    const parent = dirname(dir);
    if (parent === dir) throw new Error('could not find the repo root (pnpm-workspace.yaml)');
    dir = parent;
  }
}

/** Keys sorted at every level; undefined dropped. The same rule the server hashes entries by. */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(sortKeys(value));
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value).sort()) {
      const v = (value as Record<string, unknown>)[key];
      if (v !== undefined) out[key] = sortKeys(v);
    }
    return out;
  }
  return value;
}

export function sha256Hex(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

export function contentHash(value: unknown): string {
  return sha256Hex(canonicalJson(value));
}

export const RULESET_PATH = (): string => join(repoRoot(), 'rules', 'paddock-gt-v1.json');

export function loadRuleset(path: string = RULESET_PATH()): Ruleset {
  return parse('ruleset', JSON.parse(readFileSync(resolve(path), 'utf8')));
}

/** A track with what the harness needs to know about it. */
export interface TrackRef {
  id: string;
  name: string;
  kind: string;
  heldOut: boolean;
  track: Track;
  hash: string;
}

function ref(track: Track, heldOut: boolean): TrackRef {
  return {
    id: track.id,
    name: track.name,
    kind: track.kind,
    heldOut,
    track,
    hash: contentHash(track),
  };
}

/** Every file in tracks/, sorted by track id (the protocol's public order). */
export function loadPublicTracks(dir: string = join(repoRoot(), 'tracks')): TrackRef[] {
  const tracks = readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .map((f) => parse('track', JSON.parse(readFileSync(join(dir, f), 'utf8'))));
  tracks.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return tracks.map((t) => ref(t, false));
}

export function loadHeldOutTracks(sim: SimEngine): TrackRef[] {
  return PADDOCK_STANDARD_V1.held_out_seeds.map((seed) => ref(sim.generateTrack(seed), true));
}

/** The protocol's eight tracks: public first, then held-out in scoring order. */
export function loadProtocolTracks(sim: SimEngine): TrackRef[] {
  return [...loadPublicTracks(), ...loadHeldOutTracks(sim)];
}

export const TT = PADDOCK_STANDARD_V1.time_trial;

/** The public track of each character, by the track file's `kind`. */
export function trackByKind(tracks: readonly TrackRef[], kind: string): TrackRef {
  const t = tracks.find((x) => x.kind === kind);
  if (!t) throw new Error(`no public track of kind ${kind}`);
  return t;
}
