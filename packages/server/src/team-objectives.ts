/**
 * A best known time only answers the exact setup it was recorded for: simulator version, ruleset
 * hash, lap count, and each track's content hash. Null means no progress figure.
 */
import { bestKnownRecord, kitCarDesign } from '@gt3/baselines';
import type { Design, Ruleset } from '@gt3/shared';

export interface BestKnownQuery {
  objective: 'shakedown' | 'build';
  laps: number;
  tracks: { track_id: string; hash: string }[];
  ruleset_hash: string;
  sim_version: string;
}

export interface TeamObjectives {
  kitCarDesign(reference: Design, ruleset: Ruleset): Design;
  bestKnownTime(query: BestKnownQuery): number | null;
}

/** Also checks the record's tracks against the tracks the session was pinned to. */
export function baselinesBestKnown(query: BestKnownQuery): number | null {
  const record = bestKnownRecord({
    trackIds: query.tracks.map((t) => t.track_id),
    laps: query.laps,
    rulesetHash: query.ruleset_hash,
    simVersion: query.sim_version,
  });
  if (!record) return null;
  const pinned = new Map(query.tracks.map((t) => [t.track_id, t.hash]));
  if (record.tracks.length !== pinned.size) return null;
  if (!record.tracks.every((t) => pinned.get(t.id) === t.hash)) return null;
  return record.total_s;
}

export const DEFAULT_OBJECTIVES: TeamObjectives = {
  kitCarDesign: () => kitCarDesign(),
  bestKnownTime: baselinesBestKnown,
};

/** (start - final) / (start - best). Null without a best time, or when the start is not slower. */
export function progressShare(
  start_s: number,
  final_s: number,
  best_s: number | null,
): number | null {
  if (best_s === null) return null;
  const us = (s: number): number => Math.round(s * 1e6);
  const available = us(start_s) - us(best_s);
  if (available <= 0) return null;
  return (us(start_s) - us(final_s)) / available;
}
