/**
 * Small multiples (DESIGN.md section 19): one small line plot per entity (a team, a track, a job),
 * all on one y scale so their heights compare, in a grid of as many columns as fit. One crosshair
 * runs across all of them: pointing at an x in one shows that x in every panel. Used instead of one
 * chart with more than about four converging series.
 */
import { useMemo, useState } from 'react';
import { useSize } from './frame';
import { KeepTail } from './KeepTail';
import { LinePlot, type EventMark, type LineSeries } from './LineChart';
import { extent, niceDomain, type Domain } from './scale';
import { Label } from './Term';

export interface Multiple {
  id: string;
  title: string;
  series: readonly LineSeries[];
  marks?: readonly EventMark[];
  /** Opens what the panel draws (a team's dashboard). */
  href?: string;
}

export function SmallMultiples({
  title,
  def,
  unit,
  panels,
  xFormat,
  yFormat,
  height = 96,
  min = 180,
  testid,
}: {
  title: string;
  def?: string;
  unit?: string;
  panels: readonly Multiple[];
  xFormat?: (x: number) => string;
  yFormat?: (y: number) => string;
  /** Each panel's plot height. */
  height?: number;
  /** A panel's narrowest width; the grid fits as many as it can. */
  min?: number;
  testid?: string;
}) {
  // One scale for every panel, or their heights would not compare.
  const yDomain = useMemo<Domain>(() => {
    const e = extent(panels.flatMap((p) => p.series.flatMap((s) => s.points.map((q) => q[1]))));
    return e ? niceDomain(e[0], e[1], 2) : [0, 1];
  }, [panels]);
  const xDomain = useMemo<Domain>(() => {
    const e = extent(panels.flatMap((p) => p.series.flatMap((s) => s.points.map((q) => q[0]))));
    return e ?? [0, 1];
  }, [panels]);
  const [hover, setHover] = useState<{ x: number; panel: string } | null>(null);
  return (
    <figure className="dc-frame dc-multiples" data-testid={testid ?? 'small-multiples'}>
      <figcaption className="dc-head">
        <span className="dc-title">
          <Label def={def}>{title}</Label>
          {unit ? <span className="dc-unit">{unit}</span> : null}
        </span>
      </figcaption>
      <div className="dc-multiples__grid" style={{ ['--min' as string]: `${min}px` }}>
        {panels.map((p) => (
          <Panel
            key={p.id}
            panel={p}
            height={height}
            yDomain={yDomain}
            xDomain={xDomain}
            hoverX={hover?.x ?? null}
            tipHere={hover?.panel === p.id}
            onHoverX={(x) => setHover(x === null ? null : { x, panel: p.id })}
            {...(xFormat ? { xFormat } : {})}
            {...(yFormat ? { yFormat } : {})}
          />
        ))}
      </div>
    </figure>
  );
}

function Panel({
  panel,
  height,
  yDomain,
  xDomain,
  hoverX,
  tipHere,
  onHoverX,
  xFormat,
  yFormat,
}: {
  panel: Multiple;
  tipHere: boolean;
  height: number;
  yDomain: Domain;
  xDomain: Domain;
  hoverX: number | null;
  onHoverX: (x: number | null) => void;
  xFormat?: (x: number) => string;
  yFormat?: (y: number) => string;
}) {
  const [ref, size] = useSize<HTMLDivElement>();
  const head = panel.href ? (
    <a className="dc-multiples__title" href={panel.href}>
      <KeepTail text={panel.title} />
    </a>
  ) : (
    <span className="dc-multiples__title">
      <KeepTail text={panel.title} />
    </span>
  );
  return (
    <div className="dc-multiples__panel" data-testid="small-multiple" data-id={panel.id}>
      {head}
      <div ref={ref} className="dc-plot" style={{ height }}>
        {size.width > 0 ? (
          <LinePlot
            series={panel.series}
            width={size.width}
            height={height}
            ariaLabel={panel.title}
            yDomain={yDomain}
            xDomain={xDomain}
            compact
            labels="none"
            hoverX={hoverX}
            onHoverX={onHoverX}
            showTip={tipHere}
            {...(panel.marks ? { marks: panel.marks } : {})}
            {...(xFormat ? { xFormat } : {})}
            {...(yFormat ? { yFormat } : {})}
          />
        ) : null}
      </div>
    </div>
  );
}
