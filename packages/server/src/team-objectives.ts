/**
 * The two objectives of a team session (SPEC "Working together", Objective):
 * `shakedown` starts from the reference car, `build` from the kit car, and
 * progress is measured toward the best car Paddock knows for the same tracks,
 * laps, ruleset and objective.
 *
 * Both come through this one small interface so tests (and the server's
 * options) can inject them. The kit car and the best known times belong to
 * the baselines (`kitCarDesign()` and `bestKnownTime(...)` in
 * @paddock/baselines); until they are wired in, the default kit car is a
 * stand-in built here from the reference car, and there are no best known
 * times, so progress has a null share.
 */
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

/**
 * The stand-in kit car: the reference chassis and gearing with the cheapest engine, no aero, the smallest
 * brakes and hard narrow tires. Legal under the ruleset and far under its cap.
 */
export function standInKitCar(reference: Design, ruleset: Ruleset): Design {
  const d = structuredClone(reference);
  const engineMin = ruleset.limits.engine_tier[0];
  const brakeMin = ruleset.limits.brake_tier[0];
  d.powertrain = { ...d.powertrain, engine_tier: engineMin };
  d.aero = { ...d.aero, splitter_pct: 0, rear_wing_pct: 0 };
  d.brakes = { ...d.brakes, size_tier: brakeMin };
  d.tires = { ...d.tires, compound: 'hard', width: 'narrow' };
  return d;
}

export const DEFAULT_OBJECTIVES: TeamObjectives = {
  kitCarDesign: standInKitCar,
  bestKnownTime: () => null,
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
