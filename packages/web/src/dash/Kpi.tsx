/**
 * The KPI tile and its sparkline (DESIGN.md section 19). A tile is a label (a word or two, its
 * definition in its tooltip), one figure, its unit and its count in the grey, and a sparkline of how
 * the figure came to be (lap time change by change, the loss iteration by iteration). A figure the
 * reveal rule still holds is sealed: the tile keeps its place and says so with a lock and one word,
 * so the row never reflows when it opens. A tile with an `href` opens what it counts.
 */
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
  /** The line's color; the last point is drawn in it, full strength. */
  color?: string;
  /** Indices drawn as a tick under the line in the sabotage red (by the reveal rule). */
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
  /** What the figure is, for the label's tooltip. */
  def?: string;
  /** The figure, formatted: `1:23.456`, `38%`, `+2.1`. */
  value: string;
  unit?: string;
  /** Its count or base, in the grey: `of 8 teams`, `n 26`; or lines of them (`.dk-sub__line`). */
  sub?: ReactNode;
  spark?: readonly (number | null)[];
  sparkColor?: string;
  sparkMarks?: readonly number[];
  /** The reveal rule still holds it: `{ reason: 'Opens once every team it counts is revealed' }`. */
  sealed?: { reason: string };
  /** The figure's own meaning colour, sparingly: a sabotage cost in red. */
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

/** A row of tiles: as many columns as fit at 180px or more, so it wraps and never overflows. */
export function KpiRow({
  children,
  testid,
  label,
  describedBy,
}: {
  children: ReactNode;
  testid?: string;
  /** The row's name, for a screen reader: `Headline figures`. */
  label?: string;
  /** The id of what qualifies every figure of the row (the sample's size). */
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
