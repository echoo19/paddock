import { Flag, X } from '@phosphor-icons/react';
import { useState } from 'react';
import type { RaceResult, Replay } from '@paddock/shared';
import { ErrorState } from '../components/ui';
import { useResource } from '../data/hooks';
import type { RaceSummary } from '../data/types';
import { formatGapSeconds, formatLapTime, formatLaps } from '../lib/format';
import { Link } from '../lib/router';
import { RaceStage } from '../race/RaceStage';

interface Loaded {
  race: RaceSummary;
  result: RaceResult;
  replay: Replay;
}

export function RaceScreen({ id }: { id: string }) {
  const res = useResource<Loaded>(
    async (ds) => {
      const raceId = id === 'sample' || id === '' ? (await ds.sampleRace()).race_id : id;
      const [detail, replay] = await Promise.all([ds.getRace(raceId), ds.getRaceReplay(raceId)]);
      return { race: detail.race, result: detail.result, replay };
    },
    [id],
  );
  const [showResults, setShowResults] = useState(false);

  if (res.status === 'loading') {
    return (
      <div className="race-screen" data-testid="screen-race" data-state="loading">
        <div className="stage stage--full stage--placeholder" role="status" aria-live="polite">
          <div className="stage__loading">Loading the race replay</div>
        </div>
      </div>
    );
  }
  if (res.status === 'error') {
    return (
      <div className="page" data-testid="screen-race" data-state="error">
        <ErrorState error={res.error} onRetry={res.reload} title="This race could not be loaded" />
      </div>
    );
  }
  const { race, result, replay } = res.data;
  const nameOf = (carId: string) => replay.cars.find((c) => c.car_id === carId)?.name ?? carId;
  const colorOf = (carId: string) =>
    replay.cars.find((c) => c.car_id === carId)?.design.cosmetic?.primary_color ?? '#888';
  const winnerLaps = result.classification[0]?.laps_completed ?? 0;

  return (
    <div className="race-screen" data-testid="screen-race" data-state="ready">
      <RaceStage
        replay={replay}
        result={result}
        variant="full"
        testHooks
        keyboard
        title={`${race.track_name ?? replay.track.name} · ${replay.laps} laps`}
        onEnded={() => setShowResults(true)}
      />
      <button
        type="button"
        className="btn btn--sm results-toggle"
        onClick={() => setShowResults((v) => !v)}
        data-testid="results-toggle"
      >
        <Flag weight="fill" /> {showResults ? 'Hide results' : 'Results'}
      </button>
      {showResults ? (
        <section className="results" data-testid="race-results" aria-label="Race results">
          <header className="results__head">
            <div>
              <h2>Classification</h2>
              <p className="muted">
                {race.track_name ?? replay.track.name}, {result.laps} laps, seed {result.seed}
                {result.contact ? '' : ', ghost cars'}
              </p>
            </div>
            <button
              type="button"
              className="icon-btn"
              onClick={() => setShowResults(false)}
              aria-label="Close results"
            >
              <X weight="bold" />
            </button>
          </header>
          <ol className="results__rows">
            {result.classification.map((row) => (
              <li key={row.car_id} className="results__row">
                <span className="results__pos">{row.position}</span>
                <span
                  className="results__swatch"
                  style={{ background: colorOf(row.car_id) }}
                  aria-hidden="true"
                />
                <Link to={{ name: 'entry', id: row.car_id }} className="results__name">
                  {nameOf(row.car_id)}
                </Link>
                <span className="results__time">
                  {row.status === 'dnf'
                    ? 'DNF'
                    : row.position === 1
                      ? formatLapTime(row.total_time_s)
                      : row.gap_s !== undefined
                        ? formatGapSeconds(row.gap_s)
                        : formatLaps(winnerLaps - row.laps_completed)}
                </span>
                <span
                  className={`results__best${result.fastest_lap?.car_id === row.car_id ? ' is-fastest' : ''}`}
                >
                  {formatLapTime(row.best_lap_s)}
                </span>
                <span className="results__grid muted">
                  {row.grid_position - row.position > 0
                    ? `+${row.grid_position - row.position}`
                    : row.grid_position - row.position === 0
                      ? '='
                      : row.grid_position - row.position}
                </span>
              </li>
            ))}
          </ol>
          <p className="results__foot muted">
            Result hash <code className="mono">{result.result_hash.slice(0, 12)}</code>, sim{' '}
            {result.sim_version}
          </p>
        </section>
      ) : null}
    </div>
  );
}
