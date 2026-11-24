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
export interface ProtocolTrackStatus {
  complete: boolean;
  /** Every reason the configured track set is incomplete. */
  problems: string[];
}

export class TrackCatalog {
  private publicList: LoadedTrack[] = [];
  private publicProblems: string[] = [];
  private heldOutList: LoadedTrack[] | undefined;
  private heldOutProblems: string[] = [];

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
    const problems: string[] = [];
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
        problems.push(`track file ${file}: ${errorMessage(err)}`);
        this.log(`Skipping track file ${path}: ${errorMessage(err)}`);
      }
    }
    if (files.length === 0) problems.push(`no public track files in ${this.tracksDir}`);
    loaded.sort((a, b) => (a.track.id < b.track.id ? -1 : a.track.id > b.track.id ? 1 : 0));
    this.publicList = loaded;
    this.publicProblems = problems;
    this.heldOutList = undefined;
    this.heldOutProblems = [];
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
      const problems: string[] = [];
      for (const seed of this.heldOutSeeds) {
        try {
          const track = this.sim.generateTrack(seed);
          const all = [...this.publicList, ...list];
          if (all.some((t) => t.track.id === track.id)) {
            throw new Error(`generated track id "${track.id}" is already used by another track`);
          }
          const loaded = this.load(track, true);
          if (all.some((t) => t.hash === loaded.hash)) {
            throw new Error(`generated track "${track.id}" is identical to another track`);
          }
          list.push(loaded);
        } catch (err) {
          problems.push(`held-out seed ${seed}: ${errorMessage(err)}`);
          this.log(`Could not build held-out track for seed ${seed}: ${errorMessage(err)}`);
        }
      }
      this.heldOutList = list;
      this.heldOutProblems = problems;
    }
    return this.heldOutList;
  }

  /**
   * Whether every configured track (each public file and each held-out seed)
   * produced a distinct usable track. A protocol score is only published when
   * this is complete.
   */
  protocolStatus(): ProtocolTrackStatus {
    this.heldOutTracks();
    const problems = [...this.publicProblems, ...this.heldOutProblems];
    return { complete: problems.length === 0, problems };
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
