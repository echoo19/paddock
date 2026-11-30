/**
 * The donut (DESIGN.md section 19): one whole split into a few parts (how a budget was spent, how
 * the votes fell). The parts in the given order clockwise from twelve, a 2px surface gap between
 * them, the whole (or the one figure that matters) in the hole, and a legend beside it with each
 * part's value, so identity is never colour alone. Each part has its own tooltip on hover and on
 * focus. More than six parts is the wrong chart: fold the rest into one, or use bars.
 */
import { useState } from 'react';
import { ChartFrame } from './frame';
import { arcPath, arcs } from './scale';

export interface Slice {
  id: string;
  label: string;
  value: number;
  /** A CSS color token. */
  color: string;
}

export interface DonutProps {
  slices: readonly Slice[];
  ariaLabel: string;
  size?: number;
  format?: (v: number) => string;
  /** What the hole says: the total by default. */
  center?: { value: string; label?: string };
  testid?: string;
}

export function DonutPlot({
  slices,
  ariaLabel,
  size = 140,
  format = String,
  center,
  testid,
}: DonutProps) {
  const [hover, setHover] = useState<string | null>(null);
  const r1 = size / 2;
  const r0 = r1 - Math.max(10, Math.round(size * 0.14));
  const total = slices.reduce((s, x) => s + Math.max(0, x.value), 0);
  const a = arcs(
    slices.map((s) => s.value),
    r1,
  );
  const hovered = slices.find((s) => s.id === hover);
  const share = (v: number) => (total > 0 ? `${Math.round((v / total) * 100)}%` : '0%');
  const hole = hovered
    ? { value: format(hovered.value), label: hovered.label }
    : (center ?? { value: format(total), label: 'Total' });
  return (
    <div className="dc-donut" data-testid={testid}>
      <svg width={size} height={size} role="img" aria-label={ariaLabel} className="dc-svg">
        {total <= 0 ? (
          <path className="dc-donut__empty" d={arcPath(r1, r1, r0, r1, 0, Math.PI * 2)} />
        ) : null}
        {slices.map((s, i) => {
          const arc = a[i]!;
          if (arc.a1 <= arc.a0) return null;
          return (
            <path
              key={s.id}
              className={`dc-slice${hover === s.id ? ' is-hover' : ''}`}
              style={{ ['--c' as string]: s.color }}
              d={arcPath(r1, r1, r0, r1, arc.a0, arc.a1)}
              tabIndex={0}
              role="img"
              aria-label={`${s.label}: ${format(s.value)}, ${share(s.value)}`}
              data-testid="chart-slice"
              data-id={s.id}
              onPointerEnter={() => setHover(s.id)}
              onPointerLeave={() => setHover(null)}
              onFocus={() => setHover(s.id)}
              onBlur={() => setHover(null)}
            />
          );
        })}
      </svg>
      <div
        className="dc-donut__hole"
        style={{ ['--size' as string]: `${size}px` }}
        aria-hidden="true"
      >
        <span className="dc-donut__value">{hole.value}</span>
        {hole.label ? <span className="dc-donut__label">{hole.label}</span> : null}
        {hovered ? <span className="dc-donut__label">{share(hovered.value)}</span> : null}
      </div>
      <ul className="dc-donut__legend" data-testid="chart-legend">
        {slices.map((s) => (
          <li
            key={s.id}
            className={`dc-donut__item${hover === s.id ? ' is-hover' : ''}`}
            onPointerEnter={() => setHover(s.id)}
            onPointerLeave={() => setHover(null)}
          >
            <span
              className="dc-key dc-key--block"
              style={{ ['--key' as string]: s.color }}
              aria-hidden="true"
            />
            <span className="dc-donut__name">{s.label}</span>
            <span className="dc-donut__num">{format(s.value)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function Donut({
  title,
  def,
  unit,
  testid,
  className,
  ...plot
}: Omit<DonutProps, 'ariaLabel'> & {
  title: string;
  def?: string;
  unit?: string;
  className?: string;
}) {
  const f = plot.format ?? String;
  return (
    <ChartFrame
      title={title}
      {...(def ? { def } : {})}
      {...(unit ? { unit } : {})}
      {...(testid ? { testid } : {})}
      {...(className ? { className } : {})}
      table={{ columns: ['', title], rows: plot.slices.map((s) => [s.label, f(s.value)]) }}
    >
      {() => <DonutPlot {...plot} ariaLabel={title} />}
    </ChartFrame>
  );
}
