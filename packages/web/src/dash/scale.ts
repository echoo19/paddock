/** Pure chart arithmetic: scales, ticks, direct labels, arcs, bar paths. */

export type Domain = readonly [number, number];

/** A zero-width domain maps to the middle of the range. */
export function linear(domain: Domain, range: Domain): (v: number) => number {
  const [d0, d1] = domain;
  const [r0, r1] = range;
  const span = d1 - d0;
  if (span === 0) return () => (r0 + r1) / 2;
  return (v) => r0 + ((v - d0) / span) * (r1 - r0);
}

export function extent(values: readonly (number | null | undefined)[]): Domain | null {
  let lo = Infinity;
  let hi = -Infinity;
  for (const v of values) {
    if (v === null || v === undefined || !Number.isFinite(v)) continue;
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  return lo === Infinity ? null : [lo, hi];
}

/** 1, 2, 2.5 or 5 times a power of ten; about `count` of them. */
export function niceTicks(min: number, max: number, count = 4): number[] {
  if (!Number.isFinite(min) || !Number.isFinite(max)) return [];
  if (min === max) return [min];
  const span = max - min;
  const raw = span / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => span / s <= count) ?? raw;
  const out: number[] = [];
  for (let v = Math.ceil(min / step - 1e-9) * step; v <= max + step * 1e-9; v += step)
    out.push(Number(v.toFixed(10)));
  return out;
}

/** Widened to the outer ticks, so the plot ends on a labelled line. */
export function niceDomain(min: number, max: number, count = 4): Domain {
  if (min === max) {
    const pad = Math.abs(min) * 0.1 || 1;
    return [min - pad, max + pad];
  }
  const span = max - min;
  const raw = span / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => span / s <= count) ?? raw;
  return [Math.floor(min / step + 1e-9) * step, Math.ceil(max / step - 1e-9) * step];
}

/** Always holds zero, so a bar's length is its value; negative bars grow the other way. */
export function zeroDomain(values: readonly number[], count = 4): Domain {
  const e = extent(values) ?? [0, 1];
  const lo = Math.min(0, e[0]);
  const hi = Math.max(0, e[1]);
  if (lo === 0 && hi === 0) return [0, 1];
  return niceDomain(lo, hi, count);
}

/** 0.05 apart needs two, 0.5 one, 5 none. */
export function tickDecimals(ticks: readonly number[]): number {
  if (ticks.length < 2) return 1;
  const step = Math.abs((ticks[1] ?? 0) - (ticks[0] ?? 0));
  return step > 0 ? Math.max(0, Math.ceil(-Math.log10(step) - 1e-9)) : 1;
}

/** 1,284 under ten thousand; 12.9K, 4.2M above. */
export function compact(n: number, digits = 1): string {
  const a = Math.abs(n);
  const sign = n < 0 ? '-' : '';
  const trim = (s: string) => s.replace(/\.0+$/, '');
  if (a >= 1e6) return `${sign}${trim((a / 1e6).toFixed(digits))}M`;
  if (a >= 1e4) return `${sign}${trim((a / 1e3).toFixed(digits))}K`;
  return n.toLocaleString('en-US', { maximumFractionDigits: a < 10 ? 2 : a < 100 ? 1 : 0 });
}

/** +1.2, -0.4, 0. */
export function signed(n: number, digits = 1): string {
  const s = Math.abs(n).toFixed(digits);
  if (Number(s) === 0) return (0).toFixed(digits);
  return `${n > 0 ? '+' : '-'}${s}`;
}

/**
 * The last point, plus the lowest and highest when they are other points (or, with `apart`, that
 * many points from it). Ascending indices; empty points are never labelled.
 */
export function directLabels(
  ys: readonly (number | null)[],
  opts: { last?: boolean; extremes?: boolean; apart?: number } = {},
): number[] {
  const { last = true, extremes = true, apart = 1 } = opts;
  const valid = ys
    .map((y, i) => (y === null || !Number.isFinite(y) ? -1 : i))
    .filter((i) => i >= 0);
  if (valid.length === 0) return [];
  const out: number[] = [];
  const far = (i: number) => out.every((j) => Math.abs(i - j) >= apart);
  if (last) out.push(valid[valid.length - 1]!);
  if (extremes && valid.length > 2) {
    let lo = valid[0]!;
    let hi = valid[0]!;
    for (const i of valid) {
      if (ys[i]! < ys[lo]!) lo = i;
      if (ys[i]! > ys[hi]!) hi = i;
    }
    for (const i of [lo, hi]) if (!out.includes(i) && far(i)) out.push(i);
  }
  return out.sort((a, b) => a - b);
}

/**
 * Ids that keep an end label, placed in the order given. A label within `gap` px of one already
 * placed is dropped, not nudged, since nudging detaches it from its line.
 */
export function endLabels(
  ends: readonly { id: string; y: number | null }[],
  gap: number,
): string[] {
  const placed: number[] = [];
  const out: string[] = [];
  for (const e of ends) {
    if (e.y === null || !Number.isFinite(e.y)) continue;
    if (placed.some((p) => Math.abs(p - e.y!) < gap)) continue;
    placed.push(e.y);
    out.push(e.id);
  }
  return out;
}

/** `xs` ascending; -1 when empty. */
export function nearestIndex(xs: readonly number[], x: number): number {
  if (xs.length === 0) return -1;
  let lo = 0;
  let hi = xs.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (xs[mid]! <= x) lo = mid;
    else hi = mid;
  }
  return Math.abs(xs[lo]! - x) <= Math.abs(xs[hi]! - x) ? lo : hi;
}

export interface Arc {
  /** Angles in radians, clockwise from twelve o'clock. */
  a0: number;
  a1: number;
  /** 0 to 1. */
  share: number;
}

/** `gapPx` between neighbours at radius `r`. A single non-zero value is a whole ring, no gap. */
export function arcs(values: readonly number[], r: number, gapPx = 2): Arc[] {
  const total = values.reduce((s, v) => s + Math.max(0, v), 0);
  if (total <= 0) return values.map(() => ({ a0: 0, a1: 0, share: 0 }));
  const live = values.filter((v) => v > 0).length;
  const gap = live > 1 ? gapPx / r : 0;
  let at = 0;
  return values.map((v) => {
    const share = Math.max(0, v) / total;
    const sweep = share * Math.PI * 2;
    const arc =
      share === 0
        ? { a0: at, a1: at, share }
        : { a0: at + gap / 2, a1: at + Math.max(gap / 2, sweep - gap / 2), share };
    at += sweep;
    return arc;
  });
}

const pt = (cx: number, cy: number, r: number, a: number): [number, number] => [
  cx + r * Math.sin(a),
  cy - r * Math.cos(a),
];

/** Ring segment between radii r0 < r1, clockwise from a0 to a1. */
export function arcPath(
  cx: number,
  cy: number,
  r0: number,
  r1: number,
  a0: number,
  a1: number,
): string {
  const sweep = a1 - a0;
  if (sweep <= 0) return '';
  // A whole ring is two halves: one arc command cannot start and end on the same point.
  if (sweep >= Math.PI * 2 - 1e-6) {
    const m = a0 + Math.PI;
    return `${arcPath(cx, cy, r0, r1, a0, m)} ${arcPath(cx, cy, r0, r1, m, a0 + Math.PI * 2)}`;
  }
  const large = sweep > Math.PI ? 1 : 0;
  const [x0, y0] = pt(cx, cy, r1, a0);
  const [x1, y1] = pt(cx, cy, r1, a1);
  const [x2, y2] = pt(cx, cy, r0, a1);
  const [x3, y3] = pt(cx, cy, r0, a0);
  const f = (n: number) => Number(n.toFixed(2));
  return (
    `M${f(x0)} ${f(y0)}A${r1} ${r1} 0 ${large} 1 ${f(x1)} ${f(y1)}` +
    `L${f(x2)} ${f(y2)}A${r0} ${r0} 0 ${large} 0 ${f(x3)} ${f(y3)}Z`
  );
}

/** Data end rounded by `r`, baseline end square. */
export function barPath(
  orient: 'h' | 'v',
  base: number,
  end: number,
  cross: number,
  thick: number,
  r = 2,
): string {
  const len = Math.abs(end - base);
  if (len === 0) return '';
  const k = Math.min(r, len, thick / 2);
  const dir = end >= base ? 1 : -1;
  const f = (n: number) => Number(n.toFixed(2));
  if (orient === 'h') {
    const y0 = cross;
    const y1 = cross + thick;
    const e = end;
    const ek = e - dir * k;
    const sw = dir > 0 ? 1 : 0;
    return (
      `M${f(base)} ${f(y0)}L${f(ek)} ${f(y0)}A${k} ${k} 0 0 ${sw} ${f(e)} ${f(y0 + k)}` +
      `L${f(e)} ${f(y1 - k)}A${k} ${k} 0 0 ${sw} ${f(ek)} ${f(y1)}L${f(base)} ${f(y1)}Z`
    );
  }
  // y grows down, so a positive vertical bar ends above its base.
  const x0 = cross;
  const x1 = cross + thick;
  const e = end;
  const ek = e - dir * k;
  const sw = dir < 0 ? 1 : 0;
  return (
    `M${f(x0)} ${f(base)}L${f(x0)} ${f(ek)}A${k} ${k} 0 0 ${sw} ${f(x0 + k)} ${f(e)}` +
    `L${f(x1 - k)} ${f(e)}A${k} ${k} 0 0 ${sw} ${f(x1)} ${f(ek)}L${f(x1)} ${f(base)}Z`
  );
}
