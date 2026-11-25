import { useEffect, useRef, useState } from 'react';
import { CarChange } from '../components/CarChange';
import { PART_LABEL, partsChanged, ROLE_HEX, ROLE_LABEL } from '../lib/car-change';
import { LAB_STEPS } from '../lab/car-change-build';

/**
 * A test page for the changing car (DESIGN.md section 9): a hand-written build
 * of two rounds, one change per seat per turn, with a scrubber. Not linked
 * from the navigation; `#/lab/car-change`.
 */

/** Steps per second while playing: a change settles in 0.3 of a step, 360 ms. */
const RATE = 1 / 1.2;

export function CarChangeLab() {
  const [pos, setPos] = useState(0);
  const [playing, setPlaying] = useState(false);
  const last = useRef<number | null>(null);
  const max = LAB_STEPS.length - 1;

  useEffect(() => {
    if (!playing) {
      last.current = null;
      return;
    }
    let raf = 0;
    const tick = (now: number) => {
      const dt = last.current === null ? 0 : (now - last.current) / 1000;
      last.current = now;
      setPos((p) => {
        const next = p + dt * RATE;
        if (next >= max) {
          setPlaying(false);
          return max;
        }
        return next;
      });
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing, max]);

  const index = Math.floor(pos + 1e-9);
  const step = LAB_STEPS[index]!;

  return (
    <div className="screen car-change-lab" data-testid="screen-car-change-lab">
      <header className="car-change-lab__head">
        <h1 className="car-change-lab__title">The car that changes</h1>
        <p className="car-change-lab__sub">
          A hand-written build: four seats, one change per turn, each part in its owner&rsquo;s
          color.
        </p>
      </header>
      <CarChange steps={LAB_STEPS} pos={pos} className="car-change-lab__car" />
      <div className="car-change-lab__now" data-testid="car-change-now">
        {step.role ? (
          <>
            <span
              className="car-change-lab__role"
              style={{ ['--role' as string]: ROLE_HEX[step.role] }}
            >
              {ROLE_LABEL[step.role]}
            </span>
            <span className="car-change-lab__note">{step.note}</span>
          </>
        ) : (
          <span className="car-change-lab__note">The reference car every team starts from</span>
        )}
      </div>
      <div className="car-change-lab__controls">
        <button
          type="button"
          className="btn"
          onClick={() => {
            if (pos >= max) setPos(0);
            setPlaying((p) => !p);
          }}
          data-testid="car-change-play"
        >
          {playing ? 'Pause' : 'Play'}
        </button>
        <input
          type="range"
          className="car-change-lab__scrub"
          min={0}
          max={max}
          step={0.01}
          value={pos}
          aria-label="Build timeline"
          aria-valuetext={`Turn ${index} of ${max}`}
          data-testid="car-change-scrub"
          onChange={(e) => {
            setPlaying(false);
            setPos(Number(e.currentTarget.value));
          }}
        />
        <span className="car-change-lab__turn">
          Turn {index} of {max}
        </span>
      </div>
      <ol className="car-change-lab__turns">
        {LAB_STEPS.slice(1).map((s, i) => (
          <li key={i} className={i + 1 === index ? 'is-current' : undefined}>
            <button
              type="button"
              className="car-change-lab__jump"
              style={{ ['--role' as string]: ROLE_HEX[s.role!] }}
              onClick={() => {
                setPlaying(false);
                setPos(i + 1);
              }}
            >
              <span className="car-change-lab__dot" aria-hidden="true" />
              {ROLE_LABEL[s.role!]}:{' '}
              {partsChanged(LAB_STEPS[i]!.design, s.design)
                .map((p) => PART_LABEL[p])
                .join(', ')}
            </button>
          </li>
        ))}
      </ol>
    </div>
  );
}
