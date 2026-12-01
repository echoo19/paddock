/**
 * The lab dashboard's charts, on the dashboard primitives (src/dash/, DESIGN.md section 19):
 *
 * - The gap by track: per track, the network's median gap to the standard driver (a dot in the
 *   entry's tone) and the committed instinct's (a grey ring), on one signed percent axis with zero,
 *   the standard driver, as its baseline. No line joins them: each median is over its own finishes,
 *   so their difference is a difference of medians, and the tooltip says so with both counts.
 * - The training record: the fit loss after each DAgger iteration, a line per job, the submitted job
 *   in the entry's tone. A record of the training, never a score.
 * - The budget: the laps charged by job, as parts of what was used.
 * - The network: its layers as bars from zero, and the input groups it reads.
 */
import { useState } from 'react';
import { BarsPlot } from '../dash/Bars';
import { DonutPlot, type Slice } from '../dash/Donut';
import { ChartFrame, ChartTip, type TipRow } from '../dash/frame';
import { LineChart, type LineSeries } from '../dash/LineChart';
import { extent, linear, niceDomain, niceTicks } from '../dash/scale';
import type {
  LabJob,
  LabNetwork,
  LabSummary,
  ShowcaseLabJob,
  ShowcaseLabLayer,
  ShowcaseLabTrackRow,
} from './data';
import { endedEarly, GROUP_LABEL, int, signedPct, signedPts, type InputGroup } from './text';

/** One dot of the per-track chart: a median gap to the standard driver, with its own count. */
export interface GapDot {
  who: 'own' | 'ref';
  v: number | null;
  n: number;
  /** Races left out of the median: both finished, over different numbers of laps. */
  lapped: number;
  /** "+2.39% n 3", or "No comparable finish" when there is no median. */
  label: string;
}

export interface GapRow {
  track_id: string;
  name: string;
  set: ShowcaseLabTrackRow['set'];
  dots: GapDot[];
  /** This network's median less the committed instinct's, in points; null without both. */
  diff: number | null;
}

export const NO_FINISH = 'No comparable finish';

/**
 * Each track's dots for one kind of run: this network's median gap to the standard driver and the
 * committed instinct's, each over the pairs it finished (its own count); the reference row's own
 * chart has its one dot. A missing median says why it is missing, not a zero.
 */
export function gapChartRows(
  tracks: readonly ShowcaseLabTrackRow[],
  kind: 'race' | 'solo',
  self: boolean,
): GapRow[] {
  const dot = (who: GapDot['who'], s: LabSummary): GapDot => {
    const v = kind === 'race' ? s.median_race_gap_pct : s.median_solo_gap_pct;
    const n = kind === 'race' ? s.race_gap_count : s.solo_gap_count;
    const lapped = kind === 'race' ? s.races_unequal_distance : 0;
    return { who, v, n, lapped, label: v === null ? NO_FINISH : `${signedPct(v)} n ${n}` };
  };
  return tracks.map((t) => ({
    track_id: t.track_id,
    name: t.name,
    set: t.set,
    dots: [dot('own', t.network), ...(self || !t.reference ? [] : [dot('ref', t.reference)])],
    diff: self
      ? null
      : ((kind === 'race' ? t.vs_reference?.race_gap_pts : t.vs_reference?.solo_gap_pts) ?? null),
  }));
}

const BAND = 30;
const pctTick = (v: number) => (v === 0 ? '0' : `${v > 0 ? '+' : '−'}${Math.abs(v)}%`);

export function GapChart({
  tracks,
  kind,
  self = false,
  tone,
  raceHref,
}: {
  tracks: readonly ShowcaseLabTrackRow[];
  kind: 'race' | 'solo';
  /** The reference row's own chart: its medians only, with no reference beside them. */
  self?: boolean;
  /** The network's colour: the entry's tone. */
  tone: string;
  /** A track with a kept race opens it. */
  raceHref?: (trackId: string) => string | undefined;
}) {
  const rows = gapChartRows(tracks, kind, self);
  const title = kind === 'race' ? 'Race gap by track' : 'Solo gap by track';
  const own = self ? 'Committed instinct' : 'Network';
  const def =
    (kind === 'race'
      ? 'Median gap to the standard driver in the same car, over the races both finished the same laps of; a lapped race is counted apart.'
      : 'Median lap gap to the standard driver in the same car, over the solo runs both finished.') +
    (self
      ? ' Zero is the standard driver.'
      : ' Each median is over its own finishes, so the difference between the two is a difference of medians. Zero is the standard driver.');
  const fmt = (d: GapDot) => (d.v === null ? 'None' : signedPct(d.v));
  return (
    <ChartFrame
      title={title}
      def={def}
      unit="%"
      testid="lab-gap-chart"
      className="lc-gap"
      height={rows.length * BAND + 24}
      {...(self
        ? {}
        : {
            legend: [
              { id: 'own', label: own, color: tone, kind: 'dot' as const },
              {
                id: 'ref',
                label: 'Committed instinct',
                color: 'var(--series-1)',
                kind: 'dot' as const,
              },
            ],
          })}
      table={{
        columns: self
          ? ['Track', own, 'n']
          : ['Track', own, 'n', 'Committed instinct', 'n', 'Difference of medians'],
        rows: rows.map((r) => [
          `${r.name}${r.set === 'public' ? ' (public)' : ''}`,
          ...r.dots.flatMap((d) => [fmt(d), d.n]),
          ...(self ? [] : [signedPts(r.diff)]),
        ]),
      }}
    >
      {({ width }) => (
        <GapPlot rows={rows} width={width} kind={kind} own={own} tone={tone} raceHref={raceHref} />
      )}
    </ChartFrame>
  );
}

function GapPlot({
  rows,
  width,
  kind,
  own,
  tone,
  raceHref,
}: {
  rows: readonly GapRow[];
  width: number;
  kind: 'race' | 'solo';
  own: string;
  tone: string;
  raceHref: ((trackId: string) => string | undefined) | undefined;
}) {
  const [hover, setHover] = useState<string | null>(null);
  const vals = rows.flatMap((r) => r.dots.map((d) => d.v));
  const e = extent([...vals, 0]) ?? [0, 1];
  const d = niceDomain(Math.min(0, e[0]), Math.max(e[1], e[0] === e[1] ? 1 : e[1]), 4);
  const longest = rows.reduce(
    (m, r) => Math.max(m, r.name.length + (r.set === 'public' ? 7 : 0)),
    1,
  );
  const labelW = Math.min(Math.round(width * 0.42), longest * 6.6 + 12);
  const sx = linear(d, [labelW + 10, width - 12]);
  const h = rows.length * BAND + 24;
  const ticks = niceTicks(d[0], d[1], Math.max(2, Math.floor((width - labelW) / 80)));
  const shown = hover ? rows.findIndex((r) => r.track_id === hover) : -1;
  const sr = shown >= 0 ? rows[shown]! : null;
  const tipRows: TipRow[] = sr
    ? sr.dots.map((dt) => ({
        id: dt.who,
        value: dt.v === null ? 'None' : signedPct(dt.v),
        label: `${dt.who === 'own' ? own : 'Committed instinct'}, ${dt.v === null ? 'no comparable finish' : `n ${dt.n}`}${dt.lapped ? `, ${dt.lapped} lapped` : ''}`,
        color: dt.who === 'own' ? tone : 'var(--series-1)',
        kind: 'dot' as const,
      }))
    : [];
  return (
    <div className="dc-strip lc-gap__plot">
      <svg
        width={width}
        height={h}
        className="dc-svg"
        role="img"
        aria-label={`${kind === 'race' ? 'Race' : 'Solo'} gap by track: ${rows
          .map(
            (r) =>
              `${r.name}: ${r.dots.map((x) => `${x.who === 'own' ? own : 'committed instinct'} ${x.label}`).join(', ')}`,
          )
          .join('; ')}.`}
      >
        {ticks.map((t) => (
          <g key={t}>
            <line className="dc-grid" x1={sx(t)} x2={sx(t)} y1={0} y2={h - 20} />
            <text className="dc-tick" x={sx(t)} y={h - 5} textAnchor="middle">
              {pctTick(t)}
            </text>
          </g>
        ))}
        <line
          className="dc-base"
          x1={sx(0)}
          x2={sx(0)}
          y1={0}
          y2={h - 20}
          data-testid="chart-reference"
        />
        {rows.map((r, i) => {
          const y = i * BAND + BAND / 2;
          const href = raceHref?.(r.track_id);
          const ownDot = r.dots.find((x) => x.who === 'own')!;
          const ref = r.dots.find((x) => x.who === 'ref');
          const refX = ref?.v != null ? sx(ref.v) : null;
          // "No finish" sits at the plot's end, or just short of the ring where the ring is there.
          const noneX = refX !== null && refX > width - 76 ? refX - 10 : width - 12;
          return (
            <g
              key={r.track_id}
              className={`lc-gap__row${hover === r.track_id ? ' is-hover' : ''}${href ? ' is-link' : ''}`}
              data-testid="lab-gap-row"
              data-track={r.track_id}
              tabIndex={0}
              role={href ? 'link' : 'img'}
              aria-label={`${r.name}: ${r.dots.map((x) => `${x.who === 'own' ? own : 'committed instinct'} ${x.label}`).join(', ')}${r.diff !== null ? `, difference of medians ${signedPts(r.diff)}` : ''}`}
              onPointerEnter={() => setHover(r.track_id)}
              onPointerLeave={() => setHover(null)}
              onFocus={() => setHover(r.track_id)}
              onBlur={() => setHover(null)}
              onClick={() => href && (window.location.hash = href.slice(1))}
              onKeyDown={(ev) => {
                if (href && ev.key === 'Enter') window.location.hash = href.slice(1);
              }}
            >
              <rect className="dc-hit" x={0} y={i * BAND} width={width} height={BAND} />
              <text className="dc-cat" x={labelW} y={y} dy="0.32em" textAnchor="end">
                {r.name}
                {r.set === 'public' ? <tspan className="lc-gap__set"> public</tspan> : null}
              </text>
              {ref && refX !== null ? (
                <circle
                  className="lc-gap__ref"
                  cx={refX}
                  cy={y}
                  r={4}
                  data-testid="lab-gap-dot"
                  data-who="ref"
                />
              ) : null}
              {ownDot.v !== null ? (
                <circle
                  className="lc-gap__own"
                  style={{ ['--c' as string]: tone }}
                  cx={sx(ownDot.v)}
                  cy={y}
                  r={4.5}
                  data-testid="lab-gap-dot"
                  data-who="own"
                />
              ) : (
                <text
                  className="lc-gap__none"
                  x={noneX}
                  y={y}
                  dy="0.32em"
                  textAnchor="end"
                  data-testid="lab-gap-none"
                >
                  No finish
                </text>
              )}
            </g>
          );
        })}
      </svg>
      {sr ? (
        <ChartTip
          x={Math.min(width - 12, Math.max(labelW, sx(sr.dots[0]?.v ?? 0)))}
          y={shown * BAND + BAND}
          width={width}
          head={`${sr.name}${sr.set === 'public' ? ', public' : ''}`}
          rows={tipRows}
          note={
            sr.diff !== null ? { text: `Difference of medians ${signedPts(sr.diff)}` } : undefined
          }
        />
      ) : null}
    </div>
  );
}

/** The submitted job's tone; every other job in the greys, a job that ended early dashed. */
export function TrainingRecord({
  jobs,
  submitted,
  tone,
}: {
  jobs: readonly LabJob[];
  submitted: string | null;
  tone: string;
}) {
  const withLines = jobs.filter((j) => j.progress.length > 0);
  const maxIt = Math.max(2, ...jobs.map((j) => j.config.iterations));
  const series: LineSeries[] = withLines.map((j) => ({
    id: j.job_id,
    label: `Job ${j.n}${j.job_id === submitted ? ', submitted' : ''}`,
    color: j.job_id === submitted ? tone : 'var(--series-1)',
    points: j.progress.map((p) => [p.iteration, p.loss] as const),
    ...(endedEarly(j) ? { dashed: true } : {}),
  }));
  if (series.length === 0)
    return (
      <ChartFrame
        title="Training record"
        def="Fit loss after each DAgger iteration, per job: the record of the training, not a score."
        testid="lab-loss-chart"
        height={120}
      >
        {() => <p className="da-empty">No iteration reported</p>}
      </ChartFrame>
    );
  return (
    <LineChart
      title="Training record"
      def="Fit loss after each DAgger iteration, per job: the record of the training, not a score. The submitted job is in the entry’s colour; a job that ended early is dashed."
      unit="loss by iteration"
      testid="lab-loss-chart"
      series={series}
      xDomain={[1, maxIt]}
      yFormat={(y) => y.toFixed(3)}
      height={200}
    />
  );
}

/** The laps charged, job by job, as parts of all that was used; the hole holds the used and the budget. */
export function BudgetDonut({
  jobs,
  used,
  laps,
  submitted,
  tone,
}: {
  jobs: readonly ShowcaseLabJob[];
  used: number;
  laps: number;
  submitted: string | null;
  tone: string;
}) {
  const greys = ['var(--series-1)', 'var(--control)'];
  const parts = jobs.map(({ job: j }) => j);
  const kept = parts.length > 6 ? parts.slice(0, 5) : parts;
  let g = 0;
  const slices: Slice[] = kept.map((j) => ({
    id: j.job_id,
    label: `Job ${j.n}${j.refunded ? ', refunded' : ''}`,
    value: j.refunded ? 0 : j.laps_charged,
    color: j.job_id === submitted ? tone : greys[g++ % 2]!,
  }));
  if (parts.length > 6)
    slices.push({
      id: 'other',
      label: `${parts.length - 5} more jobs`,
      value: parts.slice(5).reduce((s, j) => s + (j.refunded ? 0 : j.laps_charged), 0),
      color: 'var(--edge)',
    });
  return (
    <ChartFrame
      title="Budget"
      def="Training laps charged by job: iterations times runs times laps, charged when the job starts; a job that ended early is refunded."
      unit="laps"
      testid="lab-budget"
      className="lc-budget"
      table={{
        columns: ['Job', 'Laps'],
        rows: [
          ...slices.map((s) => [s.label, int(s.value)]),
          ['Used', `${int(used)} of ${int(laps)}`],
        ],
      }}
    >
      {() => (
        <DonutPlot
          slices={slices}
          ariaLabel={`Budget: ${int(used)} of ${int(laps)} laps used`}
          size={132}
          format={int}
          center={{ value: int(used), label: `of ${int(laps)}` }}
        />
      )}
    </ChartFrame>
  );
}

const isGroup = (g: string): g is InputGroup => g in GROUP_LABEL;

/** The network as its layers, bars from zero, and the input groups it reads. */
export function NetworkChart({
  net,
  layers,
  tone,
}: {
  net: LabNetwork;
  layers: readonly ShowcaseLabLayer[];
  tone: string;
}) {
  const input = layers.find((l) => l.kind === 'input');
  const read = new Map((input?.groups ?? []).map((gr) => [gr.group, gr.units] as const));
  const always = (input?.groups ?? []).filter((gr) => !isGroup(gr.group));
  let hidden = 0;
  const items = layers.map((l, i) => ({
    id: `l${i}`,
    label:
      l.kind === 'input'
        ? 'Inputs'
        : l.kind === 'output'
          ? 'Outputs'
          : `Hidden ${layers.filter((x) => x.kind === 'hidden').length > 1 ? ++hidden : ''}`.trim(),
    value: l.units,
    color: l.kind === 'hidden' ? tone : 'var(--series-1)',
    note:
      l.kind === 'output' ? 'steer, throttle, brake' : l.kind === 'input' ? 'units read' : 'units',
  }));
  return (
    <ChartFrame
      title="Network"
      def={`Its layers in units, ${int(net.parameters)} parameters of the 10,000 allowed. Speed and the command in force are always read; the agent chose the other input groups.`}
      unit="units"
      testid="lab-network"
      className="lc-net"
      table={{ columns: ['Layer', 'Units'], rows: items.map((it) => [it.label, it.value]) }}
    >
      {({ width }) => (
        <div className="lc-net__body" data-testid="lab-network-shape">
          <BarsPlot items={items} width={width} ariaLabel="Network layers" format={String} />
          <ul className="lc-net__groups" aria-label="Input groups">
            {(Object.keys(GROUP_LABEL) as InputGroup[]).map((gr) => (
              <li key={gr} data-on={read.has(gr) ? 'true' : 'false'} data-group={gr}>
                {GROUP_LABEL[gr]}
                {read.has(gr) ? null : <span className="visually-hidden"> (not read)</span>}
              </li>
            ))}
            {always.length ? (
              <li data-on="true" className="lc-net__always">
                {always.map((x) => x.group).join(', ')}
              </li>
            ) : null}
          </ul>
        </div>
      )}
    </ChartFrame>
  );
}
