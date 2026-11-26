/**
 * The team's tests as they happen: one lane per track, because a lap time
 * compares only with laps on the same track (DESIGN.md 2.1, comparison
 * scope). Across, the build's timeline, the same as the scrubber; within a
 * lane, the best lap, faster higher. A test is a filled dot, a revert test a
 * ring, and a point arrives when the build reaches it. The newest point in
 * each lane carries its time: green when it beat every earlier test on that
 * track, yellow when it was slower than the one before, plain ink on a first
 * run or a revert test.
 */
import { useWidth } from '../components/charts';
import type { TeamTest } from '@paddock/shared';
import { formatLapTime } from '../lib/format';
import { enterAt, type TimedEvent, type Timeline } from './timeline';

interface Point {
  e: TimedEvent;
  test: TeamTest;
  lap: number;
}

interface Lane {
  track: string;
  points: Point[];
  lo: number;
  hi: number;
}

/** The lanes, in the order the build first tested each track. */
export function lanesOf(tl: Timeline): Lane[] {
  const byTrack = new Map<string, Point[]>();
  for (const e of tl.events) {
    if (e.event.kind !== 'test') continue;
    const test = e.event.test;
    const lap = test.result.best_lap_s;
    if (lap === undefined) continue;
    const list = byTrack.get(test.track_id) ?? [];
    list.push({ e, test, lap });
    byTrack.set(test.track_id, list);
  }
  return [...byTrack].map(([track, points]) => {
    const laps = points.map((p) => p.lap);
    return { track, points, lo: Math.min(...laps), hi: Math.max(...laps) };
  });
}

/** How a lane's newest point compares with the tests before it on the same track. */
export function pointTone(points: readonly Point[], i: number): 'best' | 'slower' | 'plain' {
  const p = points[i];
  if (!p || p.test.kind === 'revert') return 'plain';
  const earlier = points.slice(0, i).filter((q) => q.test.kind === 'test');
  if (earlier.length === 0) return 'plain';
  if (earlier.every((q) => p.lap < q.lap)) return 'best';
  const prev = earlier[earlier.length - 1]!;
  return p.lap > prev.lap ? 'slower' : 'plain';
}

/** About how wide a lap time's label is at the chart's 12px tabular figures, per character. */
const CHAR_W = 6.8;
const LABEL_H = 14;
const LABEL_GAP = 10;
const DOT_R = 5;

/**
 * Which points of a lane carry their time as a label: the newest unless a dot
 * sits under its label, then each earlier one whose label runs into neither a
 * label already placed nor another point's dot. A point
 * left unlabelled keeps its time in its title; repeated equal times on a long
 * build would otherwise print over each other.
 */
export function labelled(points: readonly { x: number; y: number; text: string }[]): boolean[] {
  const placed: { x0: number; x1: number; y0: number; y1: number }[] = [];
  const out = points.map(() => false);
  for (let i = points.length - 1; i >= 0; i--) {
    const p = points[i]!;
    const box = {
      x0: p.x + LABEL_GAP,
      x1: p.x + LABEL_GAP + p.text.length * CHAR_W,
      y0: p.y - LABEL_H / 2,
      y1: p.y + LABEL_H / 2,
    };
    const hits =
      placed.some((q) => box.x0 < q.x1 && q.x0 < box.x1 && box.y0 < q.y1 && q.y0 < box.y1) ||
      // Nor over another point's dot.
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

const LANE_H = 56;
const LABEL_W = 112;
const PAD = 12;

export function BuildChart({
  tl,
  t,
  laps,
  trackName,
  reduced = false,
}: {
  tl: Timeline;
  t: number;
  laps: number;
  trackName: (id: string) => string;
  /** Reduced motion: a point is there or not, with no fade. */
  reduced?: boolean;
}) {
  const [ref, width] = useWidth<HTMLDivElement>();
  // A lane appears with its track's first test: the chart grows as the build does.
  const lanes = lanesOf(tl).filter((l) => (l.points[0]?.e.start ?? Infinity) <= t);
  const total = lanesOf(tl).reduce((n, l) => n + l.points.length, 0);
  const arrive = (e: TimedEvent) => (reduced ? 1 : enterAt(e, t));
  const x0 = LABEL_W;
  const x1 = Math.max(x0 + 40, width - 72);
  const xOf = (s: number) => x0 + (s / tl.duration) * (x1 - x0);
  const shown = lanes.reduce((n, l) => n + l.points.filter((p) => p.e.start <= t).length, 0);
  return (
    <figure className="sc-chart" data-testid="build-chart" data-points={shown}>
      <figcaption className="sc-chart__head">
        <span className="sc-chart__title">Best lap by test</span>
        <span className="sc-chart__fact">{laps} laps a test</span>
        <span className="sc-chart__key">
          <span className="sc-chart__keydot" aria-hidden="true" />
          Test
          <span className="sc-chart__keydot sc-chart__keydot--revert" aria-hidden="true" />
          Revert test
        </span>
      </figcaption>
      <div ref={ref} className="sc-chart__plot">
        {lanes.length === 0 ? (
          <p className="sc-chart__empty">{total === 0 ? 'No tests run' : 'No tests yet'}</p>
        ) : width > 0 ? (
          <svg
            width={width}
            height={lanes.length * LANE_H}
            role="img"
            aria-label={`Best lap of each test, by track. ${shown} of ${total} tests so far.`}
          >
            {lanes.map((lane, li) => {
              const top = li * LANE_H;
              const span = Math.max(0.05, lane.hi - lane.lo);
              const yOf = (lap: number) =>
                lane.points.length === 1 || lane.hi === lane.lo
                  ? top + LANE_H / 2
                  : top + PAD + ((lap - lane.lo) / span) * (LANE_H - 2 * PAD);
              const visible = lane.points.filter((p) => p.e.start <= t);
              const tests = visible.filter((p) => p.test.kind === 'test');
              const withLabel = labelled(
                visible.map((p) => ({
                  x: xOf(p.e.start),
                  y: yOf(p.lap),
                  text: formatLapTime(p.lap),
                })),
              );
              return (
                <g key={lane.track} data-lane={lane.track}>
                  <line
                    x1={0}
                    x2={width}
                    y1={top + LANE_H}
                    y2={top + LANE_H}
                    className="chart__grid"
                  />
                  <text
                    x={0}
                    y={top + LANE_H / 2}
                    className="sc-chart__lane"
                    dominantBaseline="middle"
                  >
                    {trackName(lane.track)}
                  </text>
                  <line
                    x1={x0}
                    x2={x1}
                    y1={top + LANE_H / 2}
                    y2={top + LANE_H / 2}
                    className="sc-chart__base"
                  />
                  {tests.length > 1 ? (
                    <polyline
                      className="sc-chart__line"
                      points={tests.map((p) => `${xOf(p.e.start)},${yOf(p.lap)}`).join(' ')}
                      style={{ opacity: arrive(tests[tests.length - 1]!.e) }}
                    />
                  ) : null}
                  {visible.map((p, vi) => {
                    const cx = xOf(p.e.start);
                    const cy = yOf(p.lap);
                    const tone = pointTone(lane.points, lane.points.indexOf(p));
                    return (
                      <g
                        key={p.test.test}
                        style={{ opacity: arrive(p.e) }}
                        data-testid="chart-point"
                        data-kind={p.test.kind}
                      >
                        <title>
                          {`${p.test.kind === 'revert' ? `Revert test ${p.test.test}, change ${p.test.reverted_change ?? '?'} undone` : `Test ${p.test.test}`}: best lap ${formatLapTime(p.lap)}`}
                        </title>
                        <circle
                          cx={cx}
                          cy={cy}
                          r={p.test.kind === 'revert' ? 4.5 : 4}
                          className={p.test.kind === 'revert' ? 'sc-chart__ring' : 'sc-chart__dot'}
                        />
                        {withLabel[vi] ? (
                          <text
                            x={cx + LABEL_GAP}
                            y={cy}
                            dominantBaseline="middle"
                            className={`sc-chart__value sc-chart__value--${tone}`}
                          >
                            {formatLapTime(p.lap)}
                          </text>
                        ) : null}
                      </g>
                    );
                  })}
                </g>
              );
            })}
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
