/**
 * A lab's session on one time axis, from the join to the close: the laps charged as a step line
 * (a job is charged when it starts, a refund comes back when it ends), each job as a bar from its
 * start to its end in a lane of its own, the practices as ticks, the submission as a flag and the
 * close as the axis's end. A playhead marks the popup player's time. Every mark has a tooltip.
 */
import { useState } from 'react';
import { ChartTip, useSize, type TipRow } from '../dash/frame';
import { linear, niceTicks } from '../dash/scale';
import type { LabJob, ShowcaseLabEntry } from './data';
import { int, JOB_STATE } from './text';

type Lab = NonNullable<ShowcaseLabEntry['lab']>;

const ms = (iso: string | null | undefined) => (iso ? Date.parse(iso) : NaN);

/** The session's time axis: the join (or the creation) to the close (or the deadline). */
export function sessionSpan(lab: Lab): { from: number; to: number } {
  const from = ms(lab.joined_at ?? lab.created_at);
  let to = ms(lab.closed_at ?? lab.deadline_at);
  if (!Number.isFinite(to) || to <= from) to = from + 1000;
  return { from, to };
}

/** Seconds from the session's start. */
export const secondsAt = (lab: Lab, iso: string | null | undefined) =>
  (ms(iso) - sessionSpan(lab).from) / 1000;

/** "0:04", "12:30", "2:14:05": elapsed time from the join. */
export function elapsed(s: number): string {
  const v = Math.max(0, Math.round(s));
  const h = Math.floor(v / 3600);
  const m = Math.floor((v % 3600) / 60);
  const r = v % 60;
  return h
    ? `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`
    : `${m}:${String(r).padStart(2, '0')}`;
}

/**
 * The session's clock as its marks print it: minutes and seconds, or seconds to the tenth for a
 * session shorter than a minute (a scripted one), so neighbouring marks never read alike.
 */
export function sessionClock(lab: Lab): (s: number) => string {
  const { from, to } = sessionSpan(lab);
  const dur = (to - from) / 1000;
  if (dur >= 60) return elapsed;
  return (s) => `${Math.max(0, s).toFixed(dur < 10 ? 1 : 0)} s`;
}

export interface SessionMark {
  id: string;
  t: number;
  label: string;
}

/** The step line of laps charged: up at each job's start, down at a refunded job's end. */
export function chargedSteps(lab: Lab, jobs: readonly LabJob[]): [number, number][] {
  const ev: [number, number][] = [];
  for (const j of jobs) {
    ev.push([secondsAt(lab, j.started_at), j.laps_charged]);
    if (j.refunded) ev.push([secondsAt(lab, j.ended_at ?? lab.closed_at), -j.laps_charged]);
  }
  ev.sort((a, b) => a[0] - b[0]);
  const out: [number, number][] = [[0, 0]];
  let v = 0;
  for (const [t, d] of ev) {
    v += d;
    out.push([Math.max(0, t), v]);
  }
  return out;
}

export function Session({
  lab,
  jobs,
  submitted,
  tone,
  t,
  height,
  testid = 'lab-session',
}: {
  lab: Lab;
  jobs: readonly LabJob[];
  submitted: string | null;
  /** The entry's colour, for the submitted job. */
  tone: string;
  /** The player's time, in seconds from the join. */
  t?: number | undefined;
  height: number;
  testid?: string;
}) {
  const [ref, size] = useSize<HTMLDivElement>();
  const [hover, setHover] = useState<string | null>(null);
  const span = sessionSpan(lab);
  const dur = (span.to - span.from) / 1000;
  const clk = sessionClock(lab);
  const width = size.width;
  const L = 52;
  const R = 12;
  const steps = chargedSteps(lab, jobs);
  const peak = Math.max(1, ...steps.map((s) => s[1]));
  const lanes = Math.max(1, jobs.length);
  const top = 8;
  const burnH = Math.max(36, Math.min(72, Math.round(height * 0.28)));
  const axisH = 22;
  const markH = 14;
  const laneTop = top + burnH + 14;
  const laneH = Math.max(14, Math.min(28, (height - laneTop - axisH - markH - 6) / lanes));
  const marksY = laneTop + lanes * laneH + 6;
  const sx = linear([0, dur], [L, Math.max(L + 1, width - R)]);
  const sy = linear([0, peak], [top + burnH, top]);
  const ticks = niceTicks(0, dur, Math.max(2, Math.floor((width - L) / 110))).filter(
    (v) => v <= dur + 1e-9,
  );
  const burn = steps
    .map(([x, y], i) => {
      const px = sx(Math.min(dur, x)).toFixed(1);
      const prev = i > 0 ? sy(steps[i - 1]![1]).toFixed(1) : sy(0).toFixed(1);
      return `${i === 0 ? 'M' : 'L'}${px} ${prev}L${px} ${sy(y).toFixed(1)}`;
    })
    .join('');
  const lastY = sy(steps.at(-1)![1]).toFixed(1);
  const burnPath = `${burn}L${sx(dur).toFixed(1)} ${lastY}`;
  const subAt = lab.submission ? secondsAt(lab, lab.submission.at) : null;
  const practices: SessionMark[] = lab.practices.map((p) => ({
    id: `p${p.n}`,
    t: secondsAt(lab, p.at),
    label: `Practice ${p.n}, ${p.kind}`,
  }));
  const tip = (() => {
    if (!hover) return null;
    const j = jobs.find((x) => x.job_id === hover);
    if (j) {
      const a = secondsAt(lab, j.started_at);
      const b = j.ended_at ? secondsAt(lab, j.ended_at) : dur;
      const rows: TipRow[] = [
        { id: 'laps', value: int(j.laps_charged), label: j.refunded ? 'laps, refunded' : 'laps' },
        { id: 'state', value: JOB_STATE[j.state], label: '' },
        { id: 'time', value: `${clk(a)} to ${clk(b)}`, label: '' },
      ];
      return {
        x: sx((a + b) / 2),
        head: `Job ${j.n}${j.job_id === submitted ? ', submitted' : ''}`,
        rows,
      };
    }
    const p = practices.find((x) => x.id === hover);
    if (p) return { x: sx(p.t), head: p.label, rows: [{ id: 't', value: clk(p.t), label: '' }] };
    if (hover === 'submit' && subAt !== null)
      return { x: sx(subAt), head: 'Submitted', rows: [{ id: 't', value: clk(subAt), label: '' }] };
    if (hover === 'burn')
      return {
        x: sx(dur),
        head: 'Laps charged',
        rows: [{ id: 'v', value: int(steps.at(-1)![1]), label: `of ${int(lab.budget.laps)}` }],
      };
    return null;
  })();
  const on = (id: string) => ({
    tabIndex: 0,
    onPointerEnter: () => setHover(id),
    onPointerLeave: () => setHover(null),
    onFocus: () => setHover(id),
    onBlur: () => setHover(null),
  });
  return (
    <div className="lss" ref={ref} style={{ height }} data-testid={testid}>
      {width > 0 ? (
        <svg
          width={width}
          height={height}
          className="dc-svg"
          role="img"
          aria-label={`Session, ${clk(dur)}: ${jobs.length} jobs, ${int(steps.at(-1)![1])} laps charged${subAt !== null ? `, submitted at ${clk(subAt)}` : ', not submitted'}.`}
        >
          {ticks.map((v) => (
            <g key={v}>
              <line className="dc-grid" x1={sx(v)} x2={sx(v)} y1={top} y2={marksY + markH} />
              <text className="dc-tick" x={sx(v)} y={height - 6} textAnchor="middle">
                {clk(v)}
              </text>
            </g>
          ))}
          <text className="dc-tick" x={L - 8} y={top + 4} dy="0.32em" textAnchor="end">
            {int(peak)}
          </text>
          <text className="dc-tick" x={L - 8} y={top + burnH} dy="0.32em" textAnchor="end">
            0
          </text>
          <line className="dc-base" x1={L} x2={width - R} y1={top + burnH} y2={top + burnH} />
          <g className="lss-burn" data-testid="lab-session-burn" {...on('burn')}>
            <path className="lss-burn__line" d={burnPath} />
            <rect
              className="dc-hit"
              x={L}
              y={top}
              width={Math.max(1, width - L - R)}
              height={burnH}
            />
          </g>
          {jobs.map((j, i) => {
            const a = sx(Math.max(0, secondsAt(lab, j.started_at)));
            const b = sx(Math.min(dur, j.ended_at ? secondsAt(lab, j.ended_at) : dur));
            const y = laneTop + i * laneH;
            const lead = j.job_id === submitted;
            const live =
              t !== undefined &&
              t >= secondsAt(lab, j.started_at) &&
              (j.ended_at ? t <= secondsAt(lab, j.ended_at) : true);
            const thick = Math.max(6, laneH - 8);
            return (
              <g
                key={j.job_id}
                className={`lss-job${lead ? ' lss-job--lead' : ''}${j.state !== 'done' ? ' lss-job--ended' : ''}${live ? ' is-live' : ''}${hover === j.job_id ? ' is-hover' : ''}`}
                style={lead ? { ['--c' as string]: tone } : undefined}
                data-testid="lab-session-job"
                data-job={j.job_id}
                data-state={j.state}
                role="img"
                aria-label={`Job ${j.n}: ${JOB_STATE[j.state]}, ${int(j.laps_charged)} laps${j.refunded ? ' refunded' : ''}`}
                {...on(j.job_id)}
              >
                <text className="dc-cat" x={L - 8} y={y + laneH / 2} dy="0.32em" textAnchor="end">
                  Job {j.n}
                </text>
                <rect
                  className="dc-hit"
                  x={L}
                  y={y}
                  width={Math.max(1, width - L - R)}
                  height={laneH}
                />
                <rect
                  className="lss-job__bar"
                  x={a}
                  y={y + (laneH - thick) / 2}
                  width={Math.max(3, b - a)}
                  height={thick}
                  rx={2}
                />
                {j.state !== 'done' ? (
                  <path
                    className="lss-job__x"
                    d={`M${b - 3},${y + laneH / 2 - 3}l6,6M${b + 3},${y + laneH / 2 - 3}l-6,6`}
                  />
                ) : null}
              </g>
            );
          })}
          {practices.map((p) => (
            <g
              key={p.id}
              className={`lss-prac${hover === p.id ? ' is-hover' : ''}`}
              {...on(p.id)}
              data-testid="lab-session-practice"
            >
              <circle className="dc-hit" cx={sx(p.t)} cy={marksY + markH / 2} r={9} />
              <rect
                className="lss-prac__mark"
                x={sx(p.t) - 3}
                y={marksY + markH / 2 - 3}
                width={6}
                height={6}
                transform={`rotate(45 ${sx(p.t)} ${marksY + markH / 2})`}
              />
            </g>
          ))}
          {subAt !== null ? (
            <g
              className="lss-sub"
              style={{ ['--c' as string]: tone }}
              {...on('submit')}
              data-testid="lab-session-submit"
            >
              <line x1={sx(subAt)} x2={sx(subAt)} y1={top} y2={marksY + markH} />
              <circle className="dc-hit" cx={sx(subAt)} cy={marksY + markH / 2} r={10} />
              <path className="lss-sub__flag" d={`M${sx(subAt)} ${marksY}l9 4l-9 4z`} />
            </g>
          ) : null}
          {t !== undefined ? (
            <line
              className="lss-head"
              x1={sx(Math.min(dur, Math.max(0, t)))}
              x2={sx(Math.min(dur, Math.max(0, t)))}
              y1={top - 4}
              y2={marksY + markH}
              data-testid="lab-session-head"
            />
          ) : null}
        </svg>
      ) : null}
      {tip ? <ChartTip x={tip.x} y={0} width={width} head={tip.head} rows={tip.rows} /> : null}
    </div>
  );
}
