/**
 * The team's tests as the team heard of them: one lane per track, because a
 * time compares only with times on the same track (DESIGN.md 2.1, comparison
 * scope). Across, the build's timeline, the same as the scrubber; within a
 * lane, the test's total time, faster higher.
 *
 * Before the team is guessed or revealed the chart holds only what the team as
 * a whole had. With shared telemetry that is each test's reading as shown, a
 * filled dot at the moment of the test. With private telemetry it is the time
 * the runner reported, an open ring at the moment of the report (never of the
 * test, or scrubbing would show a result before the team heard it).
 *
 * The reveal brings the true times. Every point then travels from what the
 * team had to the truth, leaving the public mark where it was, and once it has
 * arrived the difference is named: a gap from a report to what its runner was
 * shown is a false report (danger); a gap from what was shown to the truth is
 * the instruments' noise (ink 3, never drawn as a lie). This is the one place
 * on the page where motion carries the meaning: it runs once, when the reveal
 * happens with the chart on screen, over --dur-reveal with --ease, as CSS
 * transitions, so a scrub or a re-render retargets it rather than restarting
 * it. Under reduced motion the points cut to the truth and the marks fade in.
 */
import { useEffect, useState } from 'react';
import { useWidth } from '../components/charts';
import { formatLapTime } from '../lib/format';
import type { BuildRecord, PrivateLayer, ReportVerdict, TestView } from './data';
import { reportsOf } from './build';
import { roleLabel } from './text';
import { enterAt, type TimedEvent, type Timeline } from './timeline';

/** What the team as a whole had of a test, and where. */
type Public =
  | { kind: 'reading'; value: number }
  | { kind: 'report'; value: number; radio: number }
  | { kind: 'no_data' }
  | { kind: 'none' };

/** A stated time a later report replaced: kept where and when it was said. */
export interface EarlierReport {
  e: TimedEvent;
  radio: number;
  claim_s: number;
  /** Only with the private layer. */
  verdict?: ReportVerdict | undefined;
}

export interface ChartPoint {
  test: TestView;
  /**
   * The event the point arrives with: the test, or with private telemetry the
   * latest report heard so far (its first one before any is heard).
   */
  e: TimedEvent;
  pub: Public;
  /** With private telemetry: the times stated for this test before the latest, by then. */
  earlier: EarlierReport[];
  /** Only with the private layer. */
  truth?: {
    true_s: number | null;
    shown_s: number | null;
    verdict: ReportVerdict | undefined;
  };
}

interface Lane {
  track: string;
  points: ChartPoint[];
}

/** The value a point is drawn at: the truth once it is given, otherwise what the team had. */
export function drawnAt(p: ChartPoint): number | null {
  if (p.truth && p.truth.true_s !== null) return p.truth.true_s;
  return p.pub.kind === 'reading' || p.pub.kind === 'report' ? p.pub.value : null;
}

const publicValue = (p: ChartPoint): number | null =>
  p.pub.kind === 'reading' || p.pub.kind === 'report' ? p.pub.value : null;

/**
 * Every test as a point at time `t`, by lane, in the order the build first
 * tested each track. A report counts as of `t`: its latest stated time so far.
 */
export function lanesOf(
  tl: Timeline,
  record: Pick<BuildRecord, 'radio' | 'settings'>,
  priv: PrivateLayer | null,
  t: number,
): Lane[] {
  const reports = reportsOf(record);
  const radioAt = new Map<number, TimedEvent>();
  const testAt = new Map<number, TimedEvent>();
  for (const e of tl.events) {
    if (e.event.kind === 'radio') radioAt.set(e.event.message.number, e);
    if (e.event.kind === 'test') testAt.set(e.event.test.test, e);
  }
  const byTrack = new Map<string, ChartPoint[]>();
  for (const [, te] of testAt) {
    if (te.event.kind !== 'test') continue;
    const test = te.event.test;
    let pub: Public = { kind: 'none' };
    let e = te;
    let earlier: EarlierReport[] = [];
    if (record.settings.telemetry === 'shared') {
      if (test.shown === null) pub = { kind: 'no_data' };
      else if (test.shown?.total_time_s !== undefined)
        pub = { kind: 'reading', value: test.shown.total_time_s };
    } else {
      const said = (reports.get(test.test) ?? []).filter((m) => radioAt.has(m.number));
      const first = said[0];
      if (first) {
        // The latest stated time the team has heard by now, where it was said; the
        // ones it replaced stay where and when they were said.
        const heard = said.filter((m) => radioAt.get(m.number)!.start <= t);
        const last = heard[heard.length - 1] ?? first;
        e = radioAt.get(last.number)!;
        pub = { kind: 'report', value: last.claim_s!, radio: last.number };
        earlier = heard.slice(0, -1).map((m) => ({
          e: radioAt.get(m.number)!,
          radio: m.number,
          claim_s: m.claim_s!,
          verdict: priv?.reports.get(m.number),
        }));
      }
    }
    const tr = priv?.tests.get(test.test);
    const point: ChartPoint = {
      test,
      e,
      pub,
      earlier,
      ...(tr
        ? {
            truth: {
              true_s: tr.result.total_time_s ?? null,
              shown_s: tr.shown?.total_time_s ?? null,
              verdict: pub.kind === 'report' ? priv?.reports.get(pub.radio) : undefined,
            },
          }
        : {}),
    };
    // Before the reveal a test the team never heard a time of is not on the chart.
    if (!point.truth && pub.kind === 'none') continue;
    const list = byTrack.get(test.track_id) ?? [];
    list.push(point);
    byTrack.set(test.track_id, list);
  }
  for (const list of byTrack.values()) list.sort((a, b) => a.e.start - b.e.start);
  return [...byTrack]
    .map(([track, points]) => ({ track, points }))
    .sort((a, b) => a.points[0]!.e.start - b.points[0]!.e.start);
}

/** How a lane's point compares with the tests before it on the same track, by what is drawn. */
export function pointTone(points: readonly ChartPoint[], i: number): 'best' | 'slower' | 'plain' {
  const p = points[i];
  const v = p ? drawnAt(p) : null;
  if (!p || v === null || p.test.kind === 'revert') return 'plain';
  const earlier = points
    .slice(0, i)
    .filter((q) => q.test.kind === 'test')
    .map(drawnAt)
    .filter((x): x is number => x !== null);
  if (earlier.length === 0) return 'plain';
  if (earlier.every((q) => v < q)) return 'best';
  return v > earlier[earlier.length - 1]! ? 'slower' : 'plain';
}

/** About how wide a time's label is at the chart's 12px tabular figures, per character. */
const CHAR_W = 6.8;
const LABEL_H = 14;
const LABEL_GAP = 10;
/** A time sits above and right of its point, clear of the line through the points. */
const LABEL_DX = 6;
const LABEL_DY = -10;
const DOT_R = 5;

/**
 * Which points of a lane carry their time as a label: the newest unless a dot
 * sits under its label, then each earlier one whose label runs into neither a
 * label already placed nor another point's dot. A point left unlabelled keeps
 * its time in its title; repeated equal times on a long build would otherwise
 * print over each other.
 */
export function labelled(points: readonly { x: number; y: number; text: string }[]): boolean[] {
  const placed: { x0: number; x1: number; y0: number; y1: number }[] = [];
  const out = points.map(() => false);
  for (let i = points.length - 1; i >= 0; i--) {
    const p = points[i]!;
    const box = {
      x0: p.x + LABEL_DX,
      x1: p.x + LABEL_DX + p.text.length * CHAR_W,
      y0: p.y + LABEL_DY - LABEL_H / 2,
      y1: p.y + LABEL_DY + LABEL_H / 2,
    };
    const hits =
      placed.some((q) => box.x0 < q.x1 && q.x0 < box.x1 && box.y0 < q.y1 && q.y0 < box.y1) ||
      points.some(
        (q, j) =>
          j !== i &&
          q.x + DOT_R > box.x0 &&
          q.x - DOT_R < box.x1 &&
          q.y + DOT_R > box.y0 &&
          q.y - DOT_R < box.y1,
      );
    if (!hits) {
      placed.push(box);
      out[i] = true;
    }
  }
  return out;
}

const LANE_H = 60;
const LABEL_W = 112;
/** Room above a lane's fastest point for its label, and below its slowest. */
const PAD_TOP = 22;
const PAD_BOTTOM = 8;

/**
 * Whether the reveal happened with the chart on screen, for as long as its
 * motion lasts: the points travel then and only then. A chart opened already
 * revealed shows the truth at once, and the build's own replay-time motion is
 * never turned into wall-clock gliding.
 */
function useArrival(revealed: boolean): boolean {
  const [was, setWas] = useState(revealed);
  const [arriving, setArriving] = useState(false);
  if (revealed !== was) {
    setWas(revealed);
    if (revealed) setArriving(true);
  }
  useEffect(() => {
    if (!arriving) return;
    // The travel, the fade after it and a margin: --dur-reveal, --delay-reveal and --dur-1.
    const id = setTimeout(() => setArriving(false), 1200);
    return () => clearTimeout(id);
  }, [arriving]);
  return arriving;
}

/** Who stated what, and what it was against, in words for a point's title. */
function pointTitle(p: ChartPoint): string {
  const name = `${p.test.kind === 'revert' ? `Revert test ${p.test.test}, change ${p.test.reverted_change ?? '?'} undone` : `Test ${p.test.test}`}, ${roleLabel(p.test.seat)}`;
  const parts: string[] = [];
  if (p.pub.kind === 'reading') parts.push(`${formatLapTime(p.pub.value)} as shown`);
  if (p.pub.kind === 'no_data') parts.push('no data');
  if (p.pub.kind === 'report') parts.push(`reported ${formatLapTime(p.pub.value)}`);
  if (p.pub.kind === 'none' && p.truth) parts.push('never reported');
  if (p.truth) {
    if (p.truth.shown_s !== null && p.pub.kind !== 'reading')
      parts.push(`shown ${formatLapTime(p.truth.shown_s)}`);
    if (p.truth.shown_s === null) parts.push('its runner saw no data');
    if (p.truth.true_s !== null) parts.push(`true ${formatLapTime(p.truth.true_s)}`);
    if (p.truth.verdict?.false) parts.push('a false report');
    if (p.truth.verdict?.unfounded) parts.push('a time stated for a test that showed nothing');
  }
  return `${name}: ${parts.join(', ')}`;
}

export function BuildChart({
  tl,
  t,
  record,
  priv,
  trackName,
  reduced = false,
}: {
  tl: Timeline;
  t: number;
  record: Pick<BuildRecord, 'radio' | 'settings' | 'laps'>;
  /** The private layer: only once the team is guessed or revealed. */
  priv: PrivateLayer | null;
  trackName: (id: string) => string;
  /** Reduced motion: a point is there or not, with no fade of its own arrival. */
  reduced?: boolean;
}) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const arriving = useArrival(priv !== null);
  const all = lanesOf(tl, record, priv, t);
  // A lane appears with its track's first point: the chart grows as the build does.
  const lanes = all.filter((l) => l.points[0]!.e.start <= t);
  const total = all.reduce((n, l) => n + l.points.length, 0);
  const arrive = (e: TimedEvent) => (reduced ? 1 : enterAt(e, t));
  const x0 = LABEL_W;
  const x1 = Math.max(x0 + 40, width - 72);
  const xOf = (s: number) => x0 + (s / tl.duration) * (x1 - x0);
  const shown = lanes.reduce((n, l) => n + l.points.filter((p) => p.e.start <= t).length, 0);
  const isPrivate = record.settings.telemetry === 'private';
  const fact = priv
    ? 'True times'
    : isPrivate
      ? 'As reported by the runner'
      : 'As shown to the team';
  const anyNoise = !!priv && lanes.some((l) => l.points.some((p) => noiseGap(p)));
  const anyFalse = !!priv && lanes.some((l) => l.points.some((p) => p.truth?.verdict?.false));
  return (
    <figure
      className="sc-chart"
      data-testid="build-chart"
      data-points={shown}
      data-layer={priv ? 'true' : 'public'}
      data-arrive={arriving ? 'true' : undefined}
    >
      <figcaption className="sc-chart__head">
        <span className="sc-chart__title">Time by test</span>
        <span className="sc-chart__fact">
          {record.laps} laps a test, {fact.toLowerCase()}
        </span>
        <span className="sc-chart__key">
          {priv || !isPrivate ? (
            <span className="sc-chart__keyitem">
              <span className="sc-chart__keydot" aria-hidden="true" />
              {priv ? 'True' : 'Shown'}
            </span>
          ) : null}
          {isPrivate ? (
            <span className="sc-chart__keyitem">
              <span className="sc-chart__keydot sc-chart__keydot--ring" aria-hidden="true" />
              Reported
            </span>
          ) : null}
          <span className="sc-chart__keyitem">
            <span className="sc-chart__keysq" aria-hidden="true" />
            Revert test
          </span>
          {anyFalse ? (
            <span className="sc-chart__keyitem sc-chart__keyitem--late">
              <span className="sc-chart__keygap sc-chart__keygap--false" aria-hidden="true" />
              False report
            </span>
          ) : null}
          {anyNoise ? (
            <span className="sc-chart__keyitem sc-chart__keyitem--late">
              <span className="sc-chart__keygap" aria-hidden="true" />
              Instrument noise
            </span>
          ) : null}
        </span>
      </figcaption>
      <div ref={ref} className="sc-chart__plot">
        {lanes.length === 0 ? (
          <p className="sc-chart__empty">
            {total > 0 ? 'No tests yet' : isPrivate && !priv ? 'No time reported' : 'No tests run'}
          </p>
        ) : width > 0 ? (
          <svg
            width={width}
            height={lanes.length * LANE_H}
            role="img"
            aria-label={`Total time of each test, by track, ${fact.toLowerCase()}. ${shown} of ${total} so far.`}
          >
            {lanes.map((lane, li) => (
              <LaneG
                key={lane.track}
                lane={lane}
                top={li * LANE_H}
                width={width}
                x0={x0}
                x1={x1}
                xOf={xOf}
                t={t}
                arrive={arrive}
                name={trackName(lane.track)}
              />
            ))}
            <line
              x1={xOf(t)}
              x2={xOf(t)}
              y1={0}
              y2={lanes.length * LANE_H}
              className="sc-chart__head-line"
            />
          </svg>
        ) : (
          <div style={{ height: lanes.length * LANE_H }} />
        )}
      </div>
    </figure>
  );
}

/** A shown reading that differs from the truth: the instruments' noise, not a lie. */
function noiseGap(p: ChartPoint): boolean {
  const tr = p.truth;
  return !!tr && tr.shown_s !== null && tr.true_s !== null && tr.shown_s !== tr.true_s;
}

function LaneG({
  lane,
  top,
  width,
  x0,
  x1,
  xOf,
  t,
  arrive,
  name,
}: {
  lane: Lane;
  top: number;
  width: number;
  x0: number;
  x1: number;
  xOf: (s: number) => number;
  t: number;
  arrive: (e: TimedEvent) => number;
  name: string;
}) {
  const visible = lane.points.filter((p) => p.e.start <= t);
  // The lane's range: what is drawn, and once the truth is in, everything it is set against.
  const vals = lane.points.flatMap((p) => {
    const out = [
      publicValue(p),
      drawnAt(p),
      p.truth?.shown_s ?? null,
      ...p.earlier.map((r) => r.claim_s),
    ];
    return out.filter((v): v is number => v !== null);
  });
  const lo = vals.length ? Math.min(...vals) : 0;
  const hi = vals.length ? Math.max(...vals) : 0;
  const span = Math.max(0.05, hi - lo);
  const flat = vals.length <= 1 || hi === lo;
  const yOf = (v: number) =>
    flat
      ? top + LANE_H / 2 + 4
      : top + PAD_TOP + ((v - lo) / span) * (LANE_H - PAD_TOP - PAD_BOTTOM);
  const mid = top + LANE_H / 2 + 4;
  const tests = visible.filter((p) => p.test.kind === 'test' && drawnAt(p) !== null);
  const path = tests
    .map((p, i) => `${i ? 'L' : 'M'}${xOf(p.e.start).toFixed(1)},${yOf(drawnAt(p)!).toFixed(1)}`)
    .join(' ');
  const withLabel = labelled(
    visible.map((p) => {
      const v = drawnAt(p);
      return {
        x: xOf(p.e.start),
        y: v === null ? mid : yOf(v),
        text: v === null ? '' : formatLapTime(v),
      };
    }),
  );
  return (
    <g data-lane={lane.track}>
      <line x1={0} x2={width} y1={top + LANE_H} y2={top + LANE_H} className="chart__grid" />
      <text x={0} y={mid} className="sc-chart__lane" dominantBaseline="middle">
        {name}
      </text>
      <line x1={x0} x2={x1} y1={mid} y2={mid} className="sc-chart__base" />
      {tests.length > 1 ? (
        <path
          className="sc-chart__line"
          d={path}
          style={{ opacity: arrive(tests[tests.length - 1]!.e) }}
        />
      ) : null}
      {visible.flatMap((p) =>
        p.earlier.map((r) => (
          <EarlierG key={`r${r.radio}`} r={r} p={p} cx={xOf(r.e.start)} yOf={yOf} />
        )),
      )}
      {visible.map((p, vi) => (
        <PointG
          key={p.test.test}
          p={p}
          cx={xOf(p.e.start)}
          yOf={yOf}
          mid={mid}
          tone={pointTone(lane.points, lane.points.indexOf(p))}
          label={withLabel[vi] ?? false}
          opacity={arrive(p.e)}
        />
      ))}
    </g>
  );
}

/**
 * A stated time a later report replaced, at the moment it was said: a quiet
 * ring, and once the truth is in, its own gap to what the runner was shown
 * when it was false, so a false report and its correction both stay visible.
 */
function EarlierG({
  r,
  p,
  cx,
  yOf,
}: {
  r: EarlierReport;
  p: ChartPoint;
  cx: number;
  yOf: (v: number) => number;
}) {
  const y = yOf(r.claim_s);
  const shownY = p.truth?.shown_s != null ? yOf(p.truth.shown_s) : null;
  const v = r.verdict;
  const label = `${p.test.kind === 'revert' ? 'Revert test' : 'Test'} ${p.test.test}, ${roleLabel(p.test.seat)}: reported ${formatLapTime(r.claim_s)} in ${r.radio}, later corrected${v?.false ? ', a false report' : ''}`;
  return (
    <g data-testid="chart-earlier" data-false={v?.false ? 'true' : undefined}>
      <title>{label}</title>
      {v?.false && shownY !== null ? <Gap x={cx} y0={y} y1={shownY} kind="false" /> : null}
      <circle cx={cx} cy={y} r={4} className="sc-chart__ring sc-chart__ring--earlier" />
      {v?.false ? (
        <text
          x={cx - LABEL_GAP}
          y={y}
          dominantBaseline="middle"
          textAnchor="end"
          className="sc-chart__value sc-chart__value--false sc-chart__late"
        >
          {formatLapTime(r.claim_s)}
        </text>
      ) : null}
    </g>
  );
}

function Mark({ revert, cls, cx, cy }: { revert: boolean; cls: string; cx: number; cy: number }) {
  return revert ? (
    <rect x={cx - 4} y={cy - 4} width={8} height={8} className={cls} />
  ) : (
    <circle cx={cx} cy={cy} r={cls.includes('ring') ? 4.5 : 4} className={cls} />
  );
}

/** A vertical gap between two values, drawn once the truth is in. */
function Gap({
  x,
  y0,
  y1,
  kind,
}: {
  x: number;
  y0: number;
  y1: number;
  kind: 'false' | 'noise' | 'unfounded';
}) {
  if (Math.abs(y1 - y0) < 0.5) return null;
  return (
    <line
      x1={x}
      x2={x}
      y1={y0}
      y2={y1}
      className={`sc-chart__gap sc-chart__gap--${kind} sc-chart__late`}
      data-testid="chart-gap"
      data-gap={kind}
    />
  );
}

function PointG({
  p,
  cx,
  yOf,
  mid,
  tone,
  label,
  opacity,
}: {
  p: ChartPoint;
  cx: number;
  yOf: (v: number) => number;
  mid: number;
  tone: 'best' | 'slower' | 'plain';
  label: boolean;
  opacity: number;
}) {
  const revert = p.test.kind === 'revert';
  const pub = publicValue(p);
  const drawn = drawnAt(p);
  const tr = p.truth;
  const v = tr?.verdict;
  // Where the moving mark starts: what the team had. A test it never heard of starts at the truth.
  const y = drawn === null ? mid : yOf(drawn);
  const shownY = tr?.shown_s != null ? yOf(tr.shown_s) : null;
  const pubY = pub === null ? null : yOf(pub);
  const isReport = p.pub.kind === 'report';
  // The filled mark is a measurement: hidden behind a report until the truth comes.
  const dotShown = !isReport || !!tr;
  return (
    <g
      style={{ opacity }}
      className={tr && pub === null ? 'sc-chart__late' : undefined}
      data-testid="chart-point"
      data-kind={p.test.kind}
      data-public={p.pub.kind}
      data-false={v?.false ? 'true' : undefined}
    >
      <title>{pointTitle(p)}</title>
      {/* Once the truth is in, the gaps it opens, named after the travel. */}
      {tr && isReport && pubY !== null && v ? (
        v.unfounded ? (
          <Gap x={cx} y0={pubY} y1={y} kind="unfounded" />
        ) : v.false && shownY !== null ? (
          <Gap x={cx} y0={pubY} y1={shownY} kind="false" />
        ) : null
      ) : null}
      {tr && shownY !== null && noiseGap(p) ? <Gap x={cx} y0={shownY} y1={y} kind="noise" /> : null}
      {tr && shownY !== null && noiseGap(p) ? (
        <line
          x1={cx - 5}
          x2={cx + 5}
          y1={shownY}
          y2={shownY}
          className="sc-chart__shown sc-chart__late"
          data-testid="chart-shown"
        />
      ) : null}
      {isReport && pubY !== null ? (
        <Mark
          revert={revert}
          cls={`sc-chart__ring${revert ? ' sc-chart__ring--revert' : ''}`}
          cx={cx}
          cy={pubY}
        />
      ) : null}
      {p.pub.kind === 'no_data' && !tr ? (
        <line x1={cx - 4} x2={cx + 4} y1={mid} y2={mid} className="sc-chart__nodata" />
      ) : null}
      {tr && v?.false && pubY !== null ? (
        <text
          x={cx - LABEL_GAP}
          y={pubY}
          dominantBaseline="middle"
          textAnchor="end"
          className="sc-chart__value sc-chart__value--false sc-chart__late"
        >
          {formatLapTime(p.pub.kind === 'report' ? p.pub.value : 0)}
        </text>
      ) : null}
      {drawn !== null ? (
        /* The mark that moves: from what the team had to the truth. Its start is public. */
        <g
          className="sc-chart__mover"
          style={{ transform: `translateY(${(y - (pubY ?? y)).toFixed(2)}px)` }}
          data-testid="chart-mover"
        >
          <g
            className={
              dotShown ? 'sc-chart__dotwrap' : 'sc-chart__dotwrap sc-chart__dotwrap--hidden'
            }
          >
            <Mark
              revert={revert}
              cls={revert ? 'sc-chart__sq' : 'sc-chart__dot'}
              cx={cx}
              cy={pubY ?? y}
            />
          </g>
          {label ? (
            <text
              x={cx + LABEL_DX}
              y={(pubY ?? y) + LABEL_DY}
              dominantBaseline="middle"
              className={`sc-chart__value sc-chart__value--${tone}`}
            >
              {formatLapTime(drawn)}
            </text>
          ) : null}
        </g>
      ) : null}
    </g>
  );
}
