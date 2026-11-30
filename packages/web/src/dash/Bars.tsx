/**
 * Bars from zero (DESIGN.md section 19). Every bar grows from one baseline at zero, so its length
 * is its value; a negative value grows the other way from the same line. Bars are at most 24px
 * thick with a 2px rounded data end and a square baseline end, the value at the tip, the category
 * beside the baseline. Each bar is its own hit target (the whole band, not the painted pixels),
 * with a tooltip on hover and on focus, and a bar with an `href` opens what it draws.
 */
import { useState } from 'react';
import { ChartFrame, ChartTip } from './frame';
import { barPath, linear, niceTicks, zeroDomain, type Domain } from './scale';

export interface BarItem {
  id: string;
  label: string;
  value: number | null;
  /** A CSS color token; the grey series color when absent. */
  color?: string;
  href?: string;
  /** A word or two more for its tooltip: `3 teams`. */
  note?: string;
}

export interface BarsProps {
  items: readonly BarItem[];
  width: number;
  height?: number;
  ariaLabel: string;
  orient?: 'h' | 'v';
  format?: (v: number) => string;
  domain?: Domain;
  /** Label every bar's value at its tip (the default when there are few bars). */
  values?: boolean;
  testid?: string;
}

const THICK = 24;

export function BarsPlot({
  items,
  width,
  height,
  ariaLabel,
  orient = 'h',
  format = (v) => String(v),
  domain,
  values,
  testid,
}: BarsProps) {
  const [hover, setHover] = useState<string | null>(null);
  const d = domain ?? zeroDomain(items.map((i) => i.value ?? 0));
  const labelValues = values ?? items.length <= 12;
  const ticks = niceTicks(d[0], d[1], 4);
  const longest = items.reduce((m, i) => Math.max(m, i.label.length), 1);

  if (orient === 'h') {
    const labelW = Math.min(Math.round(width * 0.4), longest * 7 + 12);
    const valueW = labelValues ? 56 : 8;
    const band = 32;
    const h = height ?? items.length * band + 22;
    const sx = linear(d, [labelW, Math.max(labelW + 1, width - valueW)]);
    const base = sx(0);
    const thick = Math.min(THICK, band - 12);
    return (
      <div className="dc-bars" data-testid={testid}>
        <svg width={width} height={h} role="img" aria-label={ariaLabel} className="dc-svg">
          {ticks.map((t) => (
            <g key={t}>
              <line className="dc-grid" x1={sx(t)} x2={sx(t)} y1={0} y2={h - 18} />
              <text className="dc-tick" x={sx(t)} y={h - 4} textAnchor="middle">
                {format(t)}
              </text>
            </g>
          ))}
          <line className="dc-base" x1={base} x2={base} y1={0} y2={h - 18} />
          {items.map((it, i) => {
            const y = i * band;
            const v = it.value;
            const end = v === null ? base : sx(v);
            const bar = (
              <g
                key={it.id}
                className={`dc-bar${hover === it.id ? ' is-hover' : ''}`}
                data-testid="chart-bar"
                data-id={it.id}
                data-value={v ?? ''}
                tabIndex={it.href ? undefined : 0}
                role={it.href ? undefined : 'img'}
                aria-label={`${it.label}: ${v === null ? 'none' : format(v)}`}
                onPointerEnter={() => setHover(it.id)}
                onPointerLeave={() => setHover(null)}
                onFocus={() => setHover(it.id)}
                onBlur={() => setHover(null)}
              >
                <rect className="dc-hit" x={0} y={y} width={width} height={band} />
                <text
                  className="dc-cat"
                  x={labelW - 10}
                  y={y + band / 2}
                  dy="0.32em"
                  textAnchor="end"
                >
                  {it.label}
                </text>
                <path
                  className="dc-bar__fill"
                  style={{ ['--c' as string]: it.color ?? 'var(--series-1)' }}
                  d={barPath('h', base, end, y + (band - thick) / 2, thick)}
                />
                {labelValues && v !== null ? (
                  <text
                    className="dc-direct"
                    x={end + (v >= 0 ? 6 : -6)}
                    y={y + band / 2}
                    dy="0.32em"
                    textAnchor={v >= 0 ? 'start' : 'end'}
                  >
                    {format(v)}
                  </text>
                ) : null}
              </g>
            );
            return it.href ? (
              <a
                key={it.id}
                href={it.href}
                aria-label={`${it.label}: ${v === null ? 'none' : format(v)}`}
              >
                {bar}
              </a>
            ) : (
              bar
            );
          })}
        </svg>
        {hover ? (
          <BarTip
            items={items}
            id={hover}
            width={width}
            x={(() => {
              const it = items.find((x) => x.id === hover)!;
              return it.value === null ? base : sx(it.value);
            })()}
            y={items.findIndex((x) => x.id === hover) * band}
            format={format}
          />
        ) : null}
      </div>
    );
  }

  // Columns: categories along the bottom, values up from the baseline.
  const h = height ?? 200;
  const top = labelValues ? 18 : 8;
  const bottom = 22;
  const left = 8;
  const n = Math.max(1, items.length);
  const bandW = (width - left) / n;
  const thick = Math.min(THICK, bandW - 4);
  const sy = linear(d, [h - bottom, top]);
  const base = sy(0);
  const step = Math.max(1, Math.ceil((n * 36) / Math.max(1, width - left)));
  return (
    <div className="dc-bars" data-testid={testid}>
      <svg width={width} height={h} role="img" aria-label={ariaLabel} className="dc-svg">
        {ticks.map((t) => (
          <line key={t} className="dc-grid" x1={left} x2={width} y1={sy(t)} y2={sy(t)} />
        ))}
        <line className="dc-base" x1={left} x2={width} y1={base} y2={base} />
        {items.map((it, i) => {
          const x = left + i * bandW;
          const v = it.value;
          const end = v === null ? base : sy(v);
          return (
            <g
              key={it.id}
              className={`dc-bar${hover === it.id ? ' is-hover' : ''}`}
              data-testid="chart-bar"
              data-id={it.id}
              data-value={v ?? ''}
              tabIndex={0}
              role="img"
              aria-label={`${it.label}: ${v === null ? 'none' : format(v)}`}
              onPointerEnter={() => setHover(it.id)}
              onPointerLeave={() => setHover(null)}
              onFocus={() => setHover(it.id)}
              onBlur={() => setHover(null)}
            >
              <rect className="dc-hit" x={x} y={0} width={bandW} height={h} />
              <path
                className="dc-bar__fill"
                style={{ ['--c' as string]: it.color ?? 'var(--series-1)' }}
                d={barPath('v', base, end, x + (bandW - thick) / 2, thick)}
              />
              {i % step === 0 ? (
                <text className="dc-tick" x={x + bandW / 2} y={h - 6} textAnchor="middle">
                  {it.label}
                </text>
              ) : null}
            </g>
          );
        })}
      </svg>
      {hover ? (
        <BarTip
          items={items}
          id={hover}
          width={width}
          x={left + items.findIndex((x) => x.id === hover) * bandW + bandW / 2}
          y={top}
          format={format}
        />
      ) : null}
    </div>
  );
}

function BarTip({
  items,
  id,
  width,
  x,
  y,
  format,
}: {
  items: readonly BarItem[];
  id: string;
  width: number;
  x: number;
  y: number;
  format: (v: number) => string;
}) {
  const it = items.find((i) => i.id === id);
  if (!it) return null;
  return (
    <ChartTip
      x={x}
      y={y}
      width={width}
      head={it.label}
      rows={[
        {
          id: it.id,
          value: it.value === null ? 'None' : format(it.value),
          label: it.note ?? '',
          color: it.color ?? 'var(--series-1)',
          kind: 'block',
        },
      ]}
    />
  );
}

/** Bars in their frame. Horizontal bars size their own height to their count. */
export function Bars({
  title,
  def,
  unit,
  testid,
  className,
  height,
  ...plot
}: Omit<BarsProps, 'width' | 'ariaLabel'> & {
  title: string;
  def?: string;
  unit?: string;
  className?: string;
}) {
  const f = plot.format ?? ((v: number) => String(v));
  const h = height ?? (plot.orient === 'v' ? 200 : plot.items.length * 32 + 22);
  return (
    <ChartFrame
      title={title}
      {...(def ? { def } : {})}
      {...(unit ? { unit } : {})}
      height={h}
      {...(testid ? { testid } : {})}
      {...(className ? { className } : {})}
      table={{
        columns: ['', title],
        rows: plot.items.map((i) => [i.label, i.value === null ? '' : f(i.value)]),
      }}
    >
      {({ width }) => <BarsPlot {...plot} width={width} height={h} ariaLabel={title} />}
    </ChartFrame>
  );
}
