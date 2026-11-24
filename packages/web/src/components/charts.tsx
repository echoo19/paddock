/**
 * Small SVG charts: line (with crosshair and tooltip), and diverging bars.
 * One labeled y axis per chart, hairline grid, 1.5px marks, one series color
 * unless a second carries different meaning, the selected point in ink
 * (DESIGN.md section 3, "Charts").
 */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';

/**
 * The width of an element, kept current. A callback ref, so an element that
 * mounts later than its component (a chart that appears once data arrives)
 * is measured when it appears, not left at zero.
 */
export function useWidth<T extends HTMLElement>(): [(el: T | null) => void, number] {
  const [w, setW] = useState(0);
  const observer = useRef<ResizeObserver | null>(null);
  const ref = useCallback((el: T | null) => {
    observer.current?.disconnect();
    observer.current = null;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setW(Math.round(e?.contentRect.width ?? 0)));
    ro.observe(el);
    observer.current = ro;
    setW(Math.round(el.getBoundingClientRect().width));
  }, []);
  useEffect(() => () => observer.current?.disconnect(), []);
  return [ref, w];
}

/** Decimals that tell apart ticks this far apart: 0.05 needs two, 0.5 one, 5 none. */
export function tickDecimals(ticks: number[]): number {
  if (ticks.length < 2) return 1;
  const step = Math.abs((ticks[1] ?? 0) - (ticks[0] ?? 0));
  return step > 0 ? Math.max(0, Math.ceil(-Math.log10(step) - 1e-9)) : 1;
}

export interface Series {
  id: string;
  label: string;
  color: string;
  /** y is null where there is no value (e.g. a run with no completed lap): the line breaks there. */
  points: [number, number | null][];
  /** Draw as steps (gear). */
  step?: boolean;
  dashed?: boolean;
  dots?: boolean;
}

function niceTicks(min: number, max: number, count = 4): number[] {
  if (!Number.isFinite(min) || !Number.isFinite(max)) return [];
  if (min === max) return [min];
  const span = max - min;
  const raw = span / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => span / s <= count) ?? raw;
  const out: number[] = [];
  for (let v = Math.ceil(min / step) * step; v <= max + step * 1e-9; v += step)
    out.push(Number(v.toFixed(10)));
  return out;
}

interface LineChartProps {
  series: Series[];
  height?: number;
  xLabel?: string;
  yLabel?: string;
  xFormat?: (x: number) => string;
  yFormat?: (y: number) => string;
  yDomain?: [number, number];
  xDomain?: [number, number];
  /** Shared crosshair position, for synchronized small multiples. */
  hoverX?: number | null;
  onHoverX?: (x: number | null) => void;
  /** Highlight one x (e.g. the selected test run). */
  selectedX?: number;
  onSelectX?: (x: number) => void;
  /** Vertical marker lines (e.g. corners). */
  markers?: { x: number; label: string }[];
  testId?: string;
  ariaLabel: string;
  legend?: boolean;
  /** Integer x values only (run numbers). */
  discreteX?: boolean;
  /** Draw the x tick labels (off for all but the last of stacked small multiples). */
  xTicks?: boolean;
  /**
   * Label y ticks with as many decimals as their spacing needs, so a tick
   * never reads as a value it is not (35.75 shown as 35.8). yFormat still
   * formats the tooltip.
   */
  exactYTicks?: boolean;
}

const M0 = { top: 26, right: 12, bottom: 28, left: 44 };

export function LineChart({
  series,
  height = 180,
  xLabel,
  yLabel,
  xFormat = (x) => String(Math.round(x)),
  yFormat = (y) => String(Math.round(y * 10) / 10),
  yDomain,
  xDomain,
  hoverX,
  onHoverX,
  selectedX,
  onSelectX,
  markers,
  testId,
  ariaLabel,
  legend = series.length > 1,
  discreteX = false,
  xTicks = true,
  exactYTicks = false,
}: LineChartProps) {
  const M = { ...M0, bottom: !xTicks ? 8 : xLabel ? 40 : 28 };
  const [ref, width] = useWidth<HTMLDivElement>();
  const [localHover, setLocalHover] = useState<number | null>(null);
  const hx = hoverX !== undefined ? hoverX : localHover;
  const setHover = (x: number | null) => {
    if (onHoverX) onHoverX(x);
    else setLocalHover(x);
  };

  const all = series.flatMap((s) => s.points);
  const ys = all.map((p) => p[1]).filter((y): y is number => y !== null && Number.isFinite(y));
  const [x0, x1] = xDomain ?? [
    Math.min(...all.map((p) => p[0])),
    Math.max(...all.map((p) => p[0])),
  ];
  let [y0, y1] = yDomain ?? (ys.length ? [Math.min(...ys), Math.max(...ys)] : [0, 1]);
  if (!yDomain) {
    const pad = (y1 - y0) * 0.08 || Math.abs(y1) * 0.05 || 1;
    y0 -= pad;
    y1 += pad;
  }
  const iw = Math.max(10, width - M.left - M.right);
  const ih = Math.max(10, height - M.top - M.bottom);
  const sx = (x: number) => M.left + (x1 === x0 ? iw / 2 : ((x - x0) / (x1 - x0)) * iw);
  const sy = (y: number) => M.top + ih - (y1 === y0 ? ih / 2 : ((y - y0) / (y1 - y0)) * ih);
  const yt = niceTicks(y0, y1, 4).filter((v) => v >= y0 && v <= y1);
  const yDec = tickDecimals(yt);
  const yTick = exactYTicks ? (v: number) => v.toFixed(yDec) : yFormat;
  const xt = discreteX
    ? Array.from(
        { length: Math.max(0, Math.round(x1) - Math.round(x0) + 1) },
        (_, i) => Math.round(x0) + i,
      )
    : niceTicks(x0, x1, Math.max(3, Math.floor(iw / 90)));

  const paths = useMemo(
    () =>
      series.map((s) => {
        let d = '';
        let pen = false;
        for (const [x, y] of s.points) {
          if (y === null || !Number.isFinite(y)) {
            pen = false;
            continue;
          }
          const px = sx(x).toFixed(1);
          const py = sy(y).toFixed(1);
          if (!pen) d += `M${px} ${py}`;
          else if (s.step) d += `H${px}V${py}`;
          else d += `L${px} ${py}`;
          pen = true;
        }
        return d;
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [series, width, height, x0, x1, y0, y1],
  );

  const nearest = (s: Series, x: number): [number, number | null] | undefined => {
    let best: [number, number | null] | undefined;
    let bd = Infinity;
    for (const p of s.points) {
      const d = Math.abs(p[0] - x);
      if (d < bd) {
        bd = d;
        best = p;
      }
    }
    return best;
  };

  const onMove = (e: React.PointerEvent<SVGRectElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const px = e.clientX - r.left;
    let x = x0 + (px / r.width) * (x1 - x0);
    if (discreteX) x = Math.round(x);
    setHover(Math.min(x1, Math.max(x0, x)));
  };

  const tip =
    hx !== null && hx !== undefined
      ? series
          .map((s) => ({ s, p: nearest(s, hx) }))
          .filter((t): t is { s: Series; p: [number, number | null] } => !!t.p)
      : [];
  const tipX = tip[0]?.p[0] ?? hx ?? 0;

  return (
    <div className="chart" ref={ref} data-testid={testId}>
      {legend ? (
        <ul className="chart__legend">
          {series.map((s) => (
            <li key={s.id}>
              <span className="chart__key" style={{ background: s.color }} aria-hidden="true" />
              {s.label}
            </li>
          ))}
        </ul>
      ) : null}
      {width > 0 ? (
        <svg width={width} height={height} role="img" aria-label={ariaLabel} className="chart__svg">
          {yt.map((v) => (
            <g key={`y${v}`}>
              <line x1={M.left} x2={M.left + iw} y1={sy(v)} y2={sy(v)} className="chart__grid" />
              <text
                x={M.left - 8}
                y={sy(v)}
                className="chart__tick"
                textAnchor="end"
                dominantBaseline="middle"
              >
                {yTick(v)}
              </text>
            </g>
          ))}
          {(xTicks ? xt : []).map((v) => (
            <text
              key={`x${v}`}
              x={sx(v)}
              y={M.top + ih + 18}
              className="chart__tick"
              textAnchor="middle"
            >
              {xFormat(v)}
            </text>
          ))}
          {markers?.map((m) => (
            <g key={`m${m.x}${m.label}`}>
              <line
                x1={sx(m.x)}
                x2={sx(m.x)}
                y1={M.top}
                y2={M.top + ih}
                className="chart__marker"
              />
              <text x={sx(m.x) + 3} y={M.top + 9} className="chart__marker-label">
                {m.label}
              </text>
            </g>
          ))}
          {selectedX !== undefined ? (
            <line
              x1={sx(selectedX)}
              x2={sx(selectedX)}
              y1={M.top}
              y2={M.top + ih}
              className="chart__selected"
            />
          ) : null}
          {series.map((s, i) => (
            <path
              key={s.id}
              d={paths[i]}
              fill="none"
              stroke={s.color}
              strokeWidth={1.5}
              strokeDasharray={s.dashed ? '4 3' : undefined}
              strokeLinejoin="round"
              strokeLinecap="round"
            />
          ))}
          {series.map((s) =>
            s.dots
              ? s.points.map(([x, y]) =>
                  y === null ? (
                    <g key={`${s.id}${x}`} className="chart__gap" data-testid="chart-gap">
                      <line x1={sx(x)} x2={sx(x)} y1={M.top + ih - 10} y2={M.top + ih} />
                    </g>
                  ) : (
                    <circle
                      key={`${s.id}${x}`}
                      cx={sx(x)}
                      cy={sy(y)}
                      r={selectedX === x ? 5 : 3.5}
                      className={selectedX === x ? 'chart__point is-selected' : 'chart__point'}
                      stroke={selectedX === x ? undefined : s.color}
                    />
                  ),
                )
              : null,
          )}
          {tip.length > 0 ? (
            <g pointerEvents="none">
              <line
                x1={sx(tipX)}
                x2={sx(tipX)}
                y1={M.top}
                y2={M.top + ih}
                className="chart__cross"
              />
              {tip.map(({ s, p }) =>
                p[1] === null ? null : (
                  <circle
                    key={s.id}
                    cx={sx(p[0])}
                    cy={sy(p[1])}
                    r={3.5}
                    fill={s.color}
                    className="chart__hover-point"
                  />
                ),
              )}
            </g>
          ) : null}
          {yLabel ? (
            <text x={M.left - 8} y={M.top - 12} className="chart__axis-label" textAnchor="end">
              {yLabel}
            </text>
          ) : null}
          {xLabel && xTicks ? (
            <text
              x={M.left + iw / 2}
              y={height - 3}
              className="chart__axis-label"
              textAnchor="middle"
            >
              {xLabel}
            </text>
          ) : null}
          <rect
            x={M.left}
            y={M.top}
            width={iw}
            height={ih}
            fill="transparent"
            onPointerMove={onMove}
            onPointerLeave={() => setHover(null)}
            onClick={() => {
              if (onSelectX && hx !== null && hx !== undefined) onSelectX(Math.round(hx));
            }}
            style={{ cursor: onSelectX ? 'pointer' : 'crosshair' }}
          />
        </svg>
      ) : (
        <div style={{ height }} />
      )}
      {tip.length > 0 && width > 0 ? (
        <div
          className="chart__tip"
          style={{
            left: Math.min(width - 150, Math.max(0, sx(tipX) + 12)),
            top: (legend ? 28 : 0) + M.top,
          }}
        >
          <div className="chart__tip-x">{xFormat(tipX)}</div>
          {tip.map(({ s, p }) => (
            <div key={s.id} className="chart__tip-row">
              <span className="chart__key" style={{ background: s.color }} aria-hidden="true" />
              <span>{s.label}</span>
              <strong>{p[1] === null ? 'No value' : yFormat(p[1])}</strong>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}

export interface Bar {
  id: string;
  label: string;
  value: number;
  detail?: ReactNode;
}

/** Diverging bars around zero: positive (time lost) in caution, negative (gained) in ink. */
export function DivergingBars({
  bars,
  height = 180,
  format,
  ariaLabel,
  testId,
  posLabel,
  negLabel,
}: {
  bars: Bar[];
  height?: number;
  format: (v: number) => string;
  ariaLabel: string;
  testId?: string;
  posLabel: string;
  negLabel: string;
}) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<string | null>(null);
  const max = Math.max(0.001, ...bars.map((b) => Math.abs(b.value)));
  const m = { top: 14, bottom: 26, left: 44, right: 12 };
  const iw = Math.max(10, width - m.left - m.right);
  const ih = height - m.top - m.bottom;
  const zero = m.top + ih / 2;
  const band = iw / Math.max(1, bars.length);
  const bw = Math.min(44, band * 0.56);
  const scale = ih / 2 / max;
  return (
    <div className="chart" ref={ref} data-testid={testId}>
      <ul className="chart__legend">
        <li>
          <span
            className="chart__key"
            style={{ background: 'var(--caution)' }}
            aria-hidden="true"
          />
          {posLabel}
        </li>
        <li>
          <span
            className="chart__key"
            style={{ background: 'var(--series-1)' }}
            aria-hidden="true"
          />
          {negLabel}
        </li>
      </ul>
      {width > 0 ? (
        <svg width={width} height={height} role="img" aria-label={ariaLabel} className="chart__svg">
          {[max, max / 2, 0, -max / 2, -max].map((v) => (
            <g key={v}>
              <line
                x1={m.left}
                x2={m.left + iw}
                y1={zero - v * scale}
                y2={zero - v * scale}
                className={v === 0 ? 'chart__zero' : 'chart__grid'}
              />
              <text
                x={m.left - 8}
                y={zero - v * scale}
                className="chart__tick"
                textAnchor="end"
                dominantBaseline="middle"
              >
                {format(v)}
              </text>
            </g>
          ))}
          {bars.map((b, i) => {
            const cx = m.left + band * i + band / 2;
            const h = Math.abs(b.value) * scale;
            const y = b.value >= 0 ? zero - h : zero;
            return (
              <g
                key={b.id}
                onPointerEnter={() => setHover(b.id)}
                onPointerLeave={() => setHover(null)}
              >
                <rect x={cx - band / 2} y={m.top} width={band} height={ih} fill="transparent" />
                <rect
                  x={cx - bw / 2}
                  y={y}
                  width={bw}
                  height={Math.max(1, h)}
                  rx={1}
                  fill={b.value >= 0 ? 'var(--caution)' : 'var(--series-1)'}
                  opacity={hover && hover !== b.id ? 0.45 : 1}
                />
                <text x={cx} y={height - 8} className="chart__tick" textAnchor="middle">
                  {b.label}
                </text>
                {hover === b.id ? (
                  <text
                    x={cx}
                    y={b.value >= 0 ? y - 6 : y + h + 13}
                    className="chart__value"
                    textAnchor="middle"
                  >
                    {format(b.value)}
                  </text>
                ) : null}
              </g>
            );
          })}
        </svg>
      ) : (
        <div style={{ height }} />
      )}
    </div>
  );
}
