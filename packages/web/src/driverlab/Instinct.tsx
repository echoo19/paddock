/**
 * The instinct beside a scored race (SPEC "The driver", What people see), as a picture: the
 * network's last hidden layer as a grid of cells lit by their activation, its three outputs as
 * bars (steer from the centre, throttle and brake from the left), and the distance to the standard
 * driver's ghost. Words only as labels; what the grid's colours mean is in its label's tooltip.
 *
 * It follows the stage's clock without a React render per frame: the stage calls `update(t)` with
 * the time it drew, and the cells, bars and figures are set in place.
 */
import { forwardRef, useImperativeHandle, useMemo, useRef } from 'react';
import type { Replay } from '@gt3/shared';
import { Label } from '../dash/Term';
import { COMMAND_LABEL, decodeTrace, sampleAt } from '../showcase/drive/trace';
import { heldThroughout } from '../showcase/drive/DrivePanel';
import { ghostGap, ghostGapShort, ghostGapText } from './data';

export interface InstinctHandle {
  update: (t: number) => void;
}

/** The pedals' trace: the last eight seconds, in eighty steps. */
const TRACE_S = 8;
const TRACE_N = 80;

const signed = (v: number) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v).toFixed(2)}`;

export const Instinct = forwardRef<
  InstinctHandle,
  {
    replay: Replay;
    /** The network's car and the ghost's, for the distance between them. */
    car: number;
    ghost: number;
    /** The phone stage: the grid and the bars only. */
    dense?: boolean;
  }
>(function Instinct({ replay, car, ghost, dense = false }, ref) {
  const trace = useMemo(() => decodeTrace(replay), [replay]);
  const cells = useRef<(HTMLSpanElement | null)[]>([]);
  const bars = useRef<(HTMLSpanElement | null)[]>([]);
  const vals = useRef<(HTMLSpanElement | null)[]>([]);
  const lines = useRef<(SVGPathElement | null)[]>([]);
  const gapV = useRef<HTMLSpanElement>(null);
  const gapWho = useRef<HTMLSpanElement>(null);
  const gapSr = useRef<HTMLSpanElement>(null);
  const last = useRef('');

  useImperativeHandle(
    ref,
    () => ({
      update(t: number) {
        if (trace) {
          const s = sampleAt(trace, t);
          s.hidden.forEach((v, i) => {
            const el = cells.current[i];
            if (!el) return;
            el.style.opacity = String(0.1 + 0.9 * Math.abs(v));
            el.dataset.sign = v < 0 ? 'neg' : 'pos';
          });
          [s.steer, s.throttle, s.brake].forEach((v, i) => {
            const bar = bars.current[i];
            if (bar) {
              // Steer from the centre either way; throttle and brake from the left. Set, not animated.
              const w = i === 0 ? Math.abs(v) * 50 : v * 100;
              bar.style.left = `${i === 0 ? (v < 0 ? 50 - w : 50) : 0}%`;
              bar.style.width = `${w}%`;
            }
            const out = vals.current[i];
            if (out) out.textContent = i === 0 ? signed(v) : `${Math.round(v * 100)}%`;
          });
          // The pedals over the last few seconds, oldest at the left, the moment at the right.
          const d = ['', ''];
          for (let k = 0; k <= TRACE_N; k++) {
            const at = t - TRACE_S + (k / TRACE_N) * TRACE_S;
            const x = ((k / TRACE_N) * 100).toFixed(1);
            const p = at < 0 ? null : sampleAt(trace, at);
            const ys = p ? [p.throttle, p.brake] : [0, 0];
            ys.forEach((y, j) => {
              d[j] += `${k === 0 ? 'M' : 'L'}${x} ${(40 - y * 38 - 1).toFixed(1)}`;
            });
          }
          d.forEach((path, j) => lines.current[j]?.setAttribute('d', path));
        }
        const g = ghostGap(replay, car, ghost, t);
        const short = ghostGapShort(g);
        const key = `${short.who}|${short.value}`;
        if (key !== last.current) {
          last.current = key;
          if (gapV.current) gapV.current.textContent = short.value;
          if (gapWho.current) gapWho.current.textContent = short.who;
          if (gapSr.current) gapSr.current.textContent = ghostGapText(replay, car, ghost, t);
        }
      },
    }),
    [trace, replay, car, ghost],
  );

  const held = trace ? heldThroughout(trace) : null;
  const def =
    'The network’s last hidden layer, every frame: white above zero, blue below, brighter is stronger.' +
    (held ? ` ${COMMAND_LABEL[held]} is held all race.` : '');
  // Four rows at most (a layer is 4 to 64 units), eight columns at least.
  const cols = trace ? Math.min(trace.size, Math.max(8, Math.ceil(trace.size / 4))) : 8;
  return (
    <section
      className={`li${dense ? ' li--dense' : ''}`}
      aria-label="The instinct"
      data-testid="lab-instinct"
    >
      <h3 className="li-k">
        <Label def={def}>Instinct</Label>
        {trace ? <span className="li-n">{trace.size}</span> : null}
      </h3>
      {trace ? (
        <div
          className="li-grid"
          style={{ ['--cols' as string]: String(cols) }}
          aria-hidden="true"
          data-testid="lab-instinct-layer"
        >
          {Array.from({ length: trace.size }, (_, i) => (
            <span
              key={i}
              className="li-cell"
              ref={(el) => {
                cells.current[i] = el;
              }}
            />
          ))}
        </div>
      ) : (
        <p className="li-none">No trace</p>
      )}
      <dl className="li-outs" data-testid="lab-instinct-outputs">
        {(['Steer', 'Throttle', 'Brake'] as const).map((name, i) => (
          <div key={name} className="li-out" data-out={name.toLowerCase()}>
            <dt>{name}</dt>
            <dd className="li-out__v" ref={(el) => void (vals.current[i] = el)} />
            <dd className="li-out__track" aria-hidden="true">
              <span className="li-out__bar" ref={(el) => void (bars.current[i] = el)} />
            </dd>
          </div>
        ))}
      </dl>
      {trace ? (
        <div className="li-trace" data-testid="lab-instinct-trace">
          <span className="li-trace__k">
            <Label def="Throttle and brake over the last eight seconds, the moment at the right.">
              Pedals
            </Label>
            <span className="li-trace__t">{TRACE_S} s</span>
          </span>
          <svg
            className="li-trace__plot"
            viewBox="0 0 100 40"
            preserveAspectRatio="none"
            aria-hidden="true"
          >
            <line className="li-trace__base" x1="0" x2="100" y1="39" y2="39" />
            {['throttle', 'brake'].map((k, j) => (
              <path
                key={k}
                className={`li-trace__line li-trace__line--${k}`}
                ref={(el) => void (lines.current[j] = el)}
              />
            ))}
          </svg>
        </div>
      ) : null}
      <div className="li-ghost" data-testid="lab-ghost">
        <span className="li-ghost__who">
          <span className="li-ghost__swatch" aria-hidden="true" />
          <Label def="The standard driver in the same car, from the same race run again with it at the wheel. Drawn over this race; it took no part in it.">
            <span ref={gapWho}>Ghost</span>
          </Label>
        </span>
        <span className="li-ghost__v" ref={gapV} aria-hidden="true" />
        <span className="visually-hidden" ref={gapSr} data-testid="lab-ghost-gap" />
      </div>
    </section>
  );
});
