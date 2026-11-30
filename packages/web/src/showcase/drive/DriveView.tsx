/**
 * A team's drive (SPEC "The driver"): the driven race on the pixel stage, the network beside the
 * car as it drives and the radio calls as they took effect, then the figures of the three runs on
 * one field and seed (driven, the network alone, the standard driver) and of the radio. The drive's
 * record is public: nothing here waits for a reveal. Its replay loads only when the drive is opened.
 */
import { useCallback, useRef } from 'react';
import { useStageFit } from '../fit';
import { ArrowLeft } from '@phosphor-icons/react';
import { ErrorState } from '../../components/ui';
import { liveryBar } from '../../lib/livery';
import { formatLapTime } from '../../lib/format';
import { RaceStage } from '../../race/RaceStage';
import type { ShowcaseSource, TeamDriving, TeamRow } from '../data';
import { useAsync } from '../useAsync';
import { usePhone } from '../analysis/parts';
import { DrivePanel, type DrivePanelHandle } from './DrivePanel';
import { decodeTrace } from './trace';
import { EntryTag, type Entry } from '../entry';

type Runs = NonNullable<TeamDriving['runs']>;
type Run = Runs['driven'];

const STATE: Record<TeamDriving['state'], string> = {
  waiting: 'The driver has not joined.',
  joined: 'The driver joined and has not started the race.',
  racing: 'The race is running.',
  finished: 'Finished.',
  not_driven: 'Not driven: the deadline passed without a race being started.',
};

export function DriveView({
  row,
  entry,
  driving,
  source,
  teamHref,
  trackName,
}: {
  row: TeamRow;
  entry: Entry;
  driving: TeamDriving;
  source: ShowcaseSource;
  teamHref: string;
  trackName: (id: string) => string;
}) {
  const file = driving.replay;
  const replay = useAsync(
    () =>
      file ? source.replay(file.run_id, file.file) : Promise.reject(new Error('No drive replay')),
    [file?.run_id],
  );
  const panel = useRef<DrivePanelHandle>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  useStageFit(stageRef);
  // On a phone the tower would cover the car; the table under the race gives the places.
  const phone = usePhone();
  const onTime = useCallback((t: number) => panel.current?.update(t), []);
  const race = driving.race;
  const calls = driving.radio?.calls ?? [];
  const car = replay.status === 'ok' ? (decodeTrace(replay.data)?.car ?? null) : null;
  return (
    <section className="dv" aria-labelledby="drive-h" data-testid="drive-view">
      <header className="dv-head">
        <a className="btn btn--ghost sc-team__back" href={teamHref} data-testid="drive-back">
          <ArrowLeft aria-hidden="true" />
          {row.name}&rsquo;s build
        </a>
        <h2 className="dv-head__title" id="drive-h">
          <span className="sc-team__livery" style={liveryBar(row.primary_color)} />
          The drive
        </h2>
        <p className="dv-head__facts" data-testid="drive-facts">
          {row.name} {row.number}&rsquo;s signed-off car, driven by{' '}
          <EntryTag entry={entry} compact />
          {race
            ? `, against the three reference cars on ${trackName(race.track_id)}, ${race.laps} laps from the back of the grid, seed ${race.seed}`
            : ''}
        </p>
      </header>
      {driving.state !== 'finished' || !driving.runs ? (
        <p className="dv-state" data-testid="drive-state">
          {STATE[driving.state]}
        </p>
      ) : (
        <>
          <div className="dv-grid">
            <div className="dv-stage" ref={stageRef}>
              {replay.status === 'ok' ? (
                <RaceStage
                  replay={replay.data}
                  variant="compact"
                  autoplay
                  testHooks
                  keyboard
                  title="Drive"
                  hideTower={phone}
                  titleDetail={`${race?.laps ?? ''} laps`}
                  {...(car !== null ? { initialMode: { kind: 'car' as const, car } } : {})}
                  onTime={onTime}
                />
              ) : replay.status === 'error' ? (
                <ErrorState
                  title="Drive did not load"
                  error={replay.error}
                  onRetry={replay.retry}
                />
              ) : (
                <div className="dv-wait" role="status" data-testid="loading-state">
                  <span className="visually-hidden">Loading the drive</span>
                </div>
              )}
            </div>
            {replay.status === 'ok' ? (
              <DrivePanel ref={panel} replay={replay.data} calls={calls} />
            ) : (
              <div className="dv-panel dv-panel--wait" aria-hidden="true" />
            )}
          </div>
          <DriveFigures driving={driving} runs={driving.runs} />
        </>
      )}
    </section>
  );
}

const crashText = (c: Run['crashes']): string => {
  const parts = (
    [
      ['contact', 'contact', 'contacts'],
      ['spin', 'spin', 'spins'],
      ['off_track', 'off-track excursion', 'off-track excursions'],
      ['penalty', 'penalty', 'penalties'],
      ['retired', 'retirement', 'retirements'],
    ] as const
  )
    .filter(([k]) => c[k] > 0)
    .map(([k, one, many]) => `${c[k]} ${c[k] === 1 ? one : many}`);
  return parts.length ? parts.join(', ') : 'None';
};

const signedS = (v: number) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v).toFixed(3)} s`;

/** The figures of the three runs and of the radio: one car on one seed, not a property of a model. */
export function DriveFigures({ driving, runs }: { driving: TeamDriving; runs: Runs }) {
  const cols = [
    { key: 'driven', name: 'Driven', sub: 'instinct and radio', r: runs.driven },
    { key: 'network', name: 'Network alone', sub: 'no radio', r: runs.network },
    { key: 'standard', name: 'Standard driver', sub: 'the reference', r: runs.standard },
  ] as const;
  const fig = driving.radio?.figures ?? null;
  const vsNet = runs.driven.total_time_s - runs.network.total_time_s;
  const vsStd = runs.driven.total_time_s - runs.standard.total_time_s;
  const s = (v: number | null) => (v === null ? 'n/a' : `${v.toFixed(1)} s`);
  return (
    <div className="dv-figs" data-testid="drive-figures">
      <p className="dv-figs__lead" data-testid="drive-lead">
        One car on one seed. Driven against the network alone, <strong>{signedS(vsNet)}</strong>;
        against the standard driver, <strong>{signedS(vsStd)}</strong>. That is what this
        drive&rsquo;s radio added on this car and seed, not a property of {driving.model}.
      </p>
      <table className="dv-table" data-testid="drive-runs">
        <thead>
          <tr>
            <th scope="col">
              <span className="visually-hidden">Figure</span>
            </th>
            {cols.map((c) => (
              <th key={c.key} scope="col" data-run={c.key}>
                {c.name}
                <span className="dv-sub">{c.sub}</span>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          <tr className="dv-row--lead">
            <th scope="row">Total</th>
            {cols.map((c) => (
              <td key={c.key}>{formatLapTime(c.r.total_time_s)}</td>
            ))}
          </tr>
          <tr>
            <th scope="row">Place</th>
            {cols.map((c) => (
              <td key={c.key}>{c.r.status === 'finished' ? `P${c.r.position}` : 'Retired'}</td>
            ))}
          </tr>
          <tr>
            <th scope="row">Laps</th>
            {cols.map((c) => (
              <td key={c.key} title={c.r.laps_s.map((l) => formatLapTime(l)).join(', ')}>
                best {formatLapTime(c.r.best_lap_s)} of {c.r.laps_s.length}
              </td>
            ))}
          </tr>
          <tr>
            <th scope="row">Crashes</th>
            {cols.map((c) => (
              <td key={c.key}>{crashText(c.r.crashes)}</td>
            ))}
          </tr>
          <tr>
            <th scope="row">Tire wear</th>
            {cols.map((c) => (
              <td key={c.key}>
                {c.r.tire_wear_pct.front.toFixed(1)}% front, {c.r.tire_wear_pct.rear.toFixed(1)}%
                rear
              </td>
            ))}
          </tr>
        </tbody>
      </table>
      {fig ? (
        <p className="dv-radio-line" data-testid="drive-radio">
          Radio: {fig.calls} {fig.calls === 1 ? 'call' : 'calls'}
          {fig.calls_per_lap === null ? '' : `, ${fig.calls_per_lap.toFixed(1)} a lap`}. Latency
          from the race status it followed: median {s(fig.latency_s.median_s)}, 90th percentile{' '}
          {s(fig.latency_s.p90_s)}, longest {s(fig.latency_s.longest_s)}, over {fig.latency_s.n}.
          Simulated lag meanwhile: median {s(fig.lag_s.median_s)}, longest {s(fig.lag_s.longest_s)}.
        </p>
      ) : null}
    </div>
  );
}
