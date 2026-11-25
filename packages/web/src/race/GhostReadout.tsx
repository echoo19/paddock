/**
 * The ghost overlay's readout, where the timing tower sits on a race: which
 * car is ahead and by how much, in seconds and metres, live; where the two
 * cars were level; and which car is drawn solid. The figures are written
 * straight to the DOM each frame, like the minimap's dots, from the replay
 * time the frame was drawn for, so a seek shows that frame's gap exactly.
 */
import { forwardRef, memo, useImperativeHandle, useRef } from 'react';
import { worldToScreen, type View, type Viewport } from './camera';
import { DESIGN_CAR, ghostGap, REVERTED_CAR } from './ghost';
import { poseAt, type ReplayIndex } from './replay-index';

export interface GhostReadoutHandle {
  /** The readout for the frame drawn at `t`, with the view it was drawn with. */
  update(t: number, view?: View, vp?: Viewport): void;
}

/** A car's body reaches about this far from its position, m: it is out of frame once all of it is. */
const BODY_M = 2.5;

/** Which of the two cars is out of the frame drawn, if one is. */
export function offFrame(index: ReplayIndex, t: number, view: View, vp: Viewport): number | null {
  for (let car = 0; car < Math.min(2, index.cars.length); car++) {
    const p = poseAt(index, car, t);
    const [x, y] = worldToScreen(view, vp, p.x, p.y);
    const r = BODY_M * view.zoom;
    if (x < -r || y < -r || x > vp.width + r || y > vp.height + r) return car;
  }
  return null;
}

interface Props {
  index: ReplayIndex;
  solid: number;
  onSolid: (car: number) => void;
  syncLabel: string;
  /** What to call the two cars: the design and its counterfactual. */
  names?: readonly [string, string];
}

const NAMES = ['Design', 'Reverted'] as const;

export const GhostReadout = memo(
  forwardRef<GhostReadoutHandle, Props>(function GhostReadout(
    { index, solid, onSolid, syncLabel, names = NAMES },
    ref,
  ) {
    const lead = useRef<HTMLSpanElement>(null);
    const secs = useRef<HTMLSpanElement>(null);
    const metres = useRef<HTMLSpanElement>(null);
    const root = useRef<HTMLDivElement>(null);
    const off = useRef<HTMLSpanElement>(null);
    useImperativeHandle(
      ref,
      () => ({
        update(t, view, vp) {
          const g = ghostGap(index.replay, t);
          // Say so in words when one car has run out of the frame.
          const gone = view && vp ? offFrame(index, t, view, vp) : null;
          if (off.current) {
            off.current.textContent =
              gone === null
                ? ''
                : `${names[gone]} out of frame, ${g.meters.toFixed(0)} m ${g.ahead === gone ? 'ahead' : 'behind'}`;
            off.current.hidden = gone === null;
          }
          if (root.current) root.current.dataset.offFrame = gone === null ? '' : String(gone);
          const level = g.ahead === null;
          if (lead.current) lead.current.textContent = level ? 'Level' : `${names[g.ahead!]} ahead`;
          if (secs.current)
            secs.current.textContent =
              g.seconds === null ? 'n/a' : `${(level ? 0 : g.seconds).toFixed(3)} s`;
          if (metres.current) metres.current.textContent = `${g.meters.toFixed(1)} m`;
          if (root.current) {
            root.current.dataset.ahead = level
              ? 'level'
              : g.ahead === DESIGN_CAR
                ? 'design'
                : 'reverted';
            root.current.dataset.gapS = g.seconds === null ? '' : String(level ? 0 : g.seconds);
            root.current.dataset.gapM = String(g.meters);
          }
        },
      }),
      [index, names],
    );
    return (
      <div
        className="tower ghost-readout"
        ref={root}
        data-testid="ghost-readout"
        data-ahead="level"
        data-gap-s="0"
        data-gap-m="0"
      >
        <div className="ghost-readout__gap" aria-live="off">
          <span className="ghost-readout__lead" ref={lead} data-testid="ghost-lead">
            Level
          </span>
          <span className="ghost-readout__figures">
            <span ref={secs} data-testid="ghost-gap-s">
              0.000 s
            </span>
            <span ref={metres} className="ghost-readout__m" data-testid="ghost-gap-m">
              0.0 m
            </span>
          </span>
          <span className="ghost-readout__sync">Level at {syncLabel}</span>
          <span className="ghost-readout__off" ref={off} data-testid="ghost-off-frame" hidden />
        </div>
        <div className="ghost-readout__solid">
          <span className="ghost-readout__label" id="ghost-solid-label">
            Solid
          </span>
          <div className="seg" role="group" aria-labelledby="ghost-solid-label">
            {[DESIGN_CAR, REVERTED_CAR].map((car) => (
              <button
                key={car}
                type="button"
                className="seg__btn"
                aria-pressed={solid === car}
                data-testid={`ghost-solid-${car === DESIGN_CAR ? 'design' : 'reverted'}`}
                onClick={() => onSolid(car)}
              >
                {names[car]}
              </button>
            ))}
          </div>
        </div>
      </div>
    );
  }),
);
