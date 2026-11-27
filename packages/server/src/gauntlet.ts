/**
 * The gauntlet schedule (docs/API.md, "Gauntlet"): a pure function of the
 * entry, the set of active entry ids, the public track ids, and the protocol's
 * schedule version, seeds per track, field size, laps, and contact.
 */
import { GT3_STANDARD_V1 } from '@gt3/shared';
import { hashU32, sha256Hex } from './util.js';

export interface GauntletParams {
  schedule_version: number;
  seeds_per_track: number;
  field_size: number;
  laps: number;
  contact: boolean;
}

export const DEFAULT_GAUNTLET_PARAMS: GauntletParams = { ...GT3_STANDARD_V1.gauntlet };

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

/**
 * Opponents rotate through the garage in a hash-derived order: race r takes
 * the next `field - 1` of them, wrapping around. The schedule has one race per
 * public track per seed index; when that is not enough to meet every other
 * active entry at least once, extra races are appended (cycling the tracks,
 * with further seed indexes) until the union of opponents is the whole garage.
 */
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
  if (trackIds.length === 0) return [];
  // The prefix keeps the working title, so the schedule did not move with the rename.
  const prefix = `paddock-gauntlet-v${params.schedule_version}|${entryId}|${garage.join(',')}`;
  const others = garage.filter((id) => id !== entryId);
  const orderKeys = new Map(others.map((id) => [id, sha256Hex(`${prefix}|order|${id}`)]));
  const rotation = [...others].sort(byKey(orderKeys));
  const perRace = Math.min(params.field_size, garage.length) - 1;
  const base = trackIds.length * params.seeds_per_track;
  const needed = perRace > 0 ? Math.ceil(rotation.length / perRace) : 0;
  const total = Math.max(base, needed);

  const races: ScheduledRace[] = [];
  for (let r = 0; r < total; r++) {
    let trackId: string;
    let index: number;
    if (r < base) {
      trackId = trackIds[Math.floor(r / params.seeds_per_track)] as string;
      index = r % params.seeds_per_track;
    } else {
      const extra = r - base;
      trackId = trackIds[extra % trackIds.length] as string;
      index = params.seeds_per_track + Math.floor(extra / trackIds.length);
    }
    const opponents: string[] = [];
    for (let j = 0; j < perRace; j++) {
      opponents.push(rotation[(r * perRace + j) % rotation.length] as string);
    }
    const field = [entryId, ...new Set(opponents)];
    const h = sha256Hex(`${prefix}|${trackId}|${index}`);
    const gridKeys = new Map(field.map((id) => [id, sha256Hex(`${h}|grid|${id}`)]));
    races.push({
      track_id: trackId,
      index,
      entry_ids: field.sort(byKey(gridKeys)),
      seed: hashU32(`${h}|seed`),
      laps: params.laps,
      contact: params.contact,
    });
  }
  return races;
}

/** Grid order for a manual race: the entries sorted by a hash of the seed and id (the label keeps the working title). */
export function seededGrid(entryIds: readonly string[], seed: number): string[] {
  const keys = new Map(entryIds.map((id) => [id, sha256Hex(`paddock-grid-1|${seed}|${id}`)]));
  return [...entryIds].sort(byKey(keys));
}
