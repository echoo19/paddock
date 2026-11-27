import { Flag, X } from '@phosphor-icons/react';
import { useState } from 'react';
import { usePresence } from '../lib/presence';
import type { RaceResult, Replay } from '@paddock/shared';
import { ErrorState } from '../components/ui';
import { useResource } from '../data/hooks';
import type { RaceSummary } from '../data/types';
import { formatLapTime, formatPenalty } from '../lib/format';
import { resultGapText } from '../race/tower';
import { liveryBar } from '../lib/livery';
import { Link } from '../lib/router';
import { NEUTRAL_LIVERY } from '../lib/palette';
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
  const results = usePresence<HTMLElement>(showResults);

  if (res.status === 'loading') {
    return (
      <div className="race-screen" data-testid="screen-race" data-state="loading">
        <div className="stage stage--full stage--placeholder" role="status" aria-live="polite">
          <div className="stage__loading visually-hidden">Loading the race replay</div>
        </div>
      </div>
    );
  }
  if (res.status === 'error') {
    return (
      <div className="page" data-testid="screen-race" data-state="error">
        <ErrorState error={res.error} onRetry={res.reload} title="Race did not load" />
      </div>
    );
  }
  const { race, result, replay } = res.data;
  const nameOf = (carId: string) => replay.cars.find((c) => c.car_id === carId)?.name ?? carId;
  const colorOf = (carId: string) =>
    replay.cars.find((c) => c.car_id === carId)?.design.cosmetic?.primary_color ?? NEUTRAL_LIVERY;
  const winnerLaps = result.classification[0]?.laps_completed ?? 0;
  // The penalty column appears only when a car was given one.
  const penalties = result.classification.some((r) => (r.penalty_s ?? 0) > 0);
  // The flag only falls when a car completes the distance; without it nobody won.
  const noWinner = result.classification[0]?.status !== 'finished';

  return (
    <div className="race-screen" data-testid="screen-race" data-state="ready">
      <RaceStage
        replay={replay}
        result={result}
        variant="full"
        testHooks
        keyboard
        title={race.track_name ?? replay.track.name}
        titleDetail={`${replay.laps} ${replay.laps === 1 ? 'lap' : 'laps'}`}
        onEnded={() => setShowResults(true)}
      />
      <button
        type="button"
        className="btn results-toggle"
        onClick={() => setShowResults((v) => !v)}
        aria-expanded={showResults}
        data-testid="results-toggle"
      >
        <Flag aria-hidden="true" /> {showResults ? 'Hide results' : 'Results'}
      </button>
      {results.mounted ? (
        <section
          className={`results${penalties ? ' results--penalties' : ''}`}
          data-testid="race-results"
          {...results.props}
          aria-label="Race results"
        >
          <header className="results__head">
            <h2 className="results__title">Classification</h2>
            <p className="facts">
              <span>{race.track_name ?? replay.track.name}</span>
              <span>
                <b>{result.laps}</b> laps
              </span>
              <span>
                Seed <b>{result.seed}</b>
              </span>
              {result.contact ? null : <span>Ghost cars</span>}
              {noWinner ? <span data-testid="no-winner">No finishers</span> : null}
            </p>
            <button
              type="button"
              className="icon-btn icon-btn--ghost"
              onClick={() => {
                setShowResults(false);
                // The dialog goes inert as it leaves; focus returns to its opener.
                document.querySelector<HTMLElement>('[data-testid="results-toggle"]')?.focus();
              }}
              aria-label="Close results"
              title="Close"
            >
              <X aria-hidden="true" />
            </button>
          </header>
          <div className="results__row results__row--head" aria-hidden="true">
            <span className="num">Pos</span>
            <span />
            <span>Car</span>
            <span className="num">Gap</span>
            <span className="num">Best lap</span>
            {penalties ? <span className="num">Penalty</span> : null}
            <span className="num">Grid</span>
          </div>
          <ol className="results__rows">
            {result.classification.map((row) => (
              <li
                key={row.car_id}
                className="results__row"
                data-testid="result-row"
                data-car-id={row.car_id}
              >
                <span className="results__pos num">{row.position}</span>
                <span
                  className="livery"
                  style={liveryBar(colorOf(row.car_id))}
                  aria-hidden="true"
                />
                <Link to={{ name: 'entry', id: row.car_id }} className="results__name">
                  {nameOf(row.car_id)}
                </Link>
                <span className="results__time num" data-testid="result-gap">
                  {resultGapText(row, winnerLaps)}
                </span>
                <span
                  className={`results__best num${result.fastest_lap?.car_id === row.car_id ? ' is-fastest' : ''}${row.best_lap_s === undefined ? ' is-none' : ''}`}
                  data-testid="result-best"
                >
                  {row.best_lap_s === undefined ? 'No lap' : formatLapTime(row.best_lap_s)}
                </span>
                {penalties ? (
                  <span className="results__pen num" data-testid="result-penalty">
                    {(row.penalty_s ?? 0) > 0 ? formatPenalty(row.penalty_s ?? 0) : ''}
                  </span>
                ) : null}
                <span className="results__grid num">
                  {row.grid_position - row.position > 0
                    ? `+${row.grid_position - row.position}`
                    : row.grid_position - row.position === 0
                      ? '='
                      : row.grid_position - row.position}
                </span>
              </li>
            ))}
          </ol>
          <p className="facts results__foot">
            <span>
              Result <code className="mono">{result.result_hash.slice(0, 12)}</code>
            </span>
            <span>
              Sim <b>{result.sim_version}</b>
            </span>
          </p>
        </section>
      ) : null}
    </div>
  );
}
