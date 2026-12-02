// A sealed tile keeps its place, so the row never reflows on reveal.
import { LockSimple } from '@phosphor-icons/react';
import type { ReactNode } from 'react';
import { Label } from './Term';
import { tip } from '../interact/Tooltip';
import { extent, linear } from './scale';

export function Sparkline({
  values,
  color = 'var(--series-1)',
  marks = [],
  width = 120,
  height = 28,
  testid,
}: {
  values: readonly (number | null)[];
  color?: string;
  /** Indices ticked under the line in the danger red. */
  marks?: readonly number[];
  width?: number;
  height?: number;
  testid?: string;
}) {
  const e = extent(values);
  if (!e || values.length < 2)
    return <svg className="dk-spark" width={width} height={height} aria-hidden="true" />;
  const pad = 3;
  const sx = linear([0, values.length - 1], [pad, width - pad]);
  const sy = linear(e[0] === e[1] ? [e[0] - 1, e[1] + 1] : e, [height - pad, pad]);
  let d = '';
  let pen = false;
  values.forEach((v, i) => {
    if (v === null) {
      pen = false;
      return;
    }
    d += `${pen ? 'L' : 'M'}${sx(i).toFixed(1)} ${sy(v).toFixed(1)}`;
    pen = true;
  });
  const lastI = values.reduce<number>((m, v, i) => (v === null ? m : i), -1);
  return (
    <svg
      className="dk-spark"
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      aria-hidden="true"
      data-testid={testid ?? 'sparkline'}
    >
      {marks.map((i) => (
        <line
          key={i}
          className="dk-spark__mark"
          x1={sx(i)}
          x2={sx(i)}
          y1={height - 4}
          y2={height}
        />
      ))}
      <path className="dk-spark__line" style={{ ['--c' as string]: color }} d={d} />
      {lastI >= 0 ? (
        <circle
          className="dk-spark__end"
          style={{ ['--c' as string]: color }}
          cx={sx(lastI)}
          cy={sy(values[lastI]!)}
          r={2.5}
        />
      ) : null}
    </svg>
  );
}

export interface KpiProps {
  label: string;
  /** The label's tooltip. */
  def?: string;
  /** Formatted: `1:23.456`, `38%`, `+2.1`. */
  value: string;
  unit?: string;
  /** `of 8 teams`, `n 26`, or lines of them (`.dk-sub__line`). */
  sub?: ReactNode;
  spark?: readonly (number | null)[];
  sparkColor?: string;
  sparkMarks?: readonly number[];
  /** Withheld until the teams it counts are revealed. */
  sealed?: { reason: string };
  tone?: 'danger' | 'personal' | 'fastest';
  href?: string;
  testid?: string;
  children?: ReactNode;
}

export function Kpi({
  label,
  def,
  value,
  unit,
  sub,
  spark,
  sparkColor,
  sparkMarks,
  sealed,
  tone,
  href,
  testid,
  children,
}: KpiProps) {
  const body = (
    <>
      <span className="dk-label">
        <Label def={def}>{label}</Label>
      </span>
      {sealed ? (
        <span
          className="dk-sealed"
          data-testid="kpi-sealed"
          {...tip(sealed.reason, { delay: 'quick' })}
        >
          <LockSimple aria-hidden="true" />
          <span>Sealed</span>
          <span className="visually-hidden">, {sealed.reason}</span>
        </span>
      ) : (
        <span className={`dk-figure${tone ? ` dk-figure--${tone}` : ''}`}>
          {/* Words in the figure's place ("Not measured") wrap; a figure never does. */}
          <span
            className={`dk-value${/[a-z]\s+[a-z]/i.test(value) ? ' dk-value--words' : ''}`}
            data-testid="kpi-value"
          >
            {value}
          </span>
          {unit ? <span className="dk-unit">{unit}</span> : null}
        </span>
      )}
      <span className="dk-foot">
        {sub && !sealed ? <span className="dk-sub">{sub}</span> : <span />}
        {spark && !sealed ? (
          <Sparkline
            values={spark}
            {...(sparkColor ? { color: sparkColor } : {})}
            {...(sparkMarks ? { marks: sparkMarks } : {})}
          />
        ) : null}
      </span>
      {children}
    </>
  );
  return href && !sealed ? (
    <a
      className="dk-tile dk-tile--link"
      href={href}
      data-testid={testid ?? 'kpi'}
      data-sealed="false"
    >
      {body}
    </a>
  ) : (
    <div className="dk-tile" data-testid={testid ?? 'kpi'} data-sealed={sealed ? 'true' : 'false'}>
      {body}
    </div>
  );
}

/** Columns of 180px or more, wrapping, never overflowing. */
export function KpiRow({
  children,
  testid,
  label,
  describedBy,
}: {
  children: ReactNode;
  testid?: string;
  /** Accessible name. */
  label?: string;
  /** The id of what qualifies every figure (the sample's size). */
  describedBy?: string;
}) {
  return (
    <div
      className="dk-row"
      data-testid={testid ?? 'kpi-row'}
      {...(label ? { role: 'group', 'aria-label': label } : {})}
      {...(describedBy ? { 'aria-describedby': describedBy } : {})}
    >
      {children}
    </div>
  );
}
