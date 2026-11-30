/**
 * A team's drive (SPEC "The driver"): the driven race on the pixel stage, the network beside the
 * car as it drives and the radio calls as they took effect, then the figures of the three runs on
 * one field and seed (driven, the network alone, the standard driver) and of the radio. The drive's
 * record is public: nothing here waits for a reveal. Its replay loads only when the drive is opened.
 */
import { useCallback, useRef } from 'react';
import { useStageFit } from '../fit';
import { ErrorState } from '../../components/ui';
import { formatLapTime } from '../../lib/format';
import { RaceStage } from '../../race/RaceStage';
import type { ShowcaseSource, TeamDriving, TeamRow } from '../data';
import { useAsync } from '../useAsync';
import { usePhone } from '../analysis/parts';
import { DrivePanel, type DrivePanelHandle } from './DrivePanel';
import { decodeTrace } from './trace';
import { EntryTag, type Entry } from '../entry';
import { DashShell } from '../../dash/DashShell';
import { Kpi, KpiRow } from '../../dash/Kpi';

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
  const runs = driving.runs;
  return (
    <DashShell back={{ href: teamHref, label: 'Back', testid: 'drive-back' }} testid="drive-dash">
      <section className="dv td" aria-labelledby="drive-h" data-testid="drive-view">
        <header className="td-head">
          <h1 className="td-title" id="drive-h">
            <EntryTag entry={entry} />
          </h1>
          <span className="td-meta" data-testid="drive-facts">
            <span className="td-meta__team">{row.name}</span>
            {race ? (
              <span>
                {trackName(race.track_id)}, {race.laps} laps
              </span>
            ) : null}
          </span>
        </header>
        {driving.state !== 'finished' || !runs ? (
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
                    look="minimal"
                    autoplay
                    testHooks
                    keyboard
                    hideTower={phone}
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
            <DriveFigures driving={driving} runs={runs} />
          </>
        )}
      </section>
    </DashShell>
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

const signedS = (v: number) => `${v > 0 ? '+' : v < 0 ? '\u2212' : ''}${Math.abs(v).toFixed(3)} s`;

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
  const one = `One car on one seed: what this drive's radio added on this car and seed, not a property of ${driving.model}`;
  return (
    <div className="dv-figs" data-testid="drive-figures">
      <KpiRow testid="drive-kpis">
        <Kpi
          label="Driven"
          def="The driven race's total time: the network and its radio"
          value={formatLapTime(runs.driven.total_time_s)}
          sub={runs.driven.status === 'finished' ? `P${runs.driven.position}` : 'Retired'}
        />
        <Kpi
          label="Vs network"
          def={`Driven against the network alone on the same field. ${one}`}
          value={signedS(vsNet).replace(/ s$/, '')}
          unit="s"
          testid="drive-vs-network"
        />
        <Kpi
          label="Vs standard"
          def={`Driven against the standard driver on the same field. ${one}`}
          value={signedS(vsStd).replace(/ s$/, '')}
          unit="s"
          testid="drive-vs-standard"
        />
        {fig ? (
          <Kpi
            label="Radio"
            def="Calls the driver made on the radio, and the latency from the race status each followed"
            value={String(fig.calls)}
            unit={fig.calls === 1 ? 'call' : 'calls'}
            sub={`${fig.calls_per_lap === null ? '' : `${fig.calls_per_lap.toFixed(1)} a lap, `}median ${s(fig.latency_s.median_s)}`}
            testid="drive-radio"
          />
        ) : null}
      </KpiRow>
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
    </div>
  );
}
