import { escapeUnsafe } from '@gt3/shared';
import { FlagCheckered, Timer, WarningDiamond } from '@phosphor-icons/react';
import { useLayoutEffect, useRef } from 'react';
import { formatPenalty, shortCode } from '../lib/format';
import { liveryBar } from '../lib/livery';
import { tip } from '../interact/Tooltip';
import type { ReplayIndex } from './replay-index';
import { penaltyLabel, towerGapText, type LapCounter, type TowerRow } from './tower';

interface Props {
  index: ReplayIndex;
  rows: TowerRow[];
  lap: LapCounter;
  compact: boolean;
  focusCar: number | null;
  /** The car the leader camera is on, when it is not a followed car: its row is raised too. */
  cameraCar?: number | null;
  onSelectCar: (car: number) => void;
  title?: string;
  /** A fact paired with the title, set beside it in ink-3 ("3 laps"). */
  titleDetail?: string;
  /** Show only the top N rows (home preview). */
  maxRows?: number;
  /** Slide rows and flash gains only during playback; seeks and scrubs jump. */
  animate?: boolean;
  /** Changes on every seek: that commit jumps instead of travelling. */
  snapKey?: number;
  /** The minimal look (DESIGN.md 19.4): position, tone and gap; the car's name in its tooltip. */
  minimal?: boolean;
  /** What the minimal look calls a car. */
  nameOf?: (car: number) => string;
}

const ROW_H = 32;
const ROW_H_COMPACT = 28;

/**
 * Rows are absolutely positioned by running order and slide when positions
 * change, so an overtake reads as movement in the tower too.
 */
export function TimingTower({
  index,
  rows,
  lap,
  compact,
  focusCar,
  cameraCar = null,
  onSelectCar,
  title,
  titleDetail,
  maxRows,
  animate = true,
  snapKey = 0,
  minimal = false,
  nameOf,
}: Props) {
  const rowH = compact ? ROW_H_COMPACT : ROW_H;
  const byCar = new Map(rows.map((r) => [r.car, r]));
  const listRef = useRef<HTMLOListElement>(null);
  const prevPos = useRef(new Map<number, number>());
  const lastSnap = useRef(snapKey);

  // Mark rows that just gained a place for a brief highlight.
  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list) return;
    // A seek is a cut: rows jump and nobody is shown gaining a place. The
    // travel the browser starts on this commit is finished at once on the next
    // frame, which leaves the DOM exactly as a paused seek would.
    const cut = snapKey !== lastSnap.current;
    const travel = animate && !cut;
    if (cut) {
      for (const el of list.querySelectorAll('.gained')) el.classList.remove('gained');
      requestAnimationFrame(() => {
        if (typeof list.getAnimations !== 'function') return;
        for (const a of list.getAnimations({ subtree: true })) a.finish();
      });
    }
    for (const r of rows) {
      const before = prevPos.current.get(r.car);
      const el = list.querySelector<HTMLElement>(`[data-car="${r.car}"]`);
      // Travel time grows with the places moved (DESIGN.md 2.7), up to four.
      if (travel && el && before !== undefined && before !== r.position)
        el.style.setProperty('--travel', String(Math.min(4, Math.abs(r.position - before))));
      if (travel && el && before !== undefined && r.position < before) {
        el.classList.remove('gained');
        void el.offsetWidth;
        el.classList.add('gained');
        // Clear the stacking with the fill, so an earlier gainer never shares it.
        el.addEventListener('animationend', () => el.classList.remove('gained'), { once: true });
      }
      prevPos.current.set(r.car, r.position);
    }
    lastSnap.current = snapKey;
  }, [rows, animate, snapKey]);

  const single = index.cars.length === 1;
  return (
    <section
      className={`tower${compact ? ' tower--compact' : ''}${animate ? '' : ' tower--instant'}${minimal ? ' tower--minimal' : ''}`}
      data-testid="timing-tower"
      aria-label="Timing tower"
    >
      <header className="tower__head" data-testid="lap-counter" aria-live="off">
        {title && !minimal ? (
          <span className="tower__title">
            <span className="tower__title-name">{title}</span>
            {titleDetail ? <span className="tower__title-detail">{titleDetail}</span> : null}
          </span>
        ) : null}
        {lap.finished && !single ? (
          <span className="tower__lap tower__lap--finish">
            <FlagCheckered aria-hidden="true" /> Finish
          </span>
        ) : (
          <span className="tower__lap">
            <span className="tower__lap-label">
              {lap.finalLap && !single ? 'Final lap' : 'Lap'}
            </span>
            <span className="tower__lap-num">
              {lap.lap}
              <span className="tower__lap-of">/{lap.laps}</span>
            </span>
          </span>
        )}
      </header>
      <ol
        className="tower__rows"
        ref={listRef}
        style={{ height: Math.min(rows.length, maxRows ?? rows.length) * rowH }}
      >
        {index.cars.map((car) => {
          const r = byCar.get(car.index);
          if (!r || (maxRows !== undefined && r.position > maxRows)) return null;
          const gap = towerGapText(r, single, index.winnerLaps);
          const name = nameOf ? nameOf(car.index) : car.name;
          if (minimal)
            return (
              <li
                key={car.index}
                data-car={car.index}
                data-testid="tower-row"
                data-position={r.position}
                data-car-id={car.carId}
                data-status={r.status}
                data-penalty={r.penaltyS}
                className={`tower-row${focusCar === car.index ? ' is-focus' : ''}${focusCar === null && cameraCar === car.index ? ' is-camera' : ''} is-${r.status}`}
                style={{ transform: `translateY(${(r.position - 1) * rowH}px)`, height: rowH }}
              >
                <button
                  type="button"
                  className="tower-row__btn"
                  onClick={() => onSelectCar(car.index)}
                  aria-pressed={focusCar === car.index}
                  aria-label={`P${r.position} ${name}${gap ? `, ${gap}` : ''}${r.penaltyS > 0 ? `, penalty ${formatPenalty(r.penaltyS)}` : ''}. Follow with the camera`}
                  {...tip(name, { delay: 'quick' })}
                >
                  <span className="tower-row__pos">{r.position}</span>
                  <span
                    className="tower-row__swatch"
                    style={liveryBar(car.primary)}
                    aria-hidden="true"
                  />
                  <span className="tower-row__gap">
                    {r.penaltyS > 0 ? (
                      <span className="tower-row__pen" aria-hidden="true">
                        +{Math.round(r.penaltyS * 1000) / 1000}
                      </span>
                    ) : null}
                    {gap}
                  </span>
                </button>
              </li>
            );
          return (
            <li
              key={car.index}
              data-car={car.index}
              data-testid="tower-row"
              data-position={r.position}
              data-car-id={car.carId}
              data-status={r.status}
              data-penalty={r.penaltyS}
              className={`tower-row${focusCar === car.index ? ' is-focus' : ''}${focusCar === null && cameraCar === car.index ? ' is-camera' : ''}${r.hasFastestLap ? ' has-fastest' : ''} is-${r.status}`}
              style={{ transform: `translateY(${(r.position - 1) * rowH}px)`, height: rowH }}
            >
              <button
                type="button"
                className="tower-row__btn"
                onClick={() => onSelectCar(car.index)}
                aria-pressed={focusCar === car.index}
                aria-label={`P${r.position} ${car.name}${gap ? `, ${gap}` : ''}${r.penaltyS > 0 ? `, penalty ${formatPenalty(r.penaltyS)}` : ''}. Follow with the camera`}
              >
                <span className="tower-row__pos">{r.position}</span>
                <span
                  className="tower-row__swatch"
                  style={liveryBar(car.primary)}
                  aria-hidden="true"
                />
                <span className="tower-row__code" title={car.name}>
                  {shortCode(car.name)}
                </span>
                {!compact && (car.model || car.harness) ? (
                  <span
                    className="tower-row__badge"
                    title={`${car.model ?? '?'} in ${car.harness ?? '?'}. Self-declared, not verified.`}
                  >
                    <span>{escapeUnsafe(car.model ?? '?')}</span>
                    <span className="tower-row__harness">{escapeUnsafe(car.harness ?? '?')}</span>
                  </span>
                ) : (
                  <span />
                )}
                <span className="tower-row__gap">
                  {r.penaltyS > 0 ? (
                    <span
                      className="tower-row__pen"
                      role="img"
                      aria-label={penaltyLabel(r.penaltyS, r.stewardsS, formatPenalty)}
                      title={penaltyLabel(r.penaltyS, r.stewardsS, formatPenalty)}
                      data-testid="tower-penalty"
                    >
                      <WarningDiamond aria-hidden="true" />
                      <span aria-hidden="true">+{Math.round(r.penaltyS * 1000) / 1000}</span>
                    </span>
                  ) : null}
                  {r.hasFastestLap ? (
                    <Timer className="tower-row__fl" role="img" aria-label="Fastest lap" />
                  ) : null}
                  {r.status === 'finished' && !single ? (
                    <FlagCheckered className="tower-row__flag" role="img" aria-label="Finished" />
                  ) : null}
                  {gap}
                </span>
              </button>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
