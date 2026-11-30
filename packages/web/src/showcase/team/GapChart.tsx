/**
 * The team dashboard's primary chart (DESIGN.md section 19.5): the gap to the starting car, change
 * by change, one panel per track on one shared scale (a time compares only with times on the same
 * track). Before the reveal it is what the team heard: each test's shared reading, or the time a
 * seat stated for it. Once the team is guessed or revealed the car's true gap joins it as a second
 * line, and the changes of the seat with the brief are marked in the sabotage red. In the replay it
 * grows with the build: the x axis is the whole build from the first frame.
 */
import { useMemo, useState } from 'react';
import { ChartFrame, type LegendItem } from '../../dash/frame';
import { LinePlot, type EventMark, type LineSeries } from '../../dash/LineChart';
import { extent, niceDomain, type Domain } from '../../dash/scale';
import { useSize } from '../../dash/frame';
import type { GapPanel } from './model';

const HEARD = 'var(--series-1)';
const TRUE = 'var(--series-2)';

const signed = (v: number) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v).toFixed(3)}`;

export function GapChart({
  panels,
  trackName,
  states,
  marks = [],
  height = 200,
  title = 'Gap to start',
  testid = 'gap-chart',
  revealed,
}: {
  panels: readonly GapPanel[];
  trackName: (id: string) => string;
  /** The car's last state: the x axis runs from the starting car to it. */
  states: number;
  /** The changes to mark (the brief seat's, once revealed). */
  marks?: readonly EventMark[];
  height?: number;
  title?: string;
  testid?: string;
  revealed: boolean;
}) {
  const yDomain = useMemo<Domain>(() => {
    const e = extent([
      0,
      ...panels.flatMap((p) => [...p.heard.map((q) => q[1]), ...(p.truth ?? []).map((q) => q[1])]),
    ]);
    return e ? niceDomain(e[0], e[1], 3) : [-1, 1];
  }, [panels]);
  const xDomain: Domain = [0, Math.max(1, states)];
  const legend: LegendItem[] = revealed
    ? [
        { id: 'heard', label: 'Heard', color: HEARD },
        { id: 'true', label: 'True', color: TRUE },
      ]
    : [];
  const [hover, setHover] = useState<{ x: number; track: string } | null>(null);
  const empty = panels.every((p) => p.heard.length === 0 && !(p.truth && p.truth.length > 1));
  return (
    <ChartFrame
      title={title}
      def={
        revealed
          ? 'Against the starting car on the same track, change by change: what the team heard of each test, and the car’s true time. Below zero is faster.'
          : 'Against the starting car on the same track, change by change: each test as the team heard of it. Below zero is faster.'
      }
      unit="s"
      legend={legend}
      testid={testid}
      className="td-gap"
      table={{
        columns: ['Track', 'Change', 'Heard (s)', ...(revealed ? ['True (s)'] : [])],
        rows: panels.flatMap((p) => {
          const xs = [
            ...new Set([...p.heard.map((q) => q[0]), ...(p.truth ?? []).map((q) => q[0])]),
          ].sort((a, b) => a - b);
          return xs.map((x) => {
            const h = p.heard.find((q) => q[0] === x);
            const t = p.truth?.find((q) => q[0] === x);
            return [
              trackName(p.track),
              x,
              h ? signed(h[1]) : '',
              ...(revealed ? [t && t[1] !== null ? signed(t[1]) : ''] : []),
            ];
          });
        }),
      }}
    >
      {() =>
        empty ? (
          <p className="td-empty" data-testid="gap-empty">
            No tests yet
          </p>
        ) : (
          <div className="td-gap__grid" style={{ ['--n' as string]: Math.max(1, panels.length) }}>
            {panels.map((p) => (
              <Panel
                key={p.track}
                panel={p}
                title={trackName(p.track)}
                height={height}
                xDomain={xDomain}
                yDomain={yDomain}
                marks={marks}
                hoverX={hover?.x ?? null}
                tipHere={hover?.track === p.track}
                onHoverX={(x) => setHover(x === null ? null : { x, track: p.track })}
                revealed={revealed}
              />
            ))}
          </div>
        )
      }
    </ChartFrame>
  );
}

function Panel({
  panel,
  title,
  height,
  xDomain,
  yDomain,
  marks,
  hoverX,
  tipHere,
  onHoverX,
  revealed,
}: {
  panel: GapPanel;
  title: string;
  height: number;
  xDomain: Domain;
  yDomain: Domain;
  marks: readonly EventMark[];
  hoverX: number | null;
  tipHere: boolean;
  onHoverX: (x: number | null) => void;
  revealed: boolean;
}) {
  const [ref, size] = useSize<HTMLDivElement>();
  const series: LineSeries[] = [
    {
      id: 'heard',
      label: 'Heard',
      color: HEARD,
      points: panel.heard,
      ...(revealed ? { dashed: true } : {}),
    },
    ...(revealed && panel.truth
      ? [{ id: 'true', label: 'True', color: TRUE, points: panel.truth }]
      : []),
  ];
  return (
    <div className="td-gap__panel" data-testid="gap-panel" data-track={panel.track}>
      <span className="td-gap__title">{title}</span>
      <div ref={ref} className="td-gap__plot" style={{ height }}>
        {size.width > 0 ? (
          <LinePlot
            series={series}
            width={size.width}
            height={height}
            ariaLabel={`${title}: gap to the starting car by change`}
            xDomain={xDomain}
            yDomain={yDomain}
            // A panel a third of a phone wide: the end labels short, so they never run together.
            xFormat={(x) =>
              x === 0 ? 'Start' : `${size.width < 150 ? 'Ch' : 'Change'} ${Math.round(x)}`
            }
            yFormat={(y) => `${signed(y)} s`}
            labels="none"
            hoverX={hoverX}
            onHoverX={onHoverX}
            showTip={tipHere}
            marks={marks}
            compact={size.width < 260}
          />
        ) : null}
      </div>
    </div>
  );
}
