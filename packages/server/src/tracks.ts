import {
  validateAs,
  formatIssues,
  type SimEngine,
  type Track,
  type TrackGeometry,
  type TrackSummary,
} from '@paddock/shared';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { canonicalJson, errorMessage, sha256Hex } from './util.js';

export interface LoadedTrack {
  track: Track;
  geometry: TrackGeometry;
  summary: TrackSummary;
  heldOut: boolean;
  /** sha256 of the canonical track JSON; part of every cache key. */
  hash: string;
}

export type Logger = (message: string) => void;

function summarize(track: Track, geometry: TrackGeometry, heldOut: boolean): TrackSummary {
  const summary: TrackSummary = {
    id: track.id,
    name: track.name,
    kind: track.kind,
    held_out: heldOut,
    length_m: geometry.length_m,
    width_m: geometry.width_m,
    corner_count: geometry.corners.length,
  };
  if (track.description !== undefined) summary.description = track.description;
  if (track.default_laps !== undefined) summary.default_laps = track.default_laps;
  return summary;
}

/**
 * Public tracks are every *.json file in the tracks directory, sorted by track
 * id. Held-out tracks are generateTrack(seed) for the protocol's seeds, built
 * on first use.
 */
export class TrackCatalog {
  private publicList: LoadedTrack[] = [];
  private heldOutList: LoadedTrack[] | undefined;

  constructor(
    private readonly sim: SimEngine,
    private readonly tracksDir: string,
    private readonly heldOutSeeds: readonly number[],
    private readonly log: Logger,
  ) {
    this.reload();
  }

  reload(): void {
    const loaded: LoadedTrack[] = [];
    const seen = new Set<string>();
    const files = existsSync(this.tracksDir)
      ? readdirSync(this.tracksDir)
          .filter((f) => f.endsWith('.json'))
          .sort()
      : [];
    for (const file of files) {
      const path = join(this.tracksDir, file);
      try {
        const raw: unknown = JSON.parse(readFileSync(path, 'utf8'));
        const parsed = validateAs('track', raw);
        if (!parsed.ok) throw new Error(`not a Track:\n${formatIssues(parsed.errors)}`);
        const track = parsed.value;
        if (seen.has(track.id)) throw new Error(`duplicate track id "${track.id}"`);
        if (track.kind === 'generated') throw new Error('public tracks cannot be kind generated');
        seen.add(track.id);
        loaded.push(this.load(track, false));
      } catch (err) {
        this.log(`Skipping track file ${path}: ${errorMessage(err)}`);
      }
    }
    loaded.sort((a, b) => (a.track.id < b.track.id ? -1 : a.track.id > b.track.id ? 1 : 0));
    this.publicList = loaded;
    this.heldOutList = undefined;
  }

  private load(track: Track, heldOut: boolean): LoadedTrack {
    const geometry = this.sim.trackGeometry(track);
    return {
      track,
      geometry,
      summary: summarize(track, geometry, heldOut),
      heldOut,
      hash: sha256Hex(canonicalJson(track)),
    };
  }

  publicTracks(): LoadedTrack[] {
    return this.publicList;
  }

  heldOutTracks(): LoadedTrack[] {
    if (!this.heldOutList) {
      const list: LoadedTrack[] = [];
      for (const seed of this.heldOutSeeds) {
        try {
          const track = this.sim.generateTrack(seed);
          if (this.publicList.some((t) => t.track.id === track.id)) {
            throw new Error(`generated id "${track.id}" collides with a public track`);
          }
          list.push(this.load(track, true));
        } catch (err) {
          this.log(`Could not build held-out track for seed ${seed}: ${errorMessage(err)}`);
        }
      }
      this.heldOutList = list;
    }
    return this.heldOutList;
  }

  /** Public tracks then held-out tracks: the protocol's scoring order. */
  protocolTracks(): LoadedTrack[] {
    return [...this.publicTracks(), ...this.heldOutTracks()];
  }

  get(id: string, opts: { heldOut: boolean }): LoadedTrack | undefined {
    const pub = this.publicList.find((t) => t.track.id === id);
    if (pub) return pub;
    if (!opts.heldOut) return undefined;
    return this.heldOutTracks().find((t) => t.track.id === id);
  }
}
