/**
 * The frame every dashboard chart sits in (DESIGN.md section 19): a title that is a word or two
 * (its definition in the tooltip of the title), the unit in the grey, a legend only for two or more
 * series, the plot measured to its box, the chart's hover tooltip, and a table view of the same
 * numbers for a screen reader. The chart draws itself into the plot as a function of its size.
 */
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Label } from './Term';

export interface LegendItem {
  id: string;
  label: string;
  /** A CSS color, always a token: `var(--entry-2)`. */
  color: string;
  /** A line key for line series, a block for bars, slices and dots. */
  kind?: 'line' | 'block' | 'dot';
}

export interface TableView {
  columns: readonly string[];
  rows: readonly (readonly (string | number)[])[];
}

/** The width and height of an element, kept current. */
export function useSize<T extends HTMLElement>(): [
  (el: T | null) => void,
  { width: number; height: number },
] {
  const [size, setSize] = useState({ width: 0, height: 0 });
  const ro = useRef<ResizeObserver | null>(null);
  const ref = useCallback((el: T | null) => {
    ro.current?.disconnect();
    ro.current = null;
    if (!el) return;
    const set = (w: number, h: number) =>
      setSize((s) =>
        s.width === Math.round(w) && s.height === Math.round(h)
          ? s
          : { width: Math.round(w), height: Math.round(h) },
      );
    const obs = new ResizeObserver(([e]) => {
      if (e) set(e.contentRect.width, e.contentRect.height);
    });
    obs.observe(el);
    ro.current = obs;
    const r = el.getBoundingClientRect();
    set(r.width, r.height);
  }, []);
  useEffect(() => () => ro.current?.disconnect(), []);
  return [ref, size];
}

export function Legend({
  items,
  className = '',
}: {
  items: readonly LegendItem[];
  className?: string;
}) {
  if (items.length < 2) return null;
  return (
    <ul className={`dc-legend ${className}`} data-testid="chart-legend">
      {items.map((it) => (
        <li key={it.id} className="dc-legend__item">
          <span
            className={`dc-key dc-key--${it.kind ?? 'line'}`}
            style={{ ['--key' as string]: it.color }}
            aria-hidden="true"
          />
          {it.label}
        </li>
      ))}
    </ul>
  );
}

export function ChartFrame({
  title,
  def,
  unit,
  legend,
  table,
  height,
  className = '',
  testid,
  aside,
  children,
}: {
  title: string;
  /** What the chart shows, for the title's tooltip. */
  def?: string;
  /** The unit of its values, in the grey after the title: `s`, `%`, `laps`. */
  unit?: string;
  legend?: readonly LegendItem[];
  /** The same numbers as a table, for a screen reader (the tooltip never holds the only copy). */
  table?: TableView;
  /** The plot's height in px; without it the plot fills what its parent gives it. */
  height?: number;
  className?: string;
  testid?: string;
  /** A compact control at the head's end (a segmented toggle), never text. */
  aside?: ReactNode;
  children: (size: { width: number; height: number }) => ReactNode;
}) {
  const [ref, size] = useSize<HTMLDivElement>();
  return (
    <figure className={`dc-frame ${className}`} data-testid={testid}>
      <figcaption className="dc-head">
        <span className="dc-title">
          <Label def={def}>{title}</Label>
          {unit ? <span className="dc-unit">{unit}</span> : null}
        </span>
        {legend ? <Legend items={legend} /> : null}
        {aside ? <span className="dc-aside">{aside}</span> : null}
      </figcaption>
      <div
        ref={ref}
        className="dc-plot"
        style={height !== undefined ? { height } : undefined}
        data-testid="chart-plot"
      >
        {size.width > 0 ? children(size) : null}
      </div>
      {table ? (
        <table className="visually-hidden" data-testid="chart-table">
          <caption>{title}</caption>
          <thead>
            <tr>
              {table.columns.map((c) => (
                <th key={c} scope="col">
                  {c}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {table.rows.map((r, i) => (
              <tr key={i}>
                {r.map((v, j) =>
                  j === 0 ? (
                    <th key={j} scope="row">
                      {v}
                    </th>
                  ) : (
                    <td key={j}>{v}</td>
                  ),
                )}
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
    </figure>
  );
}

export interface TipRow {
  id: string;
  /** The value, the strong element. */
  value: string;
  /** The series or category, in the grey. */
  label: string;
  color?: string;
  kind?: 'line' | 'block' | 'dot';
}

/**
 * A chart's hover tooltip: the x (or the category) as its head, then a row per series with its
 * value strong and its name in the grey, keyed by a short stroke of its color. Placed beside the
 * point, flipped to the other side near the plot's right edge, never past the plot.
 */
export function ChartTip({
  x,
  y,
  width,
  head,
  rows,
  note,
}: {
  x: number;
  y: number;
  /** The plot's width, so the tooltip stays inside it. */
  width: number;
  head: string;
  rows: readonly TipRow[];
  /** A word or two under the rows: a mark at this x (`Sabotage`). */
  note?: { text: string; tone?: 'danger' } | undefined;
}) {
  const left = x > width * 0.6;
  return (
    <div
      className="dc-tip"
      role="status"
      data-testid="chart-tip"
      data-side={left ? 'left' : 'right'}
      style={{ ['--tx' as string]: `${Math.round(x)}px`, ['--ty' as string]: `${Math.round(y)}px` }}
    >
      <div className="dc-tip__head">{head}</div>
      {rows.map((r) => (
        <div key={r.id} className="dc-tip__row">
          {r.color ? (
            <span
              className={`dc-key dc-key--${r.kind ?? 'line'}`}
              style={{ ['--key' as string]: r.color }}
              aria-hidden="true"
            />
          ) : null}
          <span className="dc-tip__value">{r.value}</span>
          <span className="dc-tip__label">{r.label}</span>
        </div>
      ))}
      {note ? (
        <div className={`dc-tip__note${note.tone ? ` dc-tip__note--${note.tone}` : ''}`}>
          {note.text}
        </div>
      ) : null}
    </div>
  );
}

/** Margins of a plot with a y axis on the left: wide enough for its longest tick label. */
export function plotMargins(yLabels: readonly string[], opts: { compact?: boolean } = {}) {
  const longest = yLabels.reduce((m, s) => Math.max(m, s.length), 1);
  return {
    top: opts.compact ? 6 : 10,
    right: opts.compact ? 6 : 12,
    bottom: opts.compact ? 18 : 24,
    // About 7px a character at the micro size, and a gap before the plot.
    left: Math.max(24, longest * 7 + 10),
  };
}
