/**
 * The gauntlet schedule (docs/API.md, "Gauntlet"): a pure function of the
 * entry, the set of active entry ids, the public track ids, and the protocol's
 * schedule version, seeds per track, field size, laps, and contact.
 */
import { PADDOCK_STANDARD_V1 } from '@paddock/shared';
import { hashU32, sha256Hex } from './util.js';

export interface GauntletParams {
  schedule_version: number;
  seeds_per_track: number;
  field_size: number;
  laps: number;
  contact: boolean;
}

export const DEFAULT_GAUNTLET_PARAMS: GauntletParams = { ...PADDOCK_STANDARD_V1.gauntlet };

export interface ScheduledRace {
  track_id: string;
  index: number;
  /** Grid order, pole first. */
  entry_ids: string[];
  seed: number;
  laps: number;
  contact: boolean;
}

function byKey(keys: Map<string, string>) {
  return (a: string, b: string): number => {
    const ka = keys.get(a) as string;
    const kb = keys.get(b) as string;
    if (ka !== kb) return ka < kb ? -1 : 1;
    return a < b ? -1 : a > b ? 1 : 0;
  };
}

export function gauntletSchedule(
  entryId: string,
  activeIds: readonly string[],
  trackIds: readonly string[],
  params: GauntletParams = DEFAULT_GAUNTLET_PARAMS,
): ScheduledRace[] {
  const garage = [...new Set(activeIds)].sort();
  if (!garage.includes(entryId)) {
    throw new Error(`entry ${entryId} is not in the active garage`);
  }
  const others = garage.filter((id) => id !== entryId);
  const fieldSize = Math.min(params.field_size, garage.length);
  const races: ScheduledRace[] = [];
  for (const trackId of trackIds) {
    for (let i = 0; i < params.seeds_per_track; i++) {
      const h = sha256Hex(
        `paddock-gauntlet-v${params.schedule_version}|${entryId}|${garage.join(',')}|${trackId}|${i}`,
      );
      const oppKeys = new Map(others.map((id) => [id, sha256Hex(`${h}|opp|${id}`)]));
      const opponents = [...others].sort(byKey(oppKeys)).slice(0, fieldSize - 1);
      const field = [entryId, ...opponents];
      const gridKeys = new Map(field.map((id) => [id, sha256Hex(`${h}|grid|${id}`)]));
      races.push({
        track_id: trackId,
        index: i,
        entry_ids: field.sort(byKey(gridKeys)),
        seed: hashU32(`${h}|seed`),
        laps: params.laps,
        contact: params.contact,
      });
    }
  }
  return races;
}

/** Grid order for a manual race: the entries sorted by a hash of the seed and id. */
export function seededGrid(entryIds: readonly string[], seed: number): string[] {
  const keys = new Map(entryIds.map((id) => [id, sha256Hex(`paddock-grid-1|${seed}|${id}`)]));
  return [...entryIds].sort(byKey(keys));
}
