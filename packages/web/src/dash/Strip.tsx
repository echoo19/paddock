/**
 * The strip (dot) plot (DESIGN.md section 19): one row per category, a dot per value along a shared
 * axis, a reference line (zero: the standard driver, the reference row) the dots are read against.
 * No line joins the dots: they are separate measurements, not a series. Dots are 8px with a 2px
 * ring in the ground's color, so they stay apart where they overlap; each has a 24px hit target and
 * its own tooltip. A dot without a value is drawn as nothing, and its row says so in the tooltip.
 */
import { useState } from 'react';
import { ChartFrame, ChartTip } from './frame';
import { extent, linear, niceDomain, niceTicks, type Domain } from './scale';

export interface StripDot {
  id: string;
  value: number | null;
  /** What the dot is, for its tooltip: an entry, a track. */
  label: string;
  color?: string;
  href?: string;
}

export interface StripRow {
  id: string;
  label: string;
  dots: readonly StripDot[];
}

export interface StripProps {
  rows: readonly StripRow[];
  width: number;
  ariaLabel: string;
  format?: (v: number) => string;
  domain?: Domain;
  /** Where the reference line is drawn, and its word: `{ at: 0, label: 'Standard' }`. */
  reference?: { at: number; label: string };
  testid?: string;
}

const BAND = 30;

export function StripPlot({
  rows,
  width,
  ariaLabel,
  format = (v) => String(v),
  domain,
  reference,
  testid,
}: StripProps) {
  const [hover, setHover] = useState<{ row: string; dot: string } | null>(null);
  const all = rows.flatMap((r) => r.dots.map((d) => d.value));
  const e = extent([...all, ...(reference ? [reference.at] : [])]) ?? [0, 1];
  const d = domain ?? niceDomain(e[0], e[1], 4);
  const longest = rows.reduce((m, r) => Math.max(m, r.label.length), 1);
  const labelW = Math.min(Math.round(width * 0.4), longest * 7 + 12);
  const sx = linear(d, [labelW + 6, width - 10]);
  const h = rows.length * BAND + 22;
  const ticks = niceTicks(d[0], d[1], Math.max(2, Math.floor((width - labelW) / 80)));
  const shown = hover
    ? (() => {
        const ri = rows.findIndex((r) => r.id === hover.row);
        const dot = rows[ri]?.dots.find((x) => x.id === hover.dot);
        return dot ? { ri, dot, row: rows[ri]! } : null;
      })()
    : null;
  return (
    <div className="dc-strip" data-testid={testid}>
      <svg width={width} height={h} role="img" aria-label={ariaLabel} className="dc-svg">
        {ticks.map((t) => (
          <g key={t}>
            <line className="dc-grid" x1={sx(t)} x2={sx(t)} y1={0} y2={h - 18} />
            <text className="dc-tick" x={sx(t)} y={h - 4} textAnchor="middle">
              {format(t)}
            </text>
          </g>
        ))}
        {reference ? (
          <g data-testid="chart-reference">
            <line
              className="dc-base"
              x1={sx(reference.at)}
              x2={sx(reference.at)}
              y1={0}
              y2={h - 18}
            />
          </g>
        ) : null}
        {rows.map((r, ri) => {
          const y = ri * BAND + BAND / 2;
          return (
            <g key={r.id} data-testid="chart-strip-row" data-id={r.id}>
              <line className="dc-grid" x1={labelW + 6} x2={width - 10} y1={y} y2={y} />
              <text className="dc-cat" x={labelW} y={y} dy="0.32em" textAnchor="end">
                {r.label}
              </text>
              {r.dots.map((dot) =>
                dot.value === null ? null : (
                  <g
                    key={dot.id}
                    className={`dc-pt${hover?.row === r.id && hover.dot === dot.id ? ' is-hover' : ''}`}
                    data-testid="chart-dot"
                    data-value={dot.value}
                    data-href={dot.href}
                    tabIndex={0}
                    role="img"
                    aria-label={`${r.label}, ${dot.label}: ${format(dot.value)}`}
                    onPointerEnter={() => setHover({ row: r.id, dot: dot.id })}
                    onPointerLeave={() => setHover(null)}
                    onFocus={() => setHover({ row: r.id, dot: dot.id })}
                    onBlur={() => setHover(null)}
                    onClick={() => dot.href && (window.location.href = dot.href)}
                  >
                    <circle className="dc-hit" cx={sx(dot.value)} cy={y} r={12} />
                    <circle
                      className="dc-dot dc-dot--ring"
                      style={{ ['--c' as string]: dot.color ?? 'var(--series-1)' }}
                      cx={sx(dot.value)}
                      cy={y}
                      r={4}
                    />
                  </g>
                ),
              )}
            </g>
          );
        })}
      </svg>
      {shown ? (
        <ChartTip
          x={sx(shown.dot.value!)}
          y={shown.ri * BAND}
          width={width}
          head={shown.row.label}
          rows={[
            {
              id: shown.dot.id,
              value: format(shown.dot.value!),
              label: shown.dot.label,
              color: shown.dot.color ?? 'var(--series-1)',
              kind: 'dot',
            },
          ]}
          note={reference ? { text: `Against ${reference.label}` } : undefined}
        />
      ) : null}
    </div>
  );
}

export function Strip({
  title,
  def,
  unit,
  testid,
  className,
  legend,
  ...plot
}: Omit<StripProps, 'width' | 'ariaLabel'> & {
  title: string;
  def?: string;
  unit?: string;
  className?: string;
  legend?: { id: string; label: string; color: string }[];
}) {
  const f = plot.format ?? ((v: number) => String(v));
  const h = plot.rows.length * BAND + 22;
  const labels = [...new Set(plot.rows.flatMap((r) => r.dots.map((d) => d.label)))];
  return (
    <ChartFrame
      title={title}
      {...(def ? { def } : {})}
      {...(unit ? { unit } : {})}
      {...(legend ? { legend: legend.map((l) => ({ ...l, kind: 'dot' as const })) } : {})}
      height={h}
      {...(testid ? { testid } : {})}
      {...(className ? { className } : {})}
      table={{
        columns: ['', ...labels],
        rows: plot.rows.map((r) => [
          r.label,
          ...labels.map((l) => {
            const v = r.dots.find((d) => d.label === l)?.value;
            return v === null || v === undefined ? '' : f(v);
          }),
        ]),
      }}
    >
      {({ width }) => <StripPlot {...plot} width={width} ariaLabel={title} />}
    </ChartFrame>
  );
}
