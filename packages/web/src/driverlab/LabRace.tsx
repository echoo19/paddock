/**
 * A scored race (SPEC "The driver lab", The lab bundle): the race replay on the pixel stage with the
 * network panel of "The driver" beside it (src/showcase/drive/DrivePanel.tsx), and the standard
 * driver's car of the same race laid over it as a ghost: translucent, labelled, never in the tower,
 * and it touched nothing (it ran in its own race). A hash with `?at=` opens it paused there, for a
 * poster frame.
 */
import { useCallback, useMemo, useRef } from 'react';
import { ArrowLeft } from '@phosphor-icons/react';
import type { Replay } from '@gt3/shared';
import { ErrorState } from '../components/ui';
import { RaceStage } from '../race/RaceStage';
import { DrivePanel, type DrivePanelHandle } from '../showcase/drive/DrivePanel';
import { usePhone } from '../showcase/analysis/parts';
import { useAsync } from '../showcase/useAsync';
import { useStageFit } from '../showcase/fit';
import { EntryTag, entryOf } from '../showcase/entry';
import {
  carIndex,
  ghostGapText,
  rowKey,
  withGhost,
  type LabSource,
  type ShowcaseLab,
  type ShowcaseLabReplay,
  type ShowcaseLabRow,
} from './data';
import { labHref } from './route';
import { designName, fieldText, keptRaceText, REFERENCE_NAME, trackName } from './text';

export function LabRace({
  index,
  row,
  race,
  source,
  at,
}: {
  index: ShowcaseLab;
  row: ShowcaseLabRow;
  race: ShowcaseLabReplay;
  source: LabSource;
  at: number | undefined;
}) {
  const both = useAsync(
    () =>
      Promise.all([
        source.replay(race.run_id, race.file),
        source.replay(race.ghost_run_id, race.ghost_file),
      ]),
    [race.run_id],
    () => {
      const a = source.peek(`replay/${race.run_id}`) as Replay | undefined;
      const b = source.peek(`replay/${race.ghost_run_id}`) as Replay | undefined;
      return a && b ? ([a, b] as [Replay, Replay]) : undefined;
    },
  );
  const loaded = both.status === 'ok' ? both.data : null;
  // One replay object for the life of the data: a new one would restart the race.
  const merged = useMemo(() => {
    if (!loaded) return null;
    try {
      const car = carIndex(loaded[0], race.car_id, 'The scored race');
      const ghostCar = carIndex(loaded[1], race.ghost_car_id, 'The ghost race');
      // The network's car is named for what it is, so the tower and its label read NET.
      const race0 = {
        ...loaded[0],
        cars: loaded[0].cars.map((c, i) => (i === car ? { ...c, name: 'Network' } : c)),
      };
      return { replay: withGhost(race0, loaded[1], ghostCar), car, error: null };
    } catch (e) {
      return { replay: null, car: 0, error: e instanceof Error ? e : new Error(String(e)) };
    }
  }, [loaded, race.car_id, race.ghost_car_id]);
  const panel = useRef<DrivePanelHandle>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  useStageFit(stageRef);
  const phone = usePhone();
  const ghostCar = merged?.replay ? merged.replay.cars.length - 1 : null;
  // The distance to the ghost follows the stage's clock as the panel does: set in place, no render.
  const live = useRef<HTMLSpanElement>(null);
  const last = useRef('');
  const onTime = useCallback(
    (t: number) => {
      panel.current?.update(t);
      const el = live.current;
      if (!el || !merged?.replay || ghostCar === null) return;
      const text = ghostGapText(merged.replay, merged.car, ghostCar, t);
      if (text !== last.current) {
        last.current = text;
        el.textContent = text;
      }
    },
    [merged, ghostCar],
  );
  return (
    <section className="lr" aria-labelledby="lr-h" data-testid="lab-race" data-run={race.run_id}>
      <header className="lr-head">
        <a
          className="btn btn--ghost lr-head__back"
          href={labHref({ view: 'entry', lab: rowKey(row) })}
          data-testid="lab-race-back"
        >
          <ArrowLeft aria-hidden="true" />
          Dashboard
        </a>
        <h1 className="lr-head__title" id="lr-h">
          {trackName(index, race.track_id)}, {designName(race.design_id)}
        </h1>
        <p className="lr-head__facts" data-testid="lab-race-facts">
          {row.kind === 'reference' ? (
            <span className="lb-ref__name">{REFERENCE_NAME}</span>
          ) : (
            <EntryTag entry={entryOf(row.model ?? '', row.harness)} compact />
          )}
          <span>
            {index.race_laps} laps from the back behind {fieldText(index)}
            {loaded ? `, seed ${loaded[0].seed}` : ''}
          </span>
          <span className="lr-head__final" data-testid="lab-race-outcome">
            <span className="lr-head__k">Final result</span>
            {keptRaceText(race)}
            {race.standard.status === 'finished'
              ? race.network.status === 'finished'
                ? ''
                : '; the standard driver finished'
              : race.network.status === 'finished'
                ? '; the standard driver retired'
                : '; the standard driver retired too'}
          </span>
        </p>
      </header>
      <div className="lr-grid">
        <div className="lr-stage" ref={stageRef}>
          {merged?.replay && ghostCar !== null ? (
            <RaceStage
              // A new moment from the hash opens the race there afresh, paused.
              key={at ?? 'live'}
              replay={merged.replay}
              variant="compact"
              autoplay={at === undefined}
              {...(at !== undefined ? { initialTime: at } : {})}
              testHooks
              keyboard
              title="Scored race"
              titleDetail={`${index.race_laps} laps`}
              hideTower={phone}
              initialMode={{ kind: 'car', car: merged.car }}
              raceGhost={{ car: ghostCar, label: 'STD' }}
              onTime={onTime}
            />
          ) : both.status === 'error' || merged?.error ? (
            <ErrorState
              title="The race did not load"
              error={both.status === 'error' ? both.error : merged!.error!}
              onRetry={both.retry}
            />
          ) : (
            <div className="dv-wait" role="status" data-testid="loading-state">
              <span className="visually-hidden">Loading the race</span>
            </div>
          )}
          <div className="lr-ghost">
            <span className="lr-ghost__swatch" aria-hidden="true" />
            <p className="lr-ghost__text">
              <span className="lr-ghost__live" ref={live} data-testid="lab-ghost-gap" />
              <span data-testid="lab-ghost-note">
                The pale car labelled STD ghost is the standard driver in the same car, from the
                same race run again with it at the wheel. It is drawn over this race and took no
                part in it.
              </span>
            </p>
          </div>
        </div>
        {merged?.replay ? (
          <DrivePanel
            ref={panel}
            replay={merged.replay}
            calls={[]}
            held="Every scored race holds balanced from the start: the network drives, nobody calls."
          />
        ) : (
          <div className="dv-panel dv-panel--wait" aria-hidden="true" />
        )}
      </div>
    </section>
  );
}
