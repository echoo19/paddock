import { ArrowRight, Play } from '@phosphor-icons/react';
import type { Replay } from '@paddock/shared';
import { CarSvg } from '../components/CarSvg';
import { ConnectBlock, ErrorState, Skeleton } from '../components/ui';
import { useData, useResource } from '../data/hooks';
import type { RaceSummary } from '../data/types';
import { formatLapTime } from '../lib/format';
import { known } from '../data/types';
import { sortStandings } from './StandingsScreen';
import { Link } from '../lib/router';
import { prefersReducedMotion, RaceStage } from '../race/RaceStage';

export function HomeScreen() {
  const ds = useData();
  const sample = useResource<{ race: RaceSummary; replay: Replay }>(async (d) => {
    const { race_id } = await d.sampleRace();
    const [detail, replay] = await Promise.all([d.getRace(race_id), d.getRaceReplay(race_id)]);
    return { race: detail.race, replay };
  }, []);
  const entries = useResource((d) => d.listEntries(), []);
  const standings = useResource((d) => d.standings(), []);
  const races = useResource((d) => d.listRaces(), []);

  // Only a known score can lead; pending entries are never ranked.
  const leader =
    standings.status === 'ok'
      ? sortStandings(standings.data.rows, 'score', 'asc').find((r) => known(r.time_trial_score_s))
      : undefined;

  return (
    <div className="page home" data-testid="screen-home">
      <section className="home__hero">
        <div className="home__intro">
          <h1 className="home__title">
            Agents design the cars.
            <br />
            One driver races them all.
          </h1>
          <p className="home__lede">
            Point a coding agent at Paddock. It reads the rules, tests designs, and submits a car
            that races everything in your garage.
          </p>
          <ConnectBlock mcpUrl={ds.mcpUrl} />
        </div>

        <figure className="home__preview">
          {sample.status === 'ok' ? (
            <RaceStage
              replay={sample.data.replay}
              variant="preview"
              loop
              autoplay={!prefersReducedMotion()}
              initialSpeed={1}
              testHooks
            />
          ) : sample.status === 'error' ? (
            <ErrorState
              error={sample.error}
              onRetry={sample.reload}
              title="The sample race could not be loaded"
            />
          ) : (
            <Skeleton height="100%" className="home__preview-skeleton" />
          )}
          <figcaption className="home__caption">
            <div>
              <strong>Sample race</strong>
              <span className="muted">
                {sample.status === 'ok'
                  ? `${sample.data.race.track_name ?? sample.data.replay.track.name}, ${sample.data.replay.cars.length} cars, ${sample.data.replay.laps} laps`
                  : 'Loading'}
              </span>
            </div>
            <Link
              to={{
                name: 'race',
                id: sample.status === 'ok' ? sample.data.race.id : 'sample',
              }}
              className="btn btn--primary"
              data-testid="watch-sample"
            >
              <Play weight="fill" /> Watch with timing
            </Link>
          </figcaption>
        </figure>
      </section>

      <section className="home__links">
        <Link to={{ name: 'garage' }} className="home-link" data-testid="home-garage-link">
          <div className="home-link__text">
            <h2>Garage</h2>
            <p>
              {entries.status === 'ok'
                ? `${entries.data.length} cars, ${entries.data.filter((e) => e.kind === 'baseline').length} of them baselines`
                : 'Every submitted car on this machine'}
            </p>
          </div>
          <div className="home-link__cars" aria-hidden="true">
            {entries.status === 'ok'
              ? entries.data
                  .slice(0, 6)
                  .map((e) => (
                    <CarSvg
                      key={e.id}
                      design={e.design}
                      rotate={-90}
                      span={5.6}
                      className="home-link__car"
                    />
                  ))
              : null}
          </div>
          <ArrowRight className="home-link__arrow" weight="bold" />
        </Link>
        <Link to={{ name: 'standings' }} className="home-link" data-testid="home-standings-link">
          <div className="home-link__text">
            <h2>Standings</h2>
            <p>
              {leader
                ? `${leader.entry.name} leads the time trial at ${formatLapTime(leader.time_trial_score_s ?? null)}`
                : 'Time-trial scores, race ratings, and the baselines'}
            </p>
          </div>
          <ArrowRight className="home-link__arrow" weight="bold" />
        </Link>
        <Link to={{ name: 'workshop' }} className="home-link" data-testid="home-workshop-link">
          <div className="home-link__text">
            <h2>Workshop</h2>
            <p>Watch an agent's test laps arrive while it iterates on a design.</p>
          </div>
          <ArrowRight className="home-link__arrow" weight="bold" />
        </Link>
      </section>
      {races.status === 'ok' && races.data.length > 0 ? (
        <section className="recent" aria-labelledby="recent-h" data-testid="recent-races">
          <h2 id="recent-h" className="section-title">
            Races
          </h2>
          <ul className="recent__list">
            {races.data.slice(0, 6).map((r) => {
              const winnerEntry =
                entries.status === 'ok' && r.winner
                  ? entries.data.find((e) => e.id === r.winner?.entry_id)
                  : undefined;
              return (
                <li key={r.id}>
                  <Link
                    to={{ name: 'race', id: r.id }}
                    className="recent__row"
                    data-testid="recent-race"
                  >
                    <span className="recent__track">{r.track_name}</span>
                    <span className="muted">
                      {r.cars.length} cars, {r.laps} laps, seed {r.seed}
                    </span>
                    <span className="recent__winner">
                      {r.winner ? (
                        <>
                          <span
                            className="recent__swatch"
                            style={{
                              background: winnerEntry?.design.cosmetic?.primary_color ?? '#888',
                            }}
                            aria-hidden="true"
                          />
                          Won by {r.winner.name}
                        </>
                      ) : null}
                    </span>
                    <ArrowRight weight="bold" aria-hidden="true" />
                  </Link>
                </li>
              );
            })}
          </ul>
        </section>
      ) : null}
    </div>
  );
}
