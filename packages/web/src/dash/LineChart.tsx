/**
 * The line chart (DESIGN.md section 19): 2px lines, a hairline grid, the y ticks in the grey; a
 * crosshair that snaps to the nearest x and a tooltip listing every series there; selective direct
 * labels (the last value and the extremes of one series, or each series' name at its end when they
 * do not collide); event marks along the x (a sabotage act in the sabotage red, by the reveal rule).
 * Keyboard: the plot takes the focus, the arrow keys move the crosshair, Escape lets it go.
 */
import { useMemo, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { ChartFrame, ChartTip, plotMargins, type LegendItem, type TipRow } from './frame';
import {
  directLabels,
  endLabels,
  extent,
  linear,
  nearestIndex,
  niceDomain,
  niceTicks,
  tickDecimals,
  type Domain,
} from './scale';

export interface LineSeries {
  id: string;
  label: string;
  /** A CSS color token: `var(--entry-3)`, `var(--series-1)`. */
  color: string;
  /** [x, y]; y null where there is no value, and the line breaks there. */
  points: readonly (readonly [number, number | null])[];
  /** A wash of the series' color under a single line. */
  area?: boolean;
  dashed?: boolean;
}

export interface EventMark {
  x: number;
  /** A word or two: `Sabotage`, `Signed off`. */
  label: string;
  tone?: 'danger' | 'neutral';
}

export interface LinePlotProps {
  series: readonly LineSeries[];
  width: number;
  height: number;
  ariaLabel: string;
  xFormat?: (x: number) => string;
  yFormat?: (y: number) => string;
  xDomain?: Domain;
  yDomain?: Domain;
  marks?: readonly EventMark[];
  /** Direct labels: `auto` (the default) or none, as in a small multiple. */
  labels?: 'auto' | 'none';
  /** A small multiple's plot: two y ticks, no x ticks but the ends. */
  compact?: boolean;
  /** A shared crosshair, for small multiples. */
  hoverX?: number | null;
  onHoverX?: (x: number | null) => void;
  /** Open what an x is (a change of the build). */
  onPick?: (x: number) => void;
  /** Draw the tooltip at the crosshair (off in the small multiples not pointed at). */
  showTip?: boolean;
  testid?: string;
}

const path = (pts: readonly (readonly [number, number] | null)[]) => {
  let d = '';
  let pen = false;
  for (const p of pts) {
    if (!p) {
      pen = false;
      continue;
    }
    d += `${pen ? 'L' : 'M'}${p[0].toFixed(1)} ${p[1].toFixed(1)}`;
    pen = true;
  }
  return d;
};

export function LinePlot({
  series,
  width,
  height,
  ariaLabel,
  xFormat = (x) => String(Math.round(x)),
  yFormat = (y) => String(Math.round(y * 10) / 10),
  xDomain,
  yDomain,
  marks = [],
  labels = 'auto',
  compact = false,
  hoverX,
  onHoverX,
  onPick,
  showTip = true,
  testid,
}: LinePlotProps) {
  const xs = useMemo(
    () => [...new Set(series.flatMap((s) => s.points.map((p) => p[0])))].sort((a, b) => a - b),
    [series],
  );
  const yd = useMemo<Domain>(() => {
    if (yDomain) return yDomain;
    const e = extent(series.flatMap((s) => s.points.map((p) => p[1])));
    return e ? niceDomain(e[0], e[1], compact ? 2 : 4) : [0, 1];
  }, [series, yDomain, compact]);
  const xd: Domain = xDomain ?? [xs[0] ?? 0, xs[xs.length - 1] ?? 1];
  const yTicks = niceTicks(yd[0], yd[1], compact ? 2 : 4);
  const dec = tickDecimals(yTicks);
  const yTickText = yTicks.map((t) => t.toFixed(dec));
  const m = plotMargins(yTickText, { compact });
  // Room at the right for the end labels of several series.
  const named = labels === 'auto' && series.length > 1;
  const right = named
    ? Math.min(120, 12 + 7 * Math.max(...series.map((s) => s.label.length)))
    : m.right;
  const sx = linear(xd, [m.left, Math.max(m.left + 1, width - right)]);
  const sy = linear(yd, [height - m.bottom, m.top]);
  const xTicks = compact
    ? [xd[0], xd[1]]
    : niceTicks(xd[0], xd[1], Math.max(2, Math.floor(width / 90)));

  const [ownHover, setOwnHover] = useState<number | null>(null);
  const hx = hoverX !== undefined ? hoverX : ownHover;
  const setHover = (x: number | null) => {
    setOwnHover(x);
    onHoverX?.(x);
  };
  const at = hx === null ? -1 : nearestIndex(xs, hx);
  const atX = at >= 0 ? xs[at]! : null;

  const onMove = (e: PointerEvent<SVGRectElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const px = e.clientX - r.left + m.left;
    const inv = linear([m.left, Math.max(m.left + 1, width - right)], xd);
    const i = nearestIndex(xs, inv(px));
    setHover(i >= 0 ? xs[i]! : null);
  };
  const onKey = (e: KeyboardEvent<SVGSVGElement>) => {
    if (xs.length === 0) return;
    const i = at < 0 ? xs.length - 1 : at;
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
      e.preventDefault();
      const next = Math.min(xs.length - 1, Math.max(0, i + (e.key === 'ArrowRight' ? 1 : -1)));
      setHover(at < 0 ? xs[i]! : xs[next]!);
    } else if (e.key === 'Home' || e.key === 'End') {
      e.preventDefault();
      setHover(xs[e.key === 'Home' ? 0 : xs.length - 1]!);
    } else if (e.key === 'Escape') setHover(null);
    else if (e.key === 'Enter' && atX !== null && onPick) onPick(atX);
  };

  // Direct labels: one series labels its last value and its extremes; several, their names at
  // their ends, dropping any that would collide (the legend and the tooltip carry those).
  const single = series.length === 1 ? series[0]! : null;
  const valueLabels =
    labels === 'auto' && single
      ? directLabels(single.points.map((p) => p[1])).map((i) => single.points[i]!)
      : [];
  const ends = named
    ? series.map((s) => {
        const last = [...s.points].reverse().find((p) => p[1] !== null);
        return { id: s.id, y: last ? sy(last[1]!) : null, x: last ? sx(last[0]) : null };
      })
    : [];
  const keep = new Set(endLabels(ends, 14));

  const markAt = atX === null ? undefined : marks.find((mk) => mk.x === atX);
  const tipRows: TipRow[] =
    atX === null
      ? []
      : series.map((s) => {
          const p = s.points.find((q) => q[0] === atX);
          return {
            id: s.id,
            value: p && p[1] !== null ? yFormat(p[1]) : 'None',
            label: s.label,
            color: s.color,
          };
        });

  return (
    <div className="dc-line" data-testid={testid}>
      <svg
        width={width}
        height={height}
        role="img"
        aria-label={ariaLabel}
        tabIndex={0}
        onKeyDown={onKey}
        onBlur={() => setHover(null)}
        className="dc-svg"
      >
        {yTicks.map((t, i) => (
          <g key={t}>
            <line className="dc-grid" x1={m.left} x2={width - right} y1={sy(t)} y2={sy(t)} />
            <text className="dc-tick" x={m.left - 8} y={sy(t)} dy="0.32em" textAnchor="end">
              {yTickText[i]}
            </text>
          </g>
        ))}
        {xTicks.map((t, i) => (
          <text
            key={`x${t}`}
            className="dc-tick"
            x={sx(t)}
            y={height - m.bottom + 16}
            textAnchor={compact ? (i === 0 ? 'start' : 'end') : 'middle'}
          >
            {xFormat(t)}
          </text>
        ))}
        {marks.map((mk) => (
          <g
            key={`m${mk.x}-${mk.label}`}
            className={`dc-mark dc-mark--${mk.tone ?? 'neutral'}`}
            data-testid="chart-mark"
            data-tone={mk.tone ?? 'neutral'}
          >
            <line x1={sx(mk.x)} x2={sx(mk.x)} y1={m.top} y2={height - m.bottom} />
            <rect x={sx(mk.x) - 3} y={height - m.bottom - 1} width={6} height={4} />
          </g>
        ))}
        {single?.area ? (
          <path
            className="dc-area"
            style={{ ['--c' as string]: single.color }}
            d={(() => {
              const pts = single.points.filter((p) => p[1] !== null) as [number, number][];
              if (pts.length < 2) return '';
              const top = pts.map(([x, y]) => `${sx(x).toFixed(1)} ${sy(y).toFixed(1)}`).join('L');
              const base = sy(Math.max(yd[0], Math.min(yd[1], 0)));
              return `M${sx(pts[0]![0]).toFixed(1)} ${base}L${top}L${sx(pts[pts.length - 1]![0]).toFixed(1)} ${base}Z`;
            })()}
          />
        ) : null}
        {series.map((s) => (
          <path
            key={s.id}
            className={`dc-path${s.dashed ? ' dc-path--dashed' : ''}`}
            style={{ ['--c' as string]: s.color }}
            d={path(s.points.map((p) => (p[1] === null ? null : ([sx(p[0]), sy(p[1])] as const))))}
            data-testid="chart-line"
            data-series={s.id}
          />
        ))}
        {/* A point alone (no neighbour to join) is still drawn, as a dot. */}
        {series.flatMap((s) =>
          s.points
            .filter(
              (p, i) =>
                p[1] !== null && s.points[i - 1]?.[1] == null && s.points[i + 1]?.[1] == null,
            )
            .map((p) => (
              <circle
                key={`${s.id}-${p[0]}`}
                className="dc-dot"
                style={{ ['--c' as string]: s.color }}
                cx={sx(p[0])}
                cy={sy(p[1]!)}
                r={3}
              />
            )),
        )}
        {valueLabels.map((p) => (
          <g key={`v${p[0]}`} data-testid="chart-direct-label">
            <circle
              className="dc-dot"
              style={{ ['--c' as string]: single!.color }}
              cx={sx(p[0])}
              cy={sy(p[1]!)}
              r={4}
            />
            <text className="dc-direct" x={sx(p[0])} y={sy(p[1]!) - 10} textAnchor="middle">
              {yFormat(p[1]!)}
            </text>
          </g>
        ))}
        {ends
          .filter((e) => keep.has(e.id) && e.x !== null)
          .map((e) => (
            <text
              key={`e${e.id}`}
              className="dc-direct dc-direct--name"
              x={e.x! + 8}
              y={e.y!}
              dy="0.32em"
              data-testid="chart-direct-label"
            >
              {series.find((s) => s.id === e.id)!.label}
            </text>
          ))}
        {atX !== null ? (
          <g className="dc-cross" aria-hidden="true">
            <line x1={sx(atX)} x2={sx(atX)} y1={m.top} y2={height - m.bottom} />
            {series.map((s) => {
              const p = s.points.find((q) => q[0] === atX);
              return p && p[1] !== null ? (
                <circle
                  key={s.id}
                  className="dc-dot dc-dot--hover"
                  style={{ ['--c' as string]: s.color }}
                  cx={sx(atX)}
                  cy={sy(p[1])}
                  r={4}
                />
              ) : null;
            })}
          </g>
        ) : null}
        <rect
          className="dc-hit"
          x={m.left}
          y={0}
          width={Math.max(1, width - right - m.left)}
          height={height}
          onPointerMove={onMove}
          onPointerLeave={() => setHover(null)}
          onClick={() => atX !== null && onPick?.(atX)}
          data-testid="chart-hit"
        />
      </svg>
      {atX !== null && showTip ? (
        <ChartTip
          x={sx(atX)}
          y={m.top}
          width={width}
          head={xFormat(atX)}
          rows={tipRows}
          note={
            markAt
              ? {
                  text: markAt.label,
                  ...(markAt.tone === 'danger' ? { tone: 'danger' as const } : {}),
                }
              : undefined
          }
        />
      ) : null}
    </div>
  );
}

/** A line chart in its frame: title, unit, legend for two or more series, table view. */
export function LineChart({
  title,
  def,
  unit,
  height = 220,
  testid,
  className,
  ...plot
}: Omit<LinePlotProps, 'width' | 'height' | 'ariaLabel'> & {
  title: string;
  def?: string;
  unit?: string;
  height?: number;
  className?: string;
}) {
  const xf = plot.xFormat ?? ((x: number) => String(Math.round(x)));
  const yf = plot.yFormat ?? ((y: number) => String(Math.round(y * 10) / 10));
  const xs = [...new Set(plot.series.flatMap((s) => s.points.map((p) => p[0])))].sort(
    (a, b) => a - b,
  );
  const legend: LegendItem[] = plot.series.map((s) => ({
    id: s.id,
    label: s.label,
    color: s.color,
  }));
  return (
    <ChartFrame
      title={title}
      {...(def ? { def } : {})}
      {...(unit ? { unit } : {})}
      legend={legend}
      height={height}
      {...(testid ? { testid } : {})}
      {...(className ? { className } : {})}
      table={{
        columns: ['x', ...plot.series.map((s) => s.label)],
        rows: xs.map((x) => [
          xf(x),
          ...plot.series.map((s) => {
            const p = s.points.find((q) => q[0] === x);
            return p && p[1] !== null ? yf(p[1]) : '';
          }),
        ]),
      }}
    >
      {({ width, height: h }) => <LinePlot {...plot} width={width} height={h} ariaLabel={title} />}
    </ChartFrame>
  );
}
