/**
 * One panel per track. Before the guess or reveal: the times as the team heard them, each track on
 * its own scale. After: the gap to the starting car on one shared scale, with the true gap beside it.
 */
import { useMemo, useState } from 'react';
import { ChartFrame, type LegendItem } from '../../dash/frame';
import { LinePlot, type EventMark, type LineSeries } from '../../dash/LineChart';
import { extent, niceDomain, type Domain } from '../../dash/scale';
import { useSize } from '../../dash/frame';
import { formatLapTime } from '../../lib/format';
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
  title,
  testid = 'gap-chart',
  revealed,
}: {
  panels: readonly GapPanel[];
  trackName: (id: string) => string;
  states: number;
  marks?: readonly EventMark[];
  height?: number;
  title?: string;
  testid?: string;
  revealed: boolean;
}) {
  // Revealed, the gaps share one scale through zero; before, each track's times have their own.
  const yDomain = useMemo<Domain | null>(() => {
    if (!revealed) return null;
    const e = extent([
      0,
      ...panels.flatMap((p) => [...p.heard.map((q) => q[1]), ...(p.truth ?? []).map((q) => q[1])]),
    ]);
    return e ? niceDomain(e[0], e[1], 3) : [-1, 1];
  }, [panels, revealed]);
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
      title={title ?? (revealed ? 'Gap to start' : 'Times heard')}
      def={
        revealed
          ? 'Against the starting car on the same track, change by change: what the team heard of each test, and the car’s true time. Below zero is faster.'
          : 'Each test of the car as the team heard it, change by change: its shared reading, or the time a seat stated for it.'
      }
      unit="s"
      legend={legend}
      testid={testid}
      className="td-gap"
      table={{
        columns: [
          'Track',
          'Change',
          revealed ? 'Heard (s)' : 'Heard',
          ...(revealed ? ['True (s)'] : []),
        ],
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
              h ? (revealed ? signed(h[1]) : formatLapTime(h[1])) : '',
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
                yDomain={yDomain ?? ownDomain(p)}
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
        {!revealed && panel.heard.length === 0 ? (
          // Nothing heard on this track yet, so no scale.
          <span className="td-gap__none" data-testid="gap-panel-empty">
            No tests
          </span>
        ) : size.width > 0 ? (
          <LinePlot
            series={series}
            width={size.width}
            height={height}
            ariaLabel={
              revealed
                ? `${title}: gap to the starting car by change`
                : `${title}: times heard by change`
            }
            xDomain={xDomain}
            yDomain={yDomain}
            // A third of a phone wide: short end labels so they never collide.
            xFormat={(x) =>
              x === 0 ? 'Start' : `${size.width < 150 ? 'Ch' : 'Change'} ${Math.round(x)}`
            }
            yFormat={(y) => (revealed ? `${signed(y)} s` : formatLapTime(y))}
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

/** A time compares only with times on its own track. */
function ownDomain(p: GapPanel): Domain {
  const e = extent(p.heard.map((q) => q[1]));
  if (!e) return [0, 1];
  return e[0] === e[1] ? niceDomain(e[0] - 0.5, e[1] + 0.5, 3) : niceDomain(e[0], e[1], 3);
}
