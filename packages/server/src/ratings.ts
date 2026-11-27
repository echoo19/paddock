/**
 * Race rating: a Bradley-Terry fit on the Elo scale (docs/API.md, "Race
 * rating"). A pure function of the races passed in. Order-independent: races
 * are deduplicated by result_hash and folded into pairwise totals, and the
 * iteration visits entries in id order, so the same set of results always gives
 * the same numbers to the last digit.
 */
import { PADDOCK_STANDARD_V1 } from '@paddock/shared';

export interface RatedRace {
  result_hash: string;
  /** car ids (entry ids) in finishing order, winner first. */
  order: string[];
}

export interface RatingParams {
  base: number;
  scale: number;
  prior_games: number;
  iterations: number;
}

export interface EntryRating {
  rating: number;
  rated_races: number;
}

export const DEFAULT_RATING_PARAMS: RatingParams = {
  base: PADDOCK_STANDARD_V1.rating.base,
  scale: PADDOCK_STANDARD_V1.rating.scale,
  prior_games: PADDOCK_STANDARD_V1.rating.prior_games,
  iterations: PADDOCK_STANDARD_V1.rating.iterations,
};

/**
 * Ratings for every entry in `active` that appears in at least one counted
 * race. A race counts if every car in it is active. Entries without counted
 * races get no rating.
 */
export function computeRatings(
  races: readonly RatedRace[],
  active: ReadonlySet<string>,
  params: RatingParams = DEFAULT_RATING_PARAMS,
): Map<string, EntryRating> {
  const unique = new Map<string, RatedRace>();
  for (const race of races) {
    if (race.order.length < 2) continue;
    if (!race.order.every((id) => active.has(id))) continue;
    if (!unique.has(race.result_hash)) unique.set(race.result_hash, race);
  }
  const counted = [...unique.values()].sort((a, b) =>
    a.result_hash < b.result_hash ? -1 : a.result_hash > b.result_hash ? 1 : 0,
  );

  const ids = [...new Set(counted.flatMap((r) => r.order))].sort();
  const index = new Map(ids.map((id, i) => [id, i]));
  const n = ids.length;
  if (n === 0) return new Map();

  // wins[i][j]: weighted games i won against j.
  const wins = Array.from({ length: n }, () => new Float64Array(n));
  const raceCount = new Array<number>(n).fill(0);
  for (const race of counted) {
    const weight = 1 / (race.order.length - 1);
    const idx = race.order.map((id) => index.get(id) as number);
    for (let a = 0; a < idx.length; a++) {
      const ia = idx[a] as number;
      raceCount[ia] = (raceCount[ia] ?? 0) + 1;
      for (let b = a + 1; b < idx.length; b++) {
        const row = wins[ia] as Float64Array;
        const ib = idx[b] as number;
        row[ib] = (row[ib] ?? 0) + weight;
      }
    }
  }

  // Total wins per entry and games per pair, including the prior: prior_games
  // wins and prior_games losses against an anchor of strength 1.
  const prior = params.prior_games;
  const totalWins = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    let w = prior;
    const row = wins[i] as Float64Array;
    for (let j = 0; j < n; j++) w += row[j] as number;
    totalWins[i] = w;
  }

  let strength = new Float64Array(n).fill(1);
  for (let iter = 0; iter < params.iterations; iter++) {
    const next = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      const si = strength[i] as number;
      const rowI = wins[i] as Float64Array;
      // Anchor games: 2 * prior of them, anchor strength 1.
      let denom = (2 * prior) / (si + 1);
      for (let j = 0; j < n; j++) {
        if (j === i) continue;
        const games = (rowI[j] as number) + ((wins[j] as Float64Array)[i] as number);
        if (games > 0) denom += games / (si + (strength[j] as number));
      }
      next[i] = (totalWins[i] as number) / denom;
    }
    strength = next;
  }

  const out = new Map<string, EntryRating>();
  ids.forEach((id, i) => {
    const rating = params.base + params.scale * Math.log10(strength[i] as number);
    out.set(id, { rating: Math.round(rating * 10) / 10, rated_races: raceCount[i] ?? 0 });
  });
  return out;
}
