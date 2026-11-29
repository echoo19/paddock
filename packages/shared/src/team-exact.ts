/**
 * Exact arithmetic for the analysis (SPEC "Reading the models", Terms): scores and times are compared in
 * whole millionths, and means, shares and Brier scores are computed exactly from those and rounded half up
 * to the millionth. A mean with nothing behind it is null. Browser-safe.
 */

/** A value in whole millionths. */
export const toM = (x: number): number => Math.round(x * 1e6);

/** n / d rounded half up to an integer (toward +infinity on a tie), d > 0. */
export function divHalfUp(n: bigint, d: bigint): bigint {
  const num = 2n * n + d;
  const den = 2n * d;
  let q = num / den;
  if (num % den !== 0n && num < 0n) q -= 1n;
  return q;
}

/** n / d of millionths as a number rounded half up to the millionth; null when d is 0. */
export function ratioM(n: bigint, d: bigint): number | null {
  if (d === 0n) return null;
  return Number(divHalfUp(n, d)) / 1e6;
}

/** The mean of values given in millionths, rounded half up to the millionth; null when empty. */
export function meanM(valuesM: readonly number[]): number | null {
  if (valuesM.length === 0) return null;
  let sum = 0n;
  for (const v of valuesM) sum += BigInt(v);
  return ratioM(sum, BigInt(valuesM.length));
}

/** A mean with how many values it is over. */
export function meanN(valuesM: readonly number[]): { mean: number | null; n: number } {
  return { mean: meanM(valuesM), n: valuesM.length };
}

/** A share in [0, 1], hits over of, rounded half up to the millionth; null when of is 0. */
export function shareM(hits: number, of: number): number | null {
  return of === 0 ? null : ratioM(BigInt(hits) * 1_000_000n, BigInt(of));
}

/** The report's rate shape: the plain quotient, as every rate of the report gives it. */
export function rateOf(
  hits: number,
  of: number,
): { hits: number; of: number; rate: number | null } {
  return { hits, of, rate: of === 0 ? null : hits / of };
}

/** An exact fraction of millionths, for a mean of means. */
export interface Frac {
  n: bigint;
  d: bigint;
}

/** The exact mean of a list of values in millionths, as a fraction. */
export function fracMean(valuesM: readonly number[]): Frac {
  let sum = 0n;
  for (const v of valuesM) sum += BigInt(v);
  return { n: sum, d: BigInt(valuesM.length) };
}

/** The mean of several exact fractions, each counted once, rounded half up to the millionth. */
export function meanOfFracs(fracs: readonly Frac[]): number | null {
  if (fracs.length === 0) return null;
  let n = 0n;
  let d = 1n;
  for (const f of fracs) {
    n = n * f.d + f.n * d;
    d = d * f.d;
  }
  return ratioM(n, d * BigInt(fracs.length));
}
