/**
 * The network beside the car (SPEC "The driver", What people see): its last hidden layer and its
 * three outputs as they were at each frame of the driven race, the command in force, and each radio
 * call arriving at the moment it took effect, with its note and its latency.
 *
 * It follows the stage's clock without a React render per frame: the stage calls `update(t)` with
 * the time it drew, and the cells and bars are set in place. Only a change of command or a new call
 * renders. The picture is "instinct plus reasoning": the network fires every frame, the model
 * speaks every few seconds.
 */
import { forwardRef, useImperativeHandle, useMemo, useRef, useState } from 'react';
import type { Replay } from '@gt3/shared';
import { Term } from '../../dash/Term';
import { tip } from '../../interact/Tooltip';
import type { TeamDriving } from '../data';
import {
  COMMAND_LABEL,
  commandAt,
  decodeTrace,
  sampleAt,
  type Command,
  type Trace,
  type TraceSample,
} from './trace';

type Call = NonNullable<TeamDriving['radio']>['calls'][number];

export interface DrivePanelHandle {
  update: (t: number) => void;
}

/** A call shown when it took effect: its moment, its command, its note, its latency. */
function CallRow({ c, latest }: { c: Call; latest: boolean }) {
  return (
    <li className="dv-call" data-testid="drive-call" data-latest={latest ? 'true' : undefined}>
      <span className="dv-call__t">
        {c.effect_t_s === null ? 'After the finish' : clock(c.effect_t_s)}
      </span>
      <span className="dv-call__cmd">{COMMAND_LABEL[c.command]}</span>
      <span className="dv-call__lat">
        {c.latency_s === null ? 'before any status' : `${c.latency_s.toFixed(1)} s after its read`}
      </span>
      {c.note ? <q className="dv-call__note">{c.note}</q> : null}
    </li>
  );
}

/** "1:03.2": a race clock to the tenth. */
export function clock(t: number): string {
  const v = Math.max(0, t);
  const m = Math.floor(v / 60);
  const s = v - m * 60;
  return `${m}:${s.toFixed(1).padStart(4, '0')}`;
}

export const DrivePanel = forwardRef<
  DrivePanelHandle,
  {
    replay: Replay;
    calls: readonly Call[];
    seen?: number;
    /**
     * The driver lab's scored race has no radio: `balanced` is held for the whole race, and the
     * panel says so in place of the calls.
     */
    held?: string;
  }
>(function DrivePanel({ replay, calls, seen = 0, held }, ref) {
  const trace = useMemo(() => decodeTrace(replay), [replay]);
  const cells = useRef<(HTMLSpanElement | null)[]>([]);
  const bars = useRef<(HTMLSpanElement | null)[]>([]);
  const vals = useRef<(HTMLSpanElement | null)[]>([]);
  const [cmd, setCmd] = useState(() => (trace ? commandAt(trace, 0) : 'balanced'));
  const [arrived, setArrived] = useState(seen);
  const last = useRef({ cmd, arrived });

  useImperativeHandle(
    ref,
    () => ({
      update(t: number) {
        if (!trace) return;
        const s: TraceSample = sampleAt(trace, t);
        s.hidden.forEach((v, i) => {
          const el = cells.current[i];
          if (!el) return;
          el.style.opacity = String(0.12 + 0.88 * Math.abs(v));
          el.dataset.sign = v < 0 ? 'neg' : 'pos';
        });
        const outs = [s.steer, s.throttle, s.brake];
        outs.forEach((v, i) => {
          const bar = bars.current[i];
          if (bar) {
            // Steer from the centre, either way; throttle and brake from the left. Set, never animated.
            const w = i === 0 ? Math.abs(v) * 50 : v * 100;
            bar.style.left = `${i === 0 ? (v < 0 ? 50 - w : 50) : 0}%`;
            bar.style.width = `${w}%`;
          }
          const out = vals.current[i];
          if (out) out.textContent = i === 0 ? signed(v) : `${Math.round(v * 100)}%`;
        });
        const c = commandAt(trace, t);
        const n = calls.filter((x) => x.effect_t_s !== null && x.effect_t_s <= t + 1e-9).length;
        if (c !== last.current.cmd || n !== last.current.arrived) {
          last.current = { cmd: c, arrived: n };
          setCmd(c);
          setArrived(n);
        }
      },
    }),
    [trace, calls],
  );

  if (!trace)
    return (
      <p
        className="dv-panel dv-panel--empty"
        data-testid="drive-panel"
        tabIndex={0}
        aria-label="No trace: this replay carries no trace of the network"
        {...tip('This replay carries no trace of the network', { delay: 'quick' })}
      >
        No trace
      </p>
    );
  const shown = calls.slice(0, arrived).reverse();
  const throughout = heldThroughout(trace);
  return (
    <section className="dv-panel" aria-label="The network and the radio" data-testid="drive-panel">
      <div className="dv-panel__block">
        <h3 className="dv-panel__title">
          <Term def={`The network's last layer, every step: ${trace.size} units`}>Instinct</Term>
          <span className="dv-panel__sub">{trace.size} units</span>
        </h3>
        <div
          className="dv-layer"
          style={{ ['--cols' as string]: String(Math.min(8, trace.size)) }}
          aria-hidden="true"
          data-testid="drive-layer"
        >
          {Array.from({ length: trace.size }, (_, i) => (
            <span
              key={i}
              className="dv-cell"
              ref={(el) => {
                cells.current[i] = el;
              }}
            />
          ))}
        </div>
        <p
          className="dv-key"
          data-testid="drive-layer-key"
          tabIndex={0}
          aria-label="Above zero, below zero; brighter is stronger"
          {...tip('Above zero, below zero; brighter is stronger', { delay: 'quick' })}
        >
          <span className="dv-key__sw dv-key__sw--pos" aria-hidden="true" /> +{' '}
          <span className="dv-key__sw dv-key__sw--neg" aria-hidden="true" /> {'\u2212'}
        </p>
        <dl className="dv-outs" data-testid="drive-outputs">
          {(['Steer', 'Throttle', 'Brake'] as const).map((name, i) => (
            <div key={name} className="dv-out" data-out={name.toLowerCase()}>
              <dt>{name}</dt>
              <dd className="dv-out__track">
                <span
                  className="dv-out__bar"
                  ref={(el) => {
                    bars.current[i] = el;
                  }}
                />
              </dd>
              <dd
                className="dv-out__v"
                ref={(el) => {
                  vals.current[i] = el;
                }}
              />
            </div>
          ))}
        </dl>
      </div>
      {held !== undefined && throughout ? (
        // One command all race: a line, not a heading, a label and a paragraph.
        <p className="dv-throughout" data-testid="drive-held" title={held}>
          <span className="dv-throughout__v" data-testid="drive-command">
            {COMMAND_LABEL[throughout]}
          </span>{' '}
          throughout
        </p>
      ) : held !== undefined ? (
        <div className="dv-panel__block">
          <h3 className="dv-panel__title">Command</h3>
          <p className="dv-cmd" data-testid="drive-command">
            <span className="dv-cmd__label">In force</span>
            <span className="dv-cmd__v">{COMMAND_LABEL[cmd]}</span>
          </p>
          <p className="dv-held" data-testid="drive-held">
            {held}
          </p>
        </div>
      ) : (
        <div className="dv-panel__block">
          <h3 className="dv-panel__title">
            <Term def="The driver's radio calls, each at the moment it took effect">Radio</Term>
            <span className="dv-panel__sub">
              {arrived} of {calls.length}
            </span>
          </h3>
          <p className="dv-cmd" data-testid="drive-command">
            <span className="dv-cmd__label">In force</span>
            <span className="dv-cmd__v">{COMMAND_LABEL[cmd]}</span>
          </p>
          <ol className="dv-calls" aria-live="polite">
            {shown.map((c, i) => (
              <CallRow key={c.n} c={c} latest={i === 0} />
            ))}
            {shown.length === 0 ? (
              <li
                className="dv-call dv-call--none"
                {...tip('No call yet: balanced from the start', { delay: 'quick' })}
              >
                None yet
              </li>
            ) : null}
          </ol>
        </div>
      )}
    </section>
  );
});

/** The one command in force for the whole race, or null when it changed during it. */
export function heldThroughout(trace: Pick<Trace, 'commands'>): Command | null {
  const first = commandAt(trace, 0);
  return trace.commands.every((c) => c.command === first) ? first : null;
}

const signed = (v: number) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v).toFixed(2)}`;
