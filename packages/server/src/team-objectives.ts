/**
 * The two objectives of a team session (SPEC "Working together", Objective):
 * `shakedown` starts from the reference car, `build` from the kit car, and
 * progress is measured toward the best car Paddock knows for the same tracks,
 * laps, ruleset and simulator.
 *
 * Both come from @paddock/baselines (`kitCarDesign()`, a fixed design, and
 * `bestKnownRecord(...)`, read from its recorded optimizer runs), through this
 * one small interface so tests and the server's options can inject their own.
 *
 * A best known time answers only the exact setup it was recorded for: the
 * simulator version, the ruleset content hash, the lap count, and the set of
 * public tracks with each track's content hash. The baselines check the hashes
 * against the repository's tracks; the server also checks them against the
 * tracks the session was pinned to, so a server run on other track files gets
 * null. Null means no progress figure. The best known car is the same for both
 * objectives, so the objective is not part of the key.
 */
import { bestKnownRecord, kitCarDesign } from '@paddock/baselines';
import type { Design, Ruleset } from '@paddock/shared';

export interface BestKnownQuery {
  objective: 'shakedown' | 'build';
  laps: number;
  /** The public tracks the session runs on, by id with the hash of each track file. */
  tracks: { track_id: string; hash: string }[];
  ruleset_hash: string;
  sim_version: string;
}

export interface TeamObjectives {
  /** The kit car: a legal, bare car well under the budget cap. Cosmetics are the server's to set. */
  kitCarDesign(reference: Design, ruleset: Ruleset): Design;
  /** The best known car's total time over the given tracks, or null when there is none for this setup. */
  bestKnownTime(query: BestKnownQuery): number | null;
}

/** The best known time from the baselines' records, for exactly the session's setup, or null. */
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

/** progress.share: (start - final) / (start - best). Null without a best time, or when the start is not slower. */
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
