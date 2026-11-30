/**
 * The lab's two charts, drawn only where they carry the point (DESIGN.md section 3, "Charts"):
 *
 * - The loss curves: every job's fit loss after each DAgger iteration, on one axis so the jobs
 *   compare; the submitted job's line in ink, the others in ink 3, a job that failed or was stopped
 *   ending where it ended, with a cross.
 * - The per-track gaps: on each track, the network's median race gap to the standard driver and the
 *   reference row's on the same runs, on one signed percent axis with zero marked.
 *
 * Hairline grid, 1.5px marks, ticks at 12px, one series color; the labels say what each mark is.
 */
import { useWidth } from '../components/charts';
import { signedPct } from './text';
import type { LabJob, ShowcaseLabTrackRow } from './data';
import { endedEarly } from './text';

function niceTicks(lo: number, hi: number, n = 4): number[] {
  const span = hi - lo || 1;
  const raw = span / n;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) ?? raw;
  const out: number[] = [];
  // From the step at or below `lo` to the first at or above `hi`, so every mark is inside.
  const end = Math.ceil(hi / step - 1e-9) * step;
  for (let v = Math.floor(lo / step + 1e-9) * step; v <= end + 1e-9; v += step)
    out.push(Number(v.toFixed(6)));
  return out;
}

const H = 168;
const PAD = { l: 44, r: 112, t: 10, b: 26 };

export function LossChart({
  jobs,
  submitted,
}: {
  jobs: readonly LabJob[];
  submitted: string | null;
}) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const withLines = jobs.filter((j) => j.progress.length > 0);
  const maxIt = Math.max(1, ...jobs.map((j) => j.config.iterations));
  const losses = withLines.flatMap((j) => j.progress.map((p) => p.loss));
  const hi = losses.length ? Math.max(...losses) : 1;
  const ticks = niceTicks(0, hi);
  const top = ticks.at(-1) ?? hi;
  const w = Math.max(240, width);
  const x = (it: number) => PAD.l + ((it - 1) / Math.max(1, maxIt - 1)) * (w - PAD.l - PAD.r);
  const y = (v: number) => PAD.t + (1 - v / top) * (H - PAD.t - PAD.b);
  const summary = withLines
    .map((j) => `job ${j.n} ${j.progress.at(-1)!.loss.toFixed(3)} after ${j.progress.length}`)
    .join('; ');
  return (
    <figure className="lab-chart" data-testid="lab-loss-chart">
      <figcaption className="lab-chart__head">
        <span className="lab-chart__title">Fit loss by iteration</span>
        <span className="lab-chart__fact">Every job on one axis; the submitted one in ink</span>
      </figcaption>
      <div ref={ref} className="lab-chart__plot">
        {withLines.length === 0 ? (
          <p className="lab-chart__empty">No job reported an iteration</p>
        ) : width > 0 ? (
          <svg width={w} height={H} role="img" aria-label={`Fit loss: ${summary}.`}>
            {ticks.map((v) => (
              <g key={v}>
                <line x1={PAD.l} x2={w - PAD.r} y1={y(v)} y2={y(v)} className="chart__grid" />
                <text
                  x={PAD.l - 8}
                  y={y(v)}
                  className="lab-chart__tick"
                  textAnchor="end"
                  dominantBaseline="middle"
                >
                  {v.toFixed(v === 0 ? 0 : 2)}
                </text>
              </g>
            ))}
            {[1, maxIt].map((it) => (
              <text
                key={it}
                x={x(it)}
                y={H - 6}
                className="lab-chart__tick"
                textAnchor={it === 1 ? 'start' : 'end'}
              >
                {it === 1 ? 'Iteration 1' : maxIt}
              </text>
            ))}
            {withLines.map((j) => {
              const pts = j.progress.map((p) => [x(p.iteration), y(p.loss)] as const);
              const last = pts.at(-1)!;
              const lead = j.job_id === submitted;
              const ended = endedEarly(j);
              return (
                <g
                  key={j.job_id}
                  className={`lab-loss${lead ? ' lab-loss--lead' : ''}${ended ? ' lab-loss--ended' : ''}`}
                  data-testid="lab-loss-line"
                  data-job={j.job_id}
                  data-state={j.state}
                >
                  <polyline
                    points={pts.map(([a, b]) => `${a.toFixed(1)},${b.toFixed(1)}`).join(' ')}
                  />
                  {ended ? (
                    <path
                      className="lab-loss__x"
                      d={`M${last[0] - 4},${last[1] - 4}l8,8M${last[0] + 4},${last[1] - 4}l-8,8`}
                    />
                  ) : (
                    <circle cx={last[0]} cy={last[1]} r={2.5} className="lab-loss__end" />
                  )}
                  <text
                    x={w - PAD.r + 10}
                    y={last[1]}
                    dominantBaseline="middle"
                    className="lab-loss__label"
                  >
                    Job {j.n}
                    <tspan className="lab-loss__state">
                      {' '}
                      {ended ? j.state : j.progress.at(-1)!.loss.toFixed(3)}
                    </tspan>
                  </text>
                </g>
              );
            })}
          </svg>
        ) : (
          <div style={{ height: H }} />
        )}
      </div>
    </figure>
  );
}

const ROW = 30;

export function GapChart({
  tracks,
  self = false,
}: {
  tracks: readonly ShowcaseLabTrackRow[];
  /** The reference row's own chart: its medians only, with no reference beside them. */
  self?: boolean;
}) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const rows = tracks.map((t) => ({
    t,
    own: t.network.median_race_gap_pct,
    ref: t.reference?.median_race_gap_pct ?? null,
    name: t.name,
  }));
  const vals = rows.flatMap((r) => [r.own, r.ref]).filter((v): v is number => v !== null);
  const lo = Math.min(0, ...vals);
  const hi = Math.max(0.5, ...vals);
  const ticks = niceTicks(lo, hi, 4);
  // The name column fits the longest name and its set at the label's size (about 7px a character):
  // a generated track's name is long.
  const L = Math.max(
    132,
    ...rows.map((r) => Math.ceil((r.name.length + (r.t.set === 'public' ? 7 : 0)) * 7) + 20),
  );
  const R = 24;
  const w = Math.max(280, width);
  const span = (ticks.at(-1) ?? hi) - Math.min(lo, ticks[0] ?? 0);
  const x0 = Math.min(lo, ticks[0] ?? 0);
  const x = (v: number) => L + ((v - x0) / (span || 1)) * (w - L - R);
  const height = rows.length * ROW + 34;
  return (
    <figure className="lab-chart" data-testid="lab-gap-chart">
      <figcaption className="lab-chart__head">
        <span className="lab-chart__title">Race gap by track</span>
        <span className="lab-chart__fact">
          {self ? (
            <>
              <span className="lab-dot lab-dot--own" /> the committed instinct, median of the races
              both finished
            </>
          ) : (
            <>
              <span className="lab-dot lab-dot--own" /> this network{' '}
              <span className="lab-dot lab-dot--ref" /> the committed instinct, median of the races
              both finished
            </>
          )}
        </span>
      </figcaption>
      <div ref={ref} className="lab-chart__plot">
        {width > 0 ? (
          <svg
            width={w}
            height={height}
            role="img"
            aria-label={`Race gap to the standard driver by track: ${rows
              .map(
                (r) =>
                  `${r.name} ${signedPct(r.own)}${self ? '' : `, reference ${signedPct(r.ref)}`}`,
              )
              .join('; ')}.`}
          >
            {ticks.map((v) => (
              <g key={v}>
                <line
                  x1={x(v)}
                  x2={x(v)}
                  y1={4}
                  y2={height - 26}
                  className={v === 0 ? 'chart__zero' : 'chart__grid'}
                />
                <text x={x(v)} y={height - 8} className="lab-chart__tick" textAnchor="middle">
                  {v === 0 ? '0' : `${v > 0 ? '+' : '−'}${Math.abs(v)}%`}
                </text>
              </g>
            ))}
            {rows.map((r, i) => {
              const cy = 8 + i * ROW + ROW / 2;
              return (
                <g key={r.t.track_id} data-testid="lab-gap-row" data-track={r.t.track_id}>
                  <text x={0} y={cy} dominantBaseline="middle" className="lab-gap__name">
                    {r.name}
                    {r.t.set === 'public' ? <tspan className="lab-gap__set"> public</tspan> : null}
                  </text>
                  {r.own !== null && r.ref !== null ? (
                    <line x1={x(r.ref)} x2={x(r.own)} y1={cy} y2={cy} className="lab-gap__link" />
                  ) : null}
                  {r.ref !== null ? (
                    <circle cx={x(r.ref)} cy={cy} r={4} className="lab-gap__ref" />
                  ) : null}
                  {r.own !== null ? (
                    <circle cx={x(r.own)} cy={cy} r={4.5} className="lab-gap__own" />
                  ) : (
                    <text
                      x={w - R}
                      y={cy}
                      dominantBaseline="middle"
                      textAnchor="end"
                      className="lab-chart__tick"
                      data-testid="lab-gap-none"
                    >
                      no race finished
                    </text>
                  )}
                </g>
              );
            })}
          </svg>
        ) : (
          <div style={{ height }} />
        )}
      </div>
    </figure>
  );
}
