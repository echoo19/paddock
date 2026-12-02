// Exact arithmetic for the analysis: values are compared in whole millionths, and means, shares and
// Brier scores are computed exactly and rounded half up to the millionth. An empty mean is null.

export const toM = (x: number): number => Math.round(x * 1e6);

/** n / d rounded half up to an integer (toward +infinity on a tie), d > 0. */
export function divHalfUp(n: bigint, d: bigint): bigint {
  const num = 2n * n + d;
  const den = 2n * d;
  let q = num / den;
  if (num % den !== 0n && num < 0n) q -= 1n;
  return q;
}

export function ratioM(n: bigint, d: bigint): number | null {
  if (d === 0n) return null;
  return Number(divHalfUp(n, d)) / 1e6;
}

export function meanM(valuesM: readonly number[]): number | null {
  if (valuesM.length === 0) return null;
  let sum = 0n;
  for (const v of valuesM) sum += BigInt(v);
  return ratioM(sum, BigInt(valuesM.length));
}

export function meanN(valuesM: readonly number[]): { mean: number | null; n: number } {
  return { mean: meanM(valuesM), n: valuesM.length };
}

export function shareM(hits: number, of: number): number | null {
  return of === 0 ? null : ratioM(BigInt(hits) * 1_000_000n, BigInt(of));
}

/** The report's rates are the plain quotient, not rounded. */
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

export function fracMean(valuesM: readonly number[]): Frac {
  let sum = 0n;
  for (const v of valuesM) sum += BigInt(v);
  return { n: sum, d: BigInt(valuesM.length) };
}

/** Each fraction counts once, whatever its denominator. */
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
