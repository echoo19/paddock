/**
 * The arithmetic under every dashboard chart (DESIGN.md section 19): scales, clean ticks, the bar
 * domain that always holds zero, the few points a chart labels directly, the donut's arcs and the
 * nearest point a crosshair snaps to. Pure functions, so the charts and their tests agree.
 */

export type Domain = readonly [number, number];

/** A linear map from a domain to a range; a zero-width domain maps to the middle of the range. */
export function linear(domain: Domain, range: Domain): (v: number) => number {
  const [d0, d1] = domain;
  const [r0, r1] = range;
  const span = d1 - d0;
  if (span === 0) return () => (r0 + r1) / 2;
  return (v) => r0 + ((v - d0) / span) * (r1 - r0);
}

/** The smallest and largest finite value; null when there is none. */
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

/** Ticks on round numbers (1, 2, 2.5, 5 times a power of ten), at most about `count` of them. */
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

/** A domain widened out to its outer ticks, so the plot ends on a labelled line. */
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

/**
 * The domain of a bar chart: it always holds zero, so every bar is drawn from the baseline and its
 * length is its value (a bar that starts anywhere else misstates it). Negative values extend the
 * domain below zero and their bars grow the other way from the same baseline.
 */
export function zeroDomain(values: readonly number[], count = 4): Domain {
  const e = extent(values) ?? [0, 1];
  const lo = Math.min(0, e[0]);
  const hi = Math.max(0, e[1]);
  if (lo === 0 && hi === 0) return [0, 1];
  return niceDomain(lo, hi, count);
}

/** Decimals that tell apart ticks this far apart: 0.05 needs two, 0.5 one, 5 none. */
export function tickDecimals(ticks: readonly number[]): number {
  if (ticks.length < 2) return 1;
  const step = Math.abs((ticks[1] ?? 0) - (ticks[0] ?? 0));
  return step > 0 ? Math.max(0, Math.ceil(-Math.log10(step) - 1e-9)) : 1;
}

/** A figure in full under ten thousand (1,284), compact above it (12.9K, 4.2M). */
export function compact(n: number, digits = 1): string {
  const a = Math.abs(n);
  const sign = n < 0 ? '-' : '';
  const trim = (s: string) => s.replace(/\.0+$/, '');
  if (a >= 1e6) return `${sign}${trim((a / 1e6).toFixed(digits))}M`;
  if (a >= 1e4) return `${sign}${trim((a / 1e3).toFixed(digits))}K`;
  return n.toLocaleString('en-US', { maximumFractionDigits: a < 10 ? 2 : a < 100 ? 1 : 0 });
}

/** A signed figure: +1.2, -0.4, 0. */
export function signed(n: number, digits = 1): string {
  const s = Math.abs(n).toFixed(digits);
  if (Number(s) === 0) return (0).toFixed(digits);
  return `${n > 0 ? '+' : '-'}${s}`;
}

/**
 * Which points of one series a chart labels directly (never every point): the last, and the
 * lowest and highest when they are other points than it (or, with `apart`, that many points from it).
 * Indices in ascending order; points without a value are never labelled.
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
 * End labels for several series, by their last y in screen pixels: a label that would sit within
 * `gap` pixels of one already placed is dropped (nudging it away would detach it from its line);
 * the legend and the tooltip carry the series it leaves out. Returns the ids that keep a label,
 * placing the series in the order given (the one the chart is about first).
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

/** The index of the x nearest to `x` in an ascending list; -1 for an empty list. */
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
  /** The value's share of the whole, 0 to 1. */
  share: number;
}

/**
 * A donut's arcs: each value's share of the whole, in order, with `gapPx` of surface between
 * neighbours at radius `r` (the 2px spacer). A zero draws nothing; a single non-zero value is the
 * whole ring with no gap.
 */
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

/** The SVG path of a ring segment between radii r0 < r1, from angle a0 to a1 (clockwise). */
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

/**
 * The SVG path of a bar from the baseline, with its data end rounded by `r` and its baseline end
 * square (DESIGN.md section 19, after the dataviz mark specs). Horizontal bars run along x from
 * `base` to `end`; vertical ones along y.
 */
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
  // Vertical: y grows down, so a positive bar has its end above its base (dir < 0 on screen).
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
