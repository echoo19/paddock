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
import { withGhost, type LabSource } from './data';
import { labHref } from './route';
import { signedPct } from './text';
import type { LabDoc, LabIndex, LabRow, ScoredRace } from './types';

export function LabRace({
  index,
  row,
  doc,
  race,
  source,
  at,
}: {
  index: LabIndex;
  row: LabRow;
  doc: LabDoc;
  race: ScoredRace;
  source: LabSource;
  at: number | undefined;
}) {
  const both = useAsync(
    () => Promise.all([source.replay(race.run_id, race.file), source.replay(race.ghost.run_id, race.ghost.file)]),
    [race.run_id],
    () => {
      const a = source.peek(`replay/${race.run_id}`) as Replay | undefined;
      const b = source.peek(`replay/${race.ghost.run_id}`) as Replay | undefined;
      return a && b ? ([a, b] as [Replay, Replay]) : undefined;
    },
  );
  const loaded = both.status === 'ok' ? both.data : null;
  // One replay object for the life of the data: a new one would restart the race.
  const merged = useMemo(() => {
    if (!loaded) return null;
    try {
      // The network's car is named for what it is, so the tower and its label read NET.
      const race0 = {
        ...loaded[0],
        cars: loaded[0].cars.map((c, i) => (i === race.car ? { ...c, name: 'Network' } : c)),
      };
      return { replay: withGhost(race0, loaded[1], race.ghost.car), error: null };
    } catch (e) {
      return { replay: null, error: e instanceof Error ? e : new Error(String(e)) };
    }
  }, [loaded, race.car, race.ghost.car]);
  const panel = useRef<DrivePanelHandle>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  useStageFit(stageRef);
  const onTime = useCallback((t: number) => panel.current?.update(t), []);
  const phone = usePhone();
  const track = index.scoring.tracks.find((t) => t.track_id === race.track_id);
  const design = index.scoring.designs.find((d) => d.design_id === race.design_id);
  const ghostCar = merged?.replay ? merged.replay.cars.length - 1 : null;
  return (
    <section className="lr" aria-labelledby="lr-h" data-testid="lab-race" data-run={race.run_id}>
      <header className="lr-head">
        <a className="btn btn--ghost lr-head__back" href={labHref({ view: 'entry', lab: doc.lab_id })} data-testid="lab-race-back">
          <ArrowLeft aria-hidden="true" />
          Dashboard
        </a>
        <h1 className="lr-head__title" id="lr-h">
          {track?.name ?? race.track_id}, {design?.name ?? race.design_id}
        </h1>
        <p className="lr-head__facts" data-testid="lab-race-facts">
          <EntryTag entry={entryOf(row.model, row.harness)} compact />
          <span>
            {index.scoring.race_laps} laps from the back behind{' '}
            {index.scoring.field.map((f) => f.name).join(', ')}, seed {race.seed}
          </span>
          <span data-testid="lab-race-outcome">
            {race.finished ? `P${race.position}` : 'Retired'}
            {race.gap_pct !== null ? `, ${signedPct(race.gap_pct)} to the standard driver` : ''}
          </span>
        </p>
      </header>
      <div className="lr-grid">
        <div className="lr-stage" ref={stageRef}>
          {merged?.replay && ghostCar !== null ? (
            <RaceStage
              replay={merged.replay}
              variant="compact"
              autoplay={at === undefined}
              {...(at !== undefined ? { initialTime: at } : {})}
              testHooks
              keyboard
              title="Scored race"
              titleDetail={`${index.scoring.race_laps} laps`}
              hideTower={phone}
              initialMode={{ kind: 'car', car: race.car }}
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
          <p className="lr-ghost" data-testid="lab-ghost-note">
            <span className="lr-ghost__swatch" aria-hidden="true" />
            The pale car labelled STD ghost is the standard driver in the same car, from the same
            race run again with it at the wheel. It is drawn over this race and took no part in it.
          </p>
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
