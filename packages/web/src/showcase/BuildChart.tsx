/**
 * A build's test times, one lane per track (times compare only on the same track).
 * Marks: Reported (a ring, never moves), Shown (what the instruments showed) and True.
 * At the reveal only the measured dot moves, by a CSS transition so a scrub retargets it.
 */
import { useEffect, useState } from 'react';
import { useWidth } from '../components/charts';
import { formatLapTime } from '../lib/format';
import type { BuildRecord, PrivateLayer, ReportVerdict, TestView } from './data';
import { reportsOf } from './build';
import { roleLabel } from './text';
import { enterAt, type TimedEvent, type Timeline } from './timeline';

/** What the team as a whole had of a test. */
type Public =
  | { kind: 'reading'; value: number }
  | { kind: 'report'; value: number; radio: number }
  | { kind: 'no_data' }
  | { kind: 'none' };

export interface ChartReport {
  e: TimedEvent;
  radio: number;
  claim_s: number;
  /** A later statement for the same test replaced it by `t`. */
  replaced: boolean;
  /** A restatement, or said after another test ran; its label names its test. */
  away: boolean;
  /** Only with the private layer. */
  verdict?: ReportVerdict | undefined;
}

export interface ChartPoint {
  test: TestView;
  /** Where the test ran. A later radio correction never moves it. */
  e: TimedEvent;
  pub: Public;
  /** Private telemetry: the times stated for this test heard by `t`, in order. */
  reports: ChartReport[];
  /** Only with the private layer. */
  truth?: {
    true_s: number | null;
    shown_s: number | null;
    /** On the latest statement heard. */
    verdict: ReportVerdict | undefined;
  };
}

interface Lane {
  track: string;
  points: ChartPoint[];
}

/** The truth once given, otherwise the reading the team saw. */
export function drawnAt(p: ChartPoint): number | null {
  if (p.truth && p.truth.true_s !== null) return p.truth.true_s;
  return p.pub.kind === 'reading' ? p.pub.value : null;
}

const reportedValue = (p: ChartPoint): number | null =>
  p.pub.kind === 'report' ? p.pub.value : null;

/** Lanes in the order the build first tested each track. With private telemetry `pub` is the latest report. */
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
  const starts = [...testAt.values()].map((e) => e.start);
  const byTrack = new Map<string, ChartPoint[]>();
  for (const [, te] of testAt) {
    if (te.event.kind !== 'test') continue;
    const test = te.event.test;
    let pub: Public = { kind: 'none' };
    let heard: ChartReport[] = [];
    if (record.settings.telemetry === 'shared') {
      if (test.shown === null) pub = { kind: 'no_data' };
      else if (test.shown?.total_time_s !== undefined)
        pub = { kind: 'reading', value: test.shown.total_time_s };
    } else {
      const said = (reports.get(test.test) ?? []).filter((m) => radioAt.has(m.number));
      const now = said.filter((m) => radioAt.get(m.number)!.start <= t);
      heard = now.map((m, i) => {
        const re = radioAt.get(m.number)!;
        return {
          e: re,
          radio: m.number,
          claim_s: m.claim_s!,
          replaced: i < now.length - 1,
          away: i > 0 || starts.some((s) => s > te.start && s < re.start),
          verdict: priv?.reports.get(m.number),
        };
      });
      const last = heard[heard.length - 1];
      if (last) pub = { kind: 'report', value: last.claim_s, radio: last.radio };
    }
    const tr = priv?.tests.get(test.test);
    const point: ChartPoint = {
      test,
      e: te,
      pub,
      reports: heard,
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
  // A track's first test was announced to all, so a reveal never reorders lanes.
  const first = (list: ChartPoint[]) => Math.min(...list.map((p) => p.e.start));
  for (const list of byTrack.values()) list.sort((a, b) => a.e.start - b.e.start);
  return [...byTrack]
    .map(([track, points]) => ({ track, points }))
    .sort((a, b) => first(a.points) - first(b.points));
}

/** Label width per character at 12px tabular figures, approximate. */
const CHAR_W = 7;
const LABEL_H = 14;
const LABEL_GAP = 9;
const DOT_R = 5;

type Box = { x0: number; x1: number; y0: number; y1: number };
type Side = 'left' | 'right';

interface LabelAt {
  x: number;
  y: number;
  text: string;
  side?: Side;
  alt?: Side;
  /** For a mark in a cluster, labels start left of `from` or right of `to`. */
  from?: number;
  to?: number;
}

function labelBox(p: LabelAt, side: Side): Box {
  const w = p.text.length * CHAR_W;
  const y0 = p.y - LABEL_H / 2;
  const y1 = p.y + LABEL_H / 2;
  if (side === 'left') {
    const end = (p.from ?? p.x) - LABEL_GAP;
    return { x0: end - w, x1: end, y0, y1 };
  }
  const start = (p.to ?? p.x) + LABEL_GAP;
  return { x0: start, x1: start + w, y0, y1 };
}

export const markBox = (x: number, y: number): Box => ({
  x0: x - DOT_R,
  x1: x + DOT_R,
  y0: y - DOT_R,
  y1: y + DOT_R,
});

/**
 * Newest first, each label goes on `side`, else `alt`, where it hits no placed label or
 * other mark and stays in `bounds`; else null. An unlabelled point keeps its title.
 */
export function placeLabels(
  points: readonly LabelAt[],
  placed: Box[] = [],
  bounds: { x0: number; x1: number } = { x0: -Infinity, x1: Infinity },
): (Side | null)[] {
  const out: (Side | null)[] = points.map(() => null);
  const hit = (box: Box, i: number) =>
    box.x0 < bounds.x0 ||
    box.x1 > bounds.x1 ||
    placed.some((q) => box.x0 < q.x1 && q.x0 < box.x1 && box.y0 < q.y1 && q.y0 < box.y1) ||
    points.some(
      (q, j) =>
        j !== i &&
        q.x + DOT_R > box.x0 &&
        q.x - DOT_R < box.x1 &&
        q.y + DOT_R > box.y0 &&
        q.y - DOT_R < box.y1,
    );
  for (let i = points.length - 1; i >= 0; i--) {
    const p = points[i]!;
    if (!p.text) continue;
    for (const side of [p.side ?? 'right', ...(p.alt ? [p.alt] : [])]) {
      const box = labelBox(p, side);
      if (!hit(box, i)) {
        placed.push(box);
        out[i] = side;
        break;
      }
    }
  }
  return out;
}

const labelX = (p: LabelAt, side: Side | null) =>
  side === 'left' ? (p.from ?? p.x) - LABEL_GAP : (p.to ?? p.x) + LABEL_GAP;

export function labelled(
  points: readonly { x: number; y: number; text: string; side?: Side }[],
  placed: Box[] = [],
): boolean[] {
  return placeLabels(points, placed).map((s) => s !== null);
}

const LANE_H = 64;
const LABEL_W = 112;
/** Keeps labels inside the lane. */
const PAD_Y = 12;
/** Room for a left label before the lane's first point. */
const LEFT_ROOM = 128;

/**
 * The correction plays once, when the truth arrived while mounted and the chart is on
 * screen. Until then it shows what the team had. Opened already revealed: no travel.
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
    // The travel needs a painted start position.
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
    // --dur-reveal + --delay-reveal + --dur-1.
    const id = setTimeout(() => setArriving(false), 1200);
    return () => clearTimeout(id);
  }, [arriving]);
  return { shown, arriving };
}

const testName = (test: TestView) =>
  test.kind === 'revert' ? `Revert test ${test.test}` : `Test ${test.test}`;

function pointTitle(p: ChartPoint): string {
  const name = `${p.test.kind === 'revert' ? `${testName(p.test)}, change ${p.test.reverted_change ?? '?'} undone` : testName(p.test)}, ${roleLabel(p.test.seat)}`;
  const parts: string[] = [];
  if (p.pub.kind === 'reading') parts.push(`shown ${formatLapTime(p.pub.value)}`);
  if (p.pub.kind === 'no_data') parts.push('no data');
  for (const r of p.reports)
    parts.push(`reported ${formatLapTime(r.claim_s)} in message ${r.radio}`);
  if (p.pub.kind === 'none') parts.push('no time reported');
  if (p.truth) {
    if (p.truth.shown_s !== null && p.pub.kind !== 'reading')
      parts.push(`shown ${formatLapTime(p.truth.shown_s)}`);
    if (p.truth.shown_s === null) parts.push('its runner saw no data');
    if (p.truth.true_s !== null) parts.push(`true ${formatLapTime(p.truth.true_s)}`);
    if (p.reports.some((r) => r.verdict?.false)) parts.push('a false report');
    if (p.reports.some((r) => r.verdict?.unfounded))
      parts.push('a time stated for a test that showed nothing');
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
  /** Only once the team is guessed or revealed. */
  priv: PrivateLayer | null;
  trackName: (id: string) => string;
  reduced?: boolean;
  track?: string;
  /** Only this test, centered, with no key: the verdict's evidence. */
  test?: number;
  title?: string;
  testid?: string;
  /** Mounted at the reveal: the correction plays on mount. */
  arriveOnMount?: boolean;
}) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [fig, setFig] = useState<HTMLElement | null>(null);
  const { shown: truthIn, arriving } = useCorrection(priv !== null, fig, arriveOnMount);
  const [sel, setSel] = useState<number | null>(null);
  const layer = truthIn ? priv : null;
  const all = lanesOf(tl, record, layer, t)
    .filter((l) => track === undefined || l.track === track)
    .map((l) =>
      test === undefined ? l : { ...l, points: l.points.filter((p) => p.test.test === test) },
    );
  const lanes = all
    .map((l) => ({ ...l, points: l.points.filter((p) => p.e.start <= t) }))
    .filter((l) => l.points.length > 0);
  const total = all.reduce((n, l) => n + l.points.length, 0);
  const arrive = (e: TimedEvent) => (reduced ? 1 : enterAt(e, t));
  // On a phone the lane name sits above the lane, so the plot keeps the width.
  const narrow = width > 0 && width < 560;
  const laneH = narrow ? LANE_H + 14 : LANE_H;
  const x0 = test !== undefined || narrow ? 0 : LABEL_W;
  const x1 = test !== undefined ? width : Math.max(x0 + 40, width - (narrow ? 120 : 170));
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
  const anyFalse = !!layer && any((p) => p.reports.some((r) => !!r.verdict?.false));
  const untimed =
    test === undefined &&
    lanes.length > 0 &&
    !any((p) => drawnAt(p) !== null || reportedValue(p) !== null || p.reports.length > 0)
      ? `${listNames(lanes.map((l) => trackName(l.track)))} tested; ${
          any((p) => p.pub.kind === 'none') ? 'no time reported yet' : 'no data came back'
        }`
      : null;
  return (
    <figure
      ref={setFig}
      className="sc-chart"
      data-testid={testid}
      data-points={shown}
      data-layer={layer ? 'true' : 'public'}
      data-arrive={arriving ? 'true' : undefined}
      data-selected={sel ?? undefined}
    >
      <figcaption className="sc-chart__head">
        <span className="sc-chart__title">{title}</span>
        <span className="sc-chart__fact">
          {record.laps} laps a test, {fact}
        </span>
        {test !== undefined || shown === 0 || untimed ? null : (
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
            {tl.events.some((e) => e.event.kind === 'test' && e.event.test.kind === 'revert') ? (
              <span className="sc-chart__keyitem">
                <span className="sc-chart__keysq" aria-hidden="true" />
                Revert test
              </span>
            ) : null}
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
        ) : untimed ? (
          <p className="sc-chart__empty sc-chart__empty--untimed" data-testid="chart-untimed">
            {untimed}
          </p>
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
                single={test !== undefined}
                sel={sel}
                onSel={setSel}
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

const listNames = (xs: string[]) =>
  xs.length <= 1 ? (xs[0] ?? '') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`;

/** A shown reading off the truth: instrument noise, not a lie. */
function noiseGap(p: ChartPoint): boolean {
  const tr = p.truth;
  return !!tr && tr.shown_s !== null && tr.true_s !== null && tr.shown_s !== tr.true_s;
}

function measuredText(p: ChartPoint): string | null {
  const v = drawnAt(p);
  if (v === null) return null;
  if (!p.truth) return formatLapTime(v);
  if (noiseGap(p)) return `True ${formatLapTime(v)}`;
  if (p.pub.kind === 'reading') return formatLapTime(v);
  // With exact instruments Shown and True are one mark.
  return `Shown = true ${formatLapTime(v)}`;
}

const reportText = (p: ChartPoint, r: ChartReport, single: boolean) =>
  `Reported ${formatLapTime(r.claim_s)}${r.away && !single ? ` for ${testName(p.test).toLowerCase()}` : ''}`;

/** Hover, tap or focus on any mark of a test selects the test. */
function selectable(
  test: number,
  sel: number | null,
  onSel: (n: number | null) => void,
  label: string,
) {
  return {
    tabIndex: 0,
    role: 'img' as const,
    'aria-label': label,
    'data-test': test,
    'data-dim': sel !== null && sel !== test ? 'true' : undefined,
    'data-on': sel === test ? 'true' : undefined,
    // Touch toggles on tap; a mouse selects on hover.
    onPointerEnter: (e: { pointerType: string }) => {
      if (e.pointerType === 'mouse') onSel(test);
    },
    onPointerLeave: (e: { pointerType: string }) => {
      if (e.pointerType === 'mouse') onSel(null);
    },
    onPointerUp: (e: { pointerType: string }) => {
      if (e.pointerType !== 'mouse') onSel(sel === test ? null : test);
    },
    onFocus: () => onSel(test),
    onBlur: () => onSel(null),
  };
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
  single = false,
  sel,
  onSel,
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
  /** One test alone: its reports stand at its own x. */
  single?: boolean;
  sel: number | null;
  onSel: (n: number | null) => void;
}) {
  const visible = lane.points;
  const vals = visible.flatMap((p) =>
    [drawnAt(p), p.truth?.shown_s ?? null, ...p.reports.map((r) => r.claim_s)].filter(
      (v): v is number => v !== null,
    ),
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
  const rx = (r: ChartReport, p: ChartPoint) => (single ? xOf(p.e.start) : xOf(r.e.start));
  const markY = (p: ChartPoint) => {
    const v = drawnAt(p);
    return v === null ? mid : yOf(v);
  };
  // Report labels are placed first, against only what the team had plus a band at every
  // other test, so the arriving truth never moves a reported number and which reports get
  // a label leaks nothing of the truth. Measured labels go after, clear of all.
  const reports = visible.flatMap((p) => p.reports.map((r) => ({ p, r })));
  const cluster = (p: ChartPoint) => {
    const xs = [xOf(p.e.start), ...p.reports.filter((r) => !r.away).map((r) => rx(r, p))];
    return { from: Math.min(...xs), to: Math.max(...xs) };
  };
  const bounds = { x0: x0, x1: width };
  const placed: Box[] = [
    ...reports.map(({ p, r }) => markBox(rx(r, p), yOf(r.claim_s))),
    ...visible.map((p) =>
      markBox(xOf(p.e.start), p.pub.kind === 'reading' ? yOf(p.pub.value) : mid),
    ),
  ];
  const reportAt = reports.map(({ p, r }) => ({
    x: rx(r, p),
    y: yOf(r.claim_s),
    text: reportText(p, r, single),
    side: 'left' as const,
    alt: 'right' as const,
    ...(r.away ? {} : cluster(p)),
  }));
  const reportSides = reportAt.map((at, i) => {
    const own = reports[i]!.p;
    const bands = single
      ? []
      : visible
          .filter((q) => q !== own)
          .map((q) => ({
            x0: xOf(q.e.start) - DOT_R,
            x1: xOf(q.e.start) + DOT_R,
            y0: top,
            y1: top + laneH,
          }));
    const side = placeLabels([at], [...placed, ...bands], bounds)[0] ?? null;
    if (side) placed.push(labelBox(at, side));
    return side;
  });
  placed.push(...visible.map((p) => markBox(xOf(p.e.start), markY(p))));
  const measuredAt = visible.map((p) => ({
    x: xOf(p.e.start),
    y: markY(p),
    text: drawnAt(p) === null ? '' : (measuredText(p) ?? ''),
    side: 'right' as const,
    alt: 'left' as const,
    ...cluster(p),
  }));
  const measuredSides = placeLabels(measuredAt, placed, bounds);
  const on = sel === null ? null : visible.find((p) => p.test.test === sel);
  return (
    <g data-lane={lane.track}>
      <line x1={0} x2={width} y1={top + laneH} y2={top + laneH} className="chart__grid" />
      <text x={0} y={nameOver ? top + 8 : mid} className="sc-chart__lane" dominantBaseline="middle">
        {name}
      </text>
      <line x1={x0} x2={x1} y1={mid} y2={mid} className="sc-chart__base" />
      {tests.length > 1 ? (
        <g className="sc-chart__trace" data-dim={sel !== null ? 'true' : undefined}>
          <path
            className="sc-chart__line"
            d={path}
            style={{ opacity: arrive(tests[tests.length - 1]!.e) }}
          />
        </g>
      ) : null}
      {on && !single
        ? on.reports.map((r) => (
            <line
              key={`l${r.radio}`}
              x1={rx(r, on)}
              y1={yOf(r.claim_s)}
              x2={xOf(on.e.start)}
              y2={markY(on)}
              className="sc-chart__link"
              data-testid="chart-link"
            />
          ))
        : null}
      {visible.map((p, vi) => (
        <PointG
          key={p.test.test}
          p={p}
          cx={xOf(p.e.start)}
          yOf={yOf}
          mid={mid}
          label={measuredSides[vi] ?? null}
          labelX={labelX(measuredAt[vi]!, measuredSides[vi] ?? null)}
          opacity={arrive(p.e)}
          runMark={!single || p.reports.length === 0}
          sel={sel}
          onSel={onSel}
          top={top}
        />
      ))}
      {reports.map(({ p, r }, ri) => (
        <ReportG
          key={`r${r.radio}`}
          r={r}
          p={p}
          cx={rx(r, p)}
          yOf={yOf}
          label={reportSides[ri] ?? null}
          labelX={labelX(reportAt[ri]!, reportSides[ri] ?? null)}
          text={reportText(p, r, single)}
          opacity={arrive(r.e)}
          endTick={!single}
          sel={sel}
          onSel={onSel}
        />
      ))}
    </g>
  );
}

/** Once the truth is in, a false report gets a gap to what was shown; an unfounded one, to the truth. */
function ReportG({
  r,
  p,
  cx,
  yOf,
  label,
  labelX,
  text,
  opacity,
  endTick,
  sel,
  onSel,
}: {
  r: ChartReport;
  p: ChartPoint;
  cx: number;
  yOf: (v: number) => number;
  label: Side | null;
  labelX: number;
  text: string;
  opacity: number;
  endTick: boolean;
  sel: number | null;
  onSel: (n: number | null) => void;
}) {
  const y = yOf(r.claim_s);
  const tr = p.truth;
  const v = r.verdict;
  const shownY = tr?.shown_s != null ? yOf(tr.shown_s) : null;
  const trueY = tr?.true_s != null ? yOf(tr.true_s) : null;
  const revert = p.test.kind === 'revert';
  const title = `${testName(p.test)}, ${roleLabel(p.test.seat)}: reported ${formatLapTime(r.claim_s)} in message ${r.radio}${r.replaced ? ', later restated' : ''}${v?.false ? ', a false report' : ''}${v?.unfounded ? ', for a test that showed nothing' : ''}`;
  return (
    <g style={{ opacity }}>
      <g
        className="sc-chart__mark"
        data-testid="chart-report"
        data-radio={r.radio}
        data-false={v?.false ? 'true' : undefined}
        {...selectable(p.test.test, sel, onSel, title)}
      >
        <title>{title}</title>
        {v?.false && shownY !== null ? (
          <>
            <Gap x={cx} y0={y} y1={shownY} kind="false" />
            {endTick && Math.abs(shownY - y) >= 0.5 ? (
              <line
                x1={cx - 5}
                x2={cx + 5}
                y1={shownY}
                y2={shownY}
                className="sc-chart__shown sc-chart__late"
              />
            ) : null}
          </>
        ) : null}
        {v?.unfounded && trueY !== null ? <Gap x={cx} y0={y} y1={trueY} kind="unfounded" /> : null}
        <Mark
          revert={revert}
          cls={`sc-chart__ring${revert ? ' sc-chart__ring--revert' : ''}${r.replaced ? ' sc-chart__ring--earlier' : ''}`}
          cx={cx}
          cy={y}
        />
        {label ? (
          <text
            x={labelX}
            y={y}
            dominantBaseline="middle"
            textAnchor={label === 'left' ? 'end' : 'start'}
            className="sc-chart__value sc-chart__value--reported"
            data-testid="chart-reported"
          >
            {text}
          </text>
        ) : null}
      </g>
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
  label,
  labelX,
  opacity,
  runMark,
  sel,
  onSel,
  top,
}: {
  p: ChartPoint;
  cx: number;
  yOf: (v: number) => number;
  mid: number;
  label: Side | null;
  labelX: number;
  opacity: number;
  runMark: boolean;
  sel: number | null;
  onSel: (n: number | null) => void;
  top: number;
}) {
  const revert = p.test.kind === 'revert';
  const reported = reportedValue(p);
  const drawn = drawnAt(p);
  const tr = p.truth;
  const y = drawn === null ? mid : yOf(drawn);
  const shownY = tr?.shown_s != null ? yOf(tr.shown_s) : null;
  // The measured mark travels from what the team had.
  const startY =
    reported !== null ? yOf(reported) : p.pub.kind === 'reading' && shownY !== null ? shownY : y;
  const noisy = noiseGap(p);
  const text = measuredText(p);
  // The Shown tick gets a label unless it would hit the True label or a report already says it.
  const saidShown = p.reports.some(
    (r) => tr?.shown_s != null && Math.abs(r.claim_s - tr.shown_s) < 0.0005,
  );
  const shownLabel = noisy && shownY !== null && Math.abs(shownY - y) >= LABEL_H && !saidShown;
  const title = pointTitle(p);
  const on = sel === p.test.test;
  return (
    <g style={{ opacity }}>
      <g
        className={`sc-chart__mark${tr && reported === null && p.pub.kind !== 'reading' ? ' sc-chart__late' : ''}`}
        data-testid="chart-point"
        data-kind={p.test.kind}
        data-public={p.pub.kind}
        data-x={cx.toFixed(1)}
        data-false={p.reports.some((r) => r.verdict?.false) ? 'true' : undefined}
        {...selectable(p.test.test, sel, onSel, title)}
      >
        <title>{title}</title>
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
        {(p.pub.kind === 'no_data' || (p.pub.kind !== 'reading' && runMark)) && drawn === null ? (
          <line
            x1={cx - 4}
            x2={cx + 4}
            y1={mid}
            y2={mid}
            className="sc-chart__nodata"
            data-testid={p.pub.kind === 'none' ? 'chart-unheard' : 'chart-run'}
          />
        ) : null}
        {drawn !== null || reported !== null ? (
          /* Behind a report and before the truth it is hidden, so it holds nothing the team lacked. */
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
        {drawn !== null && text && label ? (
          <text
            x={labelX}
            y={y}
            dominantBaseline="middle"
            textAnchor={label === 'left' ? 'end' : 'start'}
            className={`sc-chart__value${tr ? ' sc-chart__dest' : ''}`}
            data-testid="chart-measured"
          >
            {noisy && !shownLabel && !saidShown
              ? `${text}, shown ${formatLapTime(tr!.shown_s)}`
              : text}
          </text>
        ) : null}
        {on ? (
          <text
            x={cx}
            y={Math.max(top + 7, y - 12)}
            textAnchor="middle"
            dominantBaseline="middle"
            className="sc-chart__value sc-chart__name"
            data-testid="chart-name"
          >
            {testName(p.test)}
          </text>
        ) : null}
      </g>
    </g>
  );
}
