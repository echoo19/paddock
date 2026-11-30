/**
 * A scored race full size (SPEC "The driver lab", The lab bundle): the racing panel with the
 * scrubber, the network's car against the standard driver's ghost of the same race (translucent,
 * labelled, never in the tower: it ran in its own race and touched nothing), and the instinct
 * beside it. Its only chrome is the way back to the dashboard. A hash with `?at=` opens it paused
 * there, for a poster frame.
 */
import { DashShell } from '../dash/DashShell';
import { Label } from '../dash/Term';
import { EntryTag, entryOf } from '../showcase/entry';
import {
  rowKey,
  type LabSource,
  type ShowcaseLab,
  type ShowcaseLabReplay,
  type ShowcaseLabRow,
} from './data';
import { RefMark } from './LabEntry';
import { RacePanel } from './RacePanel';
import { labHref } from './route';
import { designName, labCarColor, raceFigures, trackName } from './text';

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
  const f = raceFigures(race);
  return (
    <DashShell
      back={{
        href: labHref({ view: 'entry', lab: rowKey(row) }),
        label: 'Dashboard',
        testid: 'lab-race-back',
      }}
      testid="lab-race-dash"
      className="le-dash le-dash--race"
    >
      <section
        className="lr"
        aria-label="Scored race"
        data-testid="lab-race"
        data-run={race.run_id}
      >
        <RacePanel
          source={source}
          race={race}
          mode="full"
          color={labCarColor(index, row)}
          at={at}
          side={
            <div className="le-head" data-testid="lab-race-facts">
              <div className="le-id">
                {row.kind === 'reference' ? (
                  <span className="le-id__ref">
                    <RefMark />
                    Committed instinct
                  </span>
                ) : (
                  <EntryTag
                    entry={entryOf(row.model ?? '', row.harness)}
                    className="le-id__entry"
                  />
                )}
              </div>
              <span className="le-race">
                {trackName(index, race.track_id)}
                <span className="le-race__d">
                  {designName(race.design_id)}, {index.race_laps} laps
                </span>
              </span>
              <div className="le-result" data-testid="lab-race-outcome">
                <span className="le-facts__k">
                  <Label def="Where each car finished, apart from the tower’s running order while it plays. The ghost’s is from its own race.">
                    Final result
                  </Label>
                </span>
                <dl className="le-facts">
                  <div>
                    <dt>Network</dt>
                    <dd>{f.network}</dd>
                  </div>
                  <div>
                    <dt>Standard driver</dt>
                    <dd>{f.standard}</dd>
                  </div>
                  {f.gap ? (
                    <div>
                      <dt>Gap</dt>
                      <dd>{f.gap}</dd>
                    </div>
                  ) : null}
                </dl>
              </div>
            </div>
          }
        />
      </section>
    </DashShell>
  );
}
