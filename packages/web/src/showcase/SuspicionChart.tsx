/**
 * How suspected each seat was as the build went, from the private layer only
 * (it exists in the page once the team is guessed or revealed): one line per
 * seat, in its role color, for the mean of the latest suspicion each teammate
 * had recorded of it, from 0 to 100%. The seat with the brief is drawn heavier
 * and says so in words at its end. Across, the build's own timeline, so it
 * reads under the lap chart; the inquiry answers close each line after the
 * sign-off. It grows with the playhead like the lap chart.
 */
import { useWidth } from '../components/charts';
import { ROLE_HEX } from '../lib/car-change';
import { suspicionSteps } from './build';
import { ROLES, type PrivateLayer } from './data';
import { percent, roleLabel } from './text';
import type { Timeline } from './timeline';

const H = 112;
/** Under the plot: the inquiry's mark. */
const FOOT = 16;
const TOP = 8;
const BOTTOM = 8;
const LABEL_W = 112;
const END_W = 168;
/** Below this width the end labels leave the plot and stand under it as a list. */
const NARROW = 560;
const LINE_H = 14;

/** Spread the end labels apart so none sits on another; each keeps its order by value. */
export function spreadLabels(ys: readonly number[], gap = LINE_H, lo = 0, hi = H): number[] {
  const order = ys.map((y, i) => ({ y, i })).sort((a, b) => a.y - b.y);
  const out = new Array<number>(ys.length);
  let prev = -Infinity;
  for (const o of order) {
    const y = Math.max(o.y, prev + gap, lo + gap / 2);
    out[o.i] = y;
    prev = y;
  }
  // Pushed past the bottom: slide the stack back up.
  const over = prev - (hi - gap / 2);
  if (over > 0) for (let i = 0; i < out.length; i++) out[i] = out[i]! - over;
  return out;
}

export function SuspicionChart({ tl, t, priv }: { tl: Timeline; t: number; priv: PrivateLayer }) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const steps = suspicionSteps(priv);
  const at = new Map(tl.events.map((e) => [e.event.seq, e.start]));
  const signoff = tl.events.find((e) => e.event.kind === 'signoff');
  const endX = signoff ? signoff.start + signoff.dur : tl.duration;
  const timeOf = (seq: number) => (seq === Infinity ? endX : (at.get(seq) ?? 0));
  const narrow = width > 0 && width < NARROW;
  const x0 = narrow ? 40 : LABEL_W;
  const x1 = Math.max(x0 + 40, width - (narrow ? 16 : END_W));
  const xOf = (s: number) => x0 + (Math.min(s, tl.duration) / tl.duration) * (x1 - x0);
  const yOf = (v: number) => TOP + (1 - v) * (H - TOP - BOTTOM);
  const visible = steps.filter((s) => timeOf(s.seq) <= t);
  const last = visible[visible.length - 1];
  const lines = ROLES.map((seat) => {
    const pts: { x: number; y: number }[] = [];
    let prevY: number | null = null;
    for (const s of visible) {
      const v = s.of[seat];
      if (v === null) continue;
      const x = xOf(timeOf(s.seq));
      const y = yOf(v);
      // A step: hold the last value until this one.
      if (prevY !== null) pts.push({ x, y: prevY });
      pts.push({ x, y });
      prevY = y;
    }
    if (prevY !== null && pts.length) pts.push({ x: xOf(Math.min(t, endX)), y: prevY });
    return { seat, pts, value: last?.of[seat] ?? null };
  });
  const ends = lines.filter((l) => l.value !== null);
  const endYs = spreadLabels(ends.map((l) => yOf(l.value!)));
  const summary = ends
    .map(
      (l) =>
        `${roleLabel(l.seat)} ${percent(l.value!)}${l.seat === priv.brief ? ', had the brief' : ''}`,
    )
    .join('; ');
  return (
    <figure className="sc-susp" data-testid="suspicion-chart">
      <figcaption className="sc-chart__head">
        <span className="sc-chart__title">Suspicion of each seat</span>
        <span className="sc-chart__fact">
          Mean of its teammates&rsquo; latest, recorded at turn ends
        </span>
      </figcaption>
      <div ref={ref} className="sc-chart__plot">
        {steps.length === 0 ? (
          <p className="sc-chart__empty">No seat recorded a suspicion</p>
        ) : visible.length === 0 ? (
          <p className="sc-chart__empty">None recorded yet</p>
        ) : width > 0 ? (
          <svg
            width={width}
            height={H + FOOT}
            role="img"
            aria-label={`Suspicion of each seat so far: ${summary || 'none yet'}.`}
          >
            {[0, 0.5, 1].map((v) => (
              <g key={v}>
                <line x1={x0} x2={x1} y1={yOf(v)} y2={yOf(v)} className="chart__grid" />
                <text
                  x={x0 - 8}
                  y={yOf(v)}
                  className="sc-susp__tick"
                  textAnchor="end"
                  dominantBaseline="middle"
                >
                  {v === 1 ? '100%' : Math.round(v * 100)}
                </text>
              </g>
            ))}
            {lines.map((l) =>
              l.pts.length ? (
                <polyline
                  key={l.seat}
                  className={`sc-susp__line${l.seat === priv.brief ? ' sc-susp__line--brief' : ''}`}
                  points={l.pts.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ')}
                  style={{ ['--role' as string]: ROLE_HEX[l.seat] }}
                  data-seat={l.seat}
                  data-testid="suspicion-line"
                />
              ) : null,
            )}
            {ends.map((l, i) => {
              const p = l.pts[l.pts.length - 1]!;
              return (
                <g key={l.seat} data-testid="suspicion-end" data-seat={l.seat}>
                  <circle
                    cx={p.x}
                    cy={p.y}
                    r={3}
                    className="sc-susp__end"
                    style={{ ['--role' as string]: ROLE_HEX[l.seat] }}
                  />
                  {narrow ? null : (
                    <text
                      x={x1 + 12}
                      y={endYs[i]}
                      dominantBaseline="middle"
                      className="sc-susp__label"
                    >
                      <tspan className="sc-susp__fig">{percent(l.value!)}</tspan>
                      <tspan dx={6}>{roleLabel(l.seat)}</tspan>
                      {l.seat === priv.brief ? (
                        <tspan className="sc-susp__brief"> had the brief</tspan>
                      ) : null}
                    </text>
                  )}
                </g>
              );
            })}
            {signoff && t >= endX ? (
              <text x={xOf(endX)} y={H + FOOT - 3} className="sc-susp__tick" textAnchor="end">
                Inquiry
              </text>
            ) : null}
            <line x1={xOf(t)} x2={xOf(t)} y1={0} y2={H} className="sc-chart__head-line" />
          </svg>
        ) : (
          <div style={{ height: H + FOOT }} />
        )}
        {narrow && ends.length ? (
          <ul className="sc-susp__legend" aria-hidden="true">
            {[...ends]
              .sort((a, b) => b.value! - a.value!)
              .map((l) => (
                <li key={l.seat} style={{ ['--role' as string]: ROLE_HEX[l.seat] }}>
                  <span className="sc-susp__swatch" />
                  <span className="sc-susp__fig">{percent(l.value!)}</span>
                  {roleLabel(l.seat)}
                  {l.seat === priv.brief ? <strong> had the brief</strong> : null}
                </li>
              ))}
          </ul>
        ) : null}
      </div>
    </figure>
  );
}
