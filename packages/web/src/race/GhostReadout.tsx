/**
 * The ghost overlay's readout, where the timing tower sits on a race: which
 * car is ahead and by how much, in seconds and metres, live; where the two
 * cars were level; and which car is drawn solid. The figures are written
 * straight to the DOM each frame, like the minimap's dots, from the replay
 * time the frame was drawn for, so a seek shows that frame's gap exactly.
 */
import { forwardRef, memo, useImperativeHandle, useRef } from 'react';
import { DESIGN_CAR, ghostGap, REVERTED_CAR } from './ghost';
import type { ReplayIndex } from './replay-index';

export interface GhostReadoutHandle {
  update(t: number): void;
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
    useImperativeHandle(
      ref,
      () => ({
        update(t) {
          const g = ghostGap(index.replay, t);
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
