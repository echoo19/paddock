import { forwardRef, memo, useImperativeHandle, useMemo, useRef } from 'react';
import type { View, Viewport } from './camera';
import type { GhostSection } from './ghost';
import { poseAt, type ReplayIndex } from './replay-index';

export interface MinimapHandle {
  update(t: number, view: View, vp: Viewport): void;
}

interface Props {
  index: ReplayIndex;
  leader: number | undefined;
  focus: number | null;
  /** The ghost overlay's scoped section, drawn over a muted track. */
  section?: GhostSection | null;
  /** The ghost overlay's ghost: a ring, not a dot. */
  ghostCar?: number | null;
}

/** Whole-track map with a dot per car and the camera's frame. Dots move by direct DOM writes. */
export const Minimap = memo(
  forwardRef<MinimapHandle, Props>(function Minimap(
    { index, leader, focus, section = null, ghostCar = null },
    ref,
  ) {
    const track = index.replay.track;
    const dotRefs = useRef<(SVGGElement | null)[]>([]);
    const frameRef = useRef<SVGRectElement>(null);
    const pad = track.width_m * 2;
    const b = track.bounds;
    const vb = {
      x: b.min_x - pad,
      y: b.min_y - pad,
      w: b.max_x - b.min_x + pad * 2,
      h: b.max_y - b.min_y + pad * 2,
    };
    const unit = Math.max(vb.w, vb.h) / 100;
    const path = useMemo(() => {
      const pts = track.centerline;
      return (
        pts.map(([x, y], i) => `${i === 0 ? 'M' : 'L'}${x.toFixed(1)} ${y.toFixed(1)}`).join(' ') +
        ' Z'
      );
    }, [track]);
    const start = track.start;
    const sectionPath = useMemo(() => {
      if (!section) return null;
      const n = track.centerline.length;
      const i0 = Math.round(section.fromM / track.ds_m);
      let i1 = Math.round(section.toM / track.ds_m);
      if (i1 <= i0) i1 += n;
      const parts: string[] = [];
      for (let i = i0; i <= i1; i++) {
        const [x, y] = track.centerline[((i % n) + n) % n] ?? [0, 0];
        parts.push(`${parts.length === 0 ? 'M' : 'L'}${x.toFixed(1)} ${y.toFixed(1)}`);
      }
      return parts.join(' ');
    }, [section, track]);

    useImperativeHandle(
      ref,
      () => ({
        update(t, view, vp) {
          for (let car = 0; car < index.cars.length; car++) {
            const g = dotRefs.current[car];
            if (!g) continue;
            const p = poseAt(index, car, t);
            g.setAttribute('transform', `translate(${p.x.toFixed(2)} ${p.y.toFixed(2)})`);
          }
          const f = frameRef.current;
          if (f) {
            const w = vp.width / view.zoom;
            const h = vp.height / view.zoom;
            f.setAttribute('x', (view.cx - w / 2).toFixed(1));
            f.setAttribute('y', (view.cy - h / 2).toFixed(1));
            f.setAttribute('width', w.toFixed(1));
            f.setAttribute('height', h.toFixed(1));
          }
        },
      }),
      [index],
    );

    // Draw the leader and the followed car last so they sit on top.
    const order = index.cars
      .map((c) => c.index)
      .sort(
        (a, z) =>
          (a === focus ? 1 : a === leader ? 0.5 : 0) - (z === focus ? 1 : z === leader ? 0.5 : 0),
      );

    return (
      <figure className="minimap" data-testid="minimap" aria-label="Track map">
        <svg
          viewBox={`${vb.x} ${vb.y} ${vb.w} ${vb.h}`}
          preserveAspectRatio="xMidYMid meet"
          role="img"
        >
          <title>{track.name}</title>
          <defs>
            <clipPath id="minimap-clip">
              <rect x={vb.x} y={vb.y} width={vb.w} height={vb.h} />
            </clipPath>
          </defs>
          <path d={path} className="minimap__track-outer" strokeWidth={unit * 3.2} />
          <path
            d={path}
            className={`minimap__track${sectionPath ? ' is-muted' : ''}`}
            strokeWidth={unit * 1.3}
          />
          {sectionPath ? (
            <path
              d={sectionPath}
              className="minimap__section"
              strokeWidth={unit * 2.6}
              data-testid="minimap-section"
            />
          ) : null}
          <line
            className="minimap__start"
            x1={start.x - Math.sin(start.heading_rad) * unit * 3}
            y1={start.y + Math.cos(start.heading_rad) * unit * 3}
            x2={start.x + Math.sin(start.heading_rad) * unit * 3}
            y2={start.y - Math.cos(start.heading_rad) * unit * 3}
            strokeWidth={unit * 0.8}
          />
          <rect
            ref={frameRef}
            className="minimap__frame"
            strokeWidth={unit * 0.5}
            clipPath="url(#minimap-clip)"
          />
          {order.map((car) => {
            const info = index.cars[car];
            if (!info) return null;
            const big = car === focus || car === leader;
            return (
              <g
                key={car}
                ref={(el) => {
                  dotRefs.current[car] = el;
                }}
                data-testid="minimap-car"
              >
                {big ? (
                  <circle
                    r={unit * 3.6}
                    className="minimap__halo"
                    stroke={info.primary}
                    strokeWidth={unit * 0.6}
                  />
                ) : null}
                {car === ghostCar ? (
                  <circle
                    r={unit * 1.9}
                    fill="none"
                    stroke={info.primary}
                    className="minimap__ghost"
                    strokeWidth={unit * 0.7}
                    data-ghost="true"
                  />
                ) : (
                  <circle
                    r={unit * (big ? 2.4 : 1.9)}
                    fill={info.primary}
                    className="minimap__car"
                    strokeWidth={unit * 0.5}
                  />
                )}
              </g>
            );
          })}
        </svg>
      </figure>
    );
  }),
);
