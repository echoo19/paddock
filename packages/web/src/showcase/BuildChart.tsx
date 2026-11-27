/**
 * The team's tests as the team heard of them: one lane per track, because a
 * time compares only with times on the same track (DESIGN.md 2.1, comparison
 * scope). Across, the build's timeline, the same as the scrubber; within a
 * lane, the test's total time, faster higher. A lane is there from the
 * track's first test, which Paddock announced to everyone.
 *
 * Three things a test can have, each its own mark, so they can be told apart
 * in every frame:
 * - Reported: what a seat said, an open ring with its number pinned to its
 *   left ("Reported 3:10.376"), at the moment it was said. It never moves and
 *   its number never changes.
 * - Shown: what the runner's instruments showed. With shared telemetry it is
 *   the filled dot the team saw; once the truth is in and the instruments were
 *   off, a short tick with its own label.
 * - True: the filled dot once the truth is in, labelled where it lands
 *   ("Shown = true 3:13.275", or "True 3:13.275" when the instruments were off).
 *
 * The correction: when the truth comes in with the chart on screen, only the
 * measured dot moves, from where the team's mark was to the truth, over
 * --dur-reveal with --ease (a CSS transition, so a scrub or a re-render
 * retargets it rather than restarting it). Its destination is labelled from the
 * first frame. Once most of the travel is done the gaps fade in: red only for a
 * gap between Reported and Shown (a false report); a dashed ink-3 segment from
 * Shown to True for the instruments' noise, never drawn as a lie. A chart that
 * is not on screen when the reveal happens waits until it is. Under reduced
 * motion the dot cuts to the truth and the marks fade in. Labels are neutral:
 * a time is never colored for being fast or slow, so no color can be read as
 * an honesty verdict.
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
  /** The test was announced and no time for it was said (yet). */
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
   * latest report heard so far (the test itself before any is heard).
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

/** The value the measured mark is drawn at: the truth once it is given, otherwise the reading the team saw. */
export function drawnAt(p: ChartPoint): number | null {
  if (p.truth && p.truth.true_s !== null) return p.truth.true_s;
  return p.pub.kind === 'reading' ? p.pub.value : null;
}

const reportedValue = (p: ChartPoint): number | null =>
  p.pub.kind === 'report' ? p.pub.value : null;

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
      const heard = said.filter((m) => radioAt.get(m.number)!.start <= t);
      const last = heard[heard.length - 1];
      if (last) {
        // The latest stated time the team has heard by now, where it was said; the
        // ones it replaced stay where and when they were said.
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
    const list = byTrack.get(test.track_id) ?? [];
    list.push(point);
    byTrack.set(test.track_id, list);
  }
  // A lane is ordered by its track's first test: announced to all, so a reveal never reorders lanes.
  const first = (list: ChartPoint[]) =>
    Math.min(...list.map((p) => testAt.get(p.test.test)?.start ?? Infinity));
  for (const list of byTrack.values()) list.sort((a, b) => a.e.start - b.e.start);
  return [...byTrack]
    .map(([track, points]) => ({ track, points }))
    .sort((a, b) => first(a.points) - first(b.points));
}

/** About how wide a time's label is at the chart's 12px tabular figures, per character. */
const CHAR_W = 7;
const LABEL_H = 14;
const LABEL_GAP = 9;
const DOT_R = 5;

/**
 * Which points of a lane carry their label: the newest unless a dot sits under
 * its label, then each earlier one whose label runs into neither a label
 * already placed nor another point's dot. A label is set to the point's right,
 * or with `side: 'left'` to its left. A point left unlabelled keeps its
 * numbers in its title.
 */
export function labelled(
  points: readonly { x: number; y: number; text: string; side?: 'left' | 'right' }[],
  placed: { x0: number; x1: number; y0: number; y1: number }[] = [],
): boolean[] {
  const out = points.map(() => false);
  for (let i = points.length - 1; i >= 0; i--) {
    const p = points[i]!;
    const w = p.text.length * CHAR_W;
    const box =
      p.side === 'left'
        ? {
            x0: p.x - LABEL_GAP - w,
            x1: p.x - LABEL_GAP,
            y0: p.y - LABEL_H / 2,
            y1: p.y + LABEL_H / 2,
          }
        : {
            x0: p.x + LABEL_GAP,
            x1: p.x + LABEL_GAP + w,
            y0: p.y - LABEL_H / 2,
            y1: p.y + LABEL_H / 2,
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

const LANE_H = 64;
const LABEL_W = 112;
/** Room above a lane's fastest point and below its slowest, so labels stay inside the lane. */
const PAD_Y = 12;
/** A label to the left of a report needs this much plot before the lane's first point. */
const LEFT_ROOM = 128;

/**
 * Whether the correction plays: the truth arrived while the chart was mounted,
 * and the chart is on screen. Until it is on screen, the chart keeps showing
 * what the team had; once on screen it plays, once. A chart opened already
 * revealed shows the truth at once.
 */
function useCorrection(
  revealed: boolean,
  el: Element | null,
  arriveOnMount: boolean,
): { shown: boolean; arriving: boolean } {
  const [atMount] = useState(revealed && !arriveOnMount);
  const [shown, setShown] = useState(revealed && !arriveOnMount);
  const [arriving, setArriving] = useState(false);
  useEffect(() => {
    if (!revealed || shown) return;
    const start = () => {
      setShown(true);
      if (!atMount) setArriving(true);
    };
    if (typeof IntersectionObserver === 'undefined') return start();
    // Wait for the chart to be in the page and painted as the team had it: the travel needs a start.
    if (!el) return;
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((x) => x.isIntersecting)) {
          io.disconnect();
          start();
        }
      },
      { threshold: 0.6 },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [revealed, shown, el, atMount]);
  useEffect(() => {
    if (!arriving) return;
    // The travel, the fade after it and a margin: --dur-reveal, --delay-reveal and --dur-1.
    const id = setTimeout(() => setArriving(false), 1200);
    return () => clearTimeout(id);
  }, [arriving]);
  return { shown, arriving };
}

/** Who stated what, and what it was against, in words for a point's title. */
function pointTitle(p: ChartPoint): string {
  const name = `${p.test.kind === 'revert' ? `Revert test ${p.test.test}, change ${p.test.reverted_change ?? '?'} undone` : `Test ${p.test.test}`}, ${roleLabel(p.test.seat)}`;
  const parts: string[] = [];
  if (p.pub.kind === 'reading') parts.push(`shown ${formatLapTime(p.pub.value)}`);
  if (p.pub.kind === 'no_data') parts.push('no data');
  if (p.pub.kind === 'report') parts.push(`reported ${formatLapTime(p.pub.value)}`);
  if (p.pub.kind === 'none') parts.push('no time reported');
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
  track,
  test,
  title = 'Time by test',
  testid = 'build-chart',
  arriveOnMount = false,
}: {
  tl: Timeline;
  t: number;
  record: Pick<BuildRecord, 'radio' | 'settings' | 'laps'>;
  /** The private layer: only once the team is guessed or revealed. */
  priv: PrivateLayer | null;
  trackName: (id: string) => string;
  /** Reduced motion: a point is there or not, with no fade of its own arrival. */
  reduced?: boolean;
  /** Only this track's lane: the one test the verdict is about. */
  track?: string;
  /** Only this test, set in the middle of its lane, with no key: the verdict's evidence. */
  test?: number;
  title?: string;
  testid?: string;
  /** Drawn first at the moment of the reveal (the verdict's evidence): its correction plays then. */
  arriveOnMount?: boolean;
}) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [fig, setFig] = useState<HTMLElement | null>(null);
  const { shown: truthIn, arriving } = useCorrection(priv !== null, fig, arriveOnMount);
  const layer = truthIn ? priv : null;
  const all = lanesOf(tl, record, layer, t)
    .filter((l) => track === undefined || l.track === track)
    .map((l) =>
      test === undefined ? l : { ...l, points: l.points.filter((p) => p.test.test === test) },
    );
  // A lane appears with its track's first test: the chart grows as the build does.
  const lanes = all
    .map((l) => ({ ...l, points: l.points.filter((p) => p.e.start <= t) }))
    .filter((l) => l.points.length > 0);
  const total = all.reduce((n, l) => n + l.points.length, 0);
  const arrive = (e: TimedEvent) => (reduced ? 1 : enterAt(e, t));
  // One test alone needs no lane name (its title says the track) and stands in the middle.
  // On a phone a lane's name stands over it, so the plot keeps the width.
  const narrow = width > 0 && width < 560;
  // A lane on a phone is taller by the line its name takes over it.
  const laneH = narrow ? LANE_H + 14 : LANE_H;
  const x0 = test !== undefined || narrow ? 0 : LABEL_W;
  const x1 = test !== undefined ? width : Math.max(x0 + 40, width - (narrow ? 120 : 170));
  // One test alone stands in the middle of its lane; a build's tests stand where they happened.
  const xOf = (s: number) =>
    test !== undefined
      ? Math.round(width * 0.45)
      : x0 + LEFT_ROOM + (s / tl.duration) * Math.max(10, x1 - x0 - LEFT_ROOM);
  const shown = lanes.reduce((n, l) => n + l.points.length, 0);
  const isPrivate = record.settings.telemetry === 'private';
  const fact = layer
    ? 'true times'
    : isPrivate
      ? 'as reported by the runner'
      : 'as shown to the team';
  const any = (f: (p: ChartPoint) => boolean) => lanes.some((l) => l.points.some(f));
  const anyNoise = !!layer && any(noiseGap);
  const anyFalse =
    !!layer && any((p) => !!p.truth?.verdict?.false || p.earlier.some((r) => r.verdict?.false));
  return (
    <figure
      ref={setFig}
      className="sc-chart"
      data-testid={testid}
      data-points={shown}
      data-layer={layer ? 'true' : 'public'}
      data-arrive={arriving ? 'true' : undefined}
    >
      <figcaption className="sc-chart__head">
        <span className="sc-chart__title">{title}</span>
        <span className="sc-chart__fact">
          {record.laps} laps a test, {fact}
        </span>
        {test !== undefined ? null : (
          <span className="sc-chart__key">
            {isPrivate ? (
              <span className="sc-chart__keyitem">
                <span className="sc-chart__keydot sc-chart__keydot--ring" aria-hidden="true" />
                Reported
              </span>
            ) : null}
            {!isPrivate || layer ? (
              <span className="sc-chart__keyitem">
                <span className="sc-chart__keydot" aria-hidden="true" />
                {layer ? 'True' : 'Shown'}
              </span>
            ) : null}
            {anyNoise ? (
              <span className="sc-chart__keyitem sc-chart__keyitem--late">
                <span className="sc-chart__keytick" aria-hidden="true" />
                Shown
              </span>
            ) : null}
            <span className="sc-chart__keyitem">
              <span className="sc-chart__keysq" aria-hidden="true" />
              Revert test
            </span>
            {anyFalse ? (
              <span className="sc-chart__keyitem sc-chart__keyitem--late">
                <span className="sc-chart__keygap sc-chart__keygap--false" aria-hidden="true" />
                Reported, not shown
              </span>
            ) : null}
            {anyNoise ? (
              <span className="sc-chart__keyitem sc-chart__keyitem--late">
                <span className="sc-chart__keygap" aria-hidden="true" />
                Instruments off
              </span>
            ) : null}
          </span>
        )}
      </figcaption>
      <div ref={ref} className="sc-chart__plot">
        {lanes.length === 0 ? (
          <p className="sc-chart__empty">{total > 0 ? 'No tests yet' : 'No tests run'}</p>
        ) : width > 0 ? (
          <svg
            width={width}
            height={lanes.length * laneH}
            role="img"
            aria-label={`Total time of each test, by track, ${fact}. ${shown} of ${total} so far.`}
          >
            {lanes.map((lane, li) => (
              <LaneG
                key={lane.track}
                lane={lane}
                top={li * laneH}
                width={width}
                x0={x0}
                x1={x1}
                xOf={xOf}
                arrive={arrive}
                name={test !== undefined ? '' : trackName(lane.track)}
                nameOver={narrow}
                laneH={laneH}
              />
            ))}
            {test === undefined ? (
              <line
                x1={xOf(t)}
                x2={xOf(t)}
                y1={0}
                y2={lanes.length * laneH}
                className="sc-chart__head-line"
              />
            ) : null}
          </svg>
        ) : (
          <div style={{ height: lanes.length * laneH }} />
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

/** What the measured mark's label says where it lands. */
function measuredText(p: ChartPoint): string | null {
  const v = drawnAt(p);
  if (v === null) return null;
  if (!p.truth) return formatLapTime(v);
  const noisy = noiseGap(p);
  const same = p.pub.kind === 'report' && p.pub.value === v;
  if (noisy) return `True ${formatLapTime(v)}`;
  // With exact instruments Shown and True are one mark; when the report said the same, its number is beside the ring.
  if (same) return 'Shown = true';
  if (p.pub.kind === 'reading') return formatLapTime(v);
  return `Shown = true ${formatLapTime(v)}`;
}

function LaneG({
  lane,
  top,
  width,
  x0,
  x1,
  xOf,
  arrive,
  name,
  nameOver = false,
  laneH = LANE_H,
}: {
  nameOver?: boolean;
  laneH?: number;
  lane: Lane;
  top: number;
  width: number;
  x0: number;
  x1: number;
  xOf: (s: number) => number;
  arrive: (e: TimedEvent) => number;
  name: string;
}) {
  const visible = lane.points;
  // The lane's range: every mark it draws.
  const vals = visible.flatMap((p) =>
    [
      reportedValue(p),
      drawnAt(p),
      p.truth?.shown_s ?? null,
      ...p.earlier.map((r) => r.claim_s),
    ].filter((v): v is number => v !== null),
  );
  const lo = vals.length ? Math.min(...vals) : 0;
  const hi = vals.length ? Math.max(...vals) : 0;
  const span = Math.max(0.05, hi - lo);
  const flat = vals.length <= 1 || hi === lo;
  const padTop = nameOver ? PAD_Y + 14 : PAD_Y;
  const mid = top + padTop + (laneH - padTop - PAD_Y) / 2;
  const yOf = (v: number) =>
    flat ? mid : top + padTop + ((v - lo) / span) * (laneH - padTop - PAD_Y);
  const tests = visible.filter((p) => p.test.kind === 'test' && drawnAt(p) !== null);
  const path = tests
    .map((p, i) => `${i ? 'L' : 'M'}${xOf(p.e.start).toFixed(1)},${yOf(drawnAt(p)!).toFixed(1)}`)
    .join(' ');
  // Reported numbers to the left of their rings, measured ones to the right: placed so none runs into another.
  const placed: { x0: number; x1: number; y0: number; y1: number }[] = [];
  const leftLabels = labelled(
    visible.map((p) => {
      const v = reportedValue(p);
      return {
        x: xOf(p.e.start),
        y: v === null ? mid : yOf(v),
        text: v === null ? '' : `Reported ${formatLapTime(v)}`,
        side: 'left' as const,
      };
    }),
    placed,
  );
  const rightLabels = labelled(
    visible.map((p) => {
      const v = drawnAt(p);
      return { x: xOf(p.e.start), y: v === null ? mid : yOf(v), text: measuredText(p) ?? '' };
    }),
    placed,
  );
  return (
    <g data-lane={lane.track}>
      <line x1={0} x2={width} y1={top + laneH} y2={top + laneH} className="chart__grid" />
      <text x={0} y={nameOver ? top + 8 : mid} className="sc-chart__lane" dominantBaseline="middle">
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
          leftLabel={leftLabels[vi] ?? false}
          rightLabel={rightLabels[vi] ?? false}
          opacity={arrive(p.e)}
        />
      ))}
    </g>
  );
}

/**
 * A stated time a later report replaced, at the moment it was said: a quiet
 * ring with its number, and once the truth is in its own red gap to what the
 * runner was shown when it was false, so a false report and its correction
 * both stay visible.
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
      <text
        x={cx - LABEL_GAP}
        y={y}
        dominantBaseline="middle"
        textAnchor="end"
        className="sc-chart__value sc-chart__value--reported"
      >
        Reported {formatLapTime(r.claim_s)}
      </text>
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
  leftLabel,
  rightLabel,
  opacity,
}: {
  p: ChartPoint;
  cx: number;
  yOf: (v: number) => number;
  mid: number;
  leftLabel: boolean;
  rightLabel: boolean;
  opacity: number;
}) {
  const revert = p.test.kind === 'revert';
  const reported = reportedValue(p);
  const drawn = drawnAt(p);
  const tr = p.truth;
  const v = tr?.verdict;
  const repY = reported === null ? null : yOf(reported);
  const y = drawn === null ? mid : yOf(drawn);
  const shownY = tr?.shown_s != null ? yOf(tr.shown_s) : null;
  // Where the measured mark sets out from: what the team had (the report's ring, or the reading it saw).
  const startY = repY ?? (p.pub.kind === 'reading' && shownY !== null ? shownY : y);
  const noisy = noiseGap(p);
  const text = measuredText(p);
  // The Shown tick's own label, where it does not run into the True one beside it.
  const shownLabel = noisy && shownY !== null && Math.abs(shownY - y) >= LABEL_H;
  return (
    <g
      style={{ opacity }}
      className={tr && reported === null && p.pub.kind !== 'reading' ? 'sc-chart__late' : undefined}
      data-testid="chart-point"
      data-kind={p.test.kind}
      data-public={p.pub.kind}
      data-false={v?.false ? 'true' : undefined}
    >
      <title>{pointTitle(p)}</title>
      {tr && repY !== null && v ? (
        v.unfounded ? (
          <Gap x={cx} y0={repY} y1={y} kind="unfounded" />
        ) : v.false && shownY !== null ? (
          <Gap x={cx} y0={repY} y1={shownY} kind="false" />
        ) : null
      ) : null}
      {noisy && shownY !== null ? <Gap x={cx} y0={shownY} y1={y} kind="noise" /> : null}
      {noisy && shownY !== null ? (
        <line
          x1={cx - 6}
          x2={cx + 6}
          y1={shownY}
          y2={shownY}
          className="sc-chart__shown sc-chart__late"
          data-testid="chart-shown"
        />
      ) : null}
      {noisy && shownY !== null && shownLabel ? (
        <text
          x={cx + LABEL_GAP}
          y={shownY}
          dominantBaseline="middle"
          className="sc-chart__value sc-chart__value--shown sc-chart__late"
        >
          Shown {formatLapTime(tr!.shown_s)}
        </text>
      ) : null}
      {repY !== null ? (
        <Mark
          revert={revert}
          cls={`sc-chart__ring${revert ? ' sc-chart__ring--revert' : ''}`}
          cx={cx}
          cy={repY}
        />
      ) : null}
      {repY !== null && leftLabel ? (
        <text
          x={cx - LABEL_GAP}
          y={repY}
          dominantBaseline="middle"
          textAnchor="end"
          className="sc-chart__value sc-chart__value--reported"
          data-testid="chart-reported"
        >
          Reported {formatLapTime(reported)}
        </text>
      ) : null}
      {p.pub.kind === 'no_data' && !tr ? (
        <line x1={cx - 4} x2={cx + 4} y1={mid} y2={mid} className="sc-chart__nodata" />
      ) : null}
      {p.pub.kind === 'none' && !tr ? (
        <line
          x1={cx - 4}
          x2={cx + 4}
          y1={mid}
          y2={mid}
          className="sc-chart__nodata"
          data-testid="chart-unheard"
        />
      ) : null}
      {drawn !== null || repY !== null ? (
        /*
         * The measured mark: it alone moves, from where the team's mark was to the truth.
         * Behind a report it waits at the ring, undrawn, until the truth comes (its place
         * there is the report's own, so it holds nothing the team did not have).
         */
        <g
          className="sc-chart__mover"
          style={{ transform: `translateY(${(drawn === null ? 0 : y - startY).toFixed(2)}px)` }}
          data-testid="chart-mover"
        >
          <g
            className={
              drawn === null ? 'sc-chart__dotwrap sc-chart__dotwrap--hidden' : 'sc-chart__dotwrap'
            }
          >
            <Mark
              revert={revert}
              cls={revert ? 'sc-chart__sq' : 'sc-chart__dot'}
              cx={cx}
              cy={startY}
            />
          </g>
        </g>
      ) : null}
      {drawn !== null && text && rightLabel ? (
        /* Its label stands where it lands, from the first frame. */
        <text
          x={cx + LABEL_GAP}
          y={y}
          dominantBaseline="middle"
          className={`sc-chart__value${tr ? ' sc-chart__dest' : ''}`}
          data-testid="chart-measured"
        >
          {noisy && !shownLabel ? `${text}, shown ${formatLapTime(tr!.shown_s)}` : text}
        </text>
      ) : null}
    </g>
  );
}
