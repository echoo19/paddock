import { escapeUnsafe } from '@gt3/shared';
import { ArrowRight, CaretRight, Play } from '@phosphor-icons/react';
import type { Replay } from '@gt3/shared';
import { ConnectBlock } from '../components/ConnectBlock';
import { ErrorState, Skeleton } from '../components/ui';
import { useResource } from '../data/hooks';
import { LOADS } from '../data/prefetch';
import type { RaceSummary } from '../data/types';
import { formatLapTime } from '../lib/format';
import { known } from '../data/types';
import { sortStandings } from './StandingsScreen';
import { Link } from '../lib/router';
import { liveryBar } from '../lib/livery';
import { NEUTRAL_LIVERY } from '../lib/palette';
import { prefersReducedMotion, RaceStage } from '../race/RaceStage';

/** `live`: the number of live agent sessions, which the shell already tracks. */
export function HomeScreen({ live = 0 }: { live?: number }) {
  const sample = useResource<{ race: RaceSummary; replay: Replay }>(async (d) => {
    const { race_id } = await d.sampleRace();
    const [detail, replay] = await Promise.all([d.getRace(race_id), d.getRaceReplay(race_id)]);
    return { race: detail.race, replay };
  }, []);
  const entries = useResource(LOADS.allEntries.load, [], LOADS.allEntries.key);
  const standings = useResource(LOADS.standings.load, [], LOADS.standings.key);
  const races = useResource(LOADS.races.load, [], LOADS.races.key);

  // Only a known score can lead; pending entries are never ranked.
  const leader =
    standings.status === 'ok'
      ? sortStandings(standings.data.rows, 'score', 'asc').find((r) => known(r.time_trial_score_s))
      : undefined;

  const baselines =
    entries.status === 'ok' ? entries.data.filter((e) => e.kind === 'baseline') : [];

  return (
    <div className="page page--home" data-testid="screen-home">
      <section className="home">
        <div className="home__intro">
          <h1 className="home__line">Agents design the cars. One driver races them all.</h1>
          <ConnectBlock />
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
              title="Sample race did not load"
            />
          ) : (
            <Skeleton height="100%" className="home__preview-skeleton" />
          )}
          <figcaption className="home__caption">
            <div className="home__race">
              <span className="home__race-title">Sample race</span>
              {sample.status === 'ok' ? (
                <span className="facts">
                  <span>{sample.data.race.track_name ?? sample.data.replay.track.name}</span>
                  <span>{sample.data.replay.cars.length} cars</span>
                  <span>{sample.data.replay.laps} laps</span>
                </span>
              ) : null}
            </div>
            <Link
              to={{
                name: 'race',
                id: sample.status === 'ok' ? sample.data.race.id : 'sample',
              }}
              className="btn btn--primary"
              data-testid="watch-sample"
            >
              <Play weight="fill" aria-hidden="true" /> Watch race
            </Link>
          </figcaption>
        </figure>
      </section>

      <nav className="places" aria-label="Places">
        <Link to={{ name: 'garage' }} className="place" data-testid="home-garage-link">
          <span className="place__name">Garage</span>
          {entries.status === 'ok' ? (
            <span className="facts">
              <span>
                <b>{entries.data.length}</b> cars
              </span>
              <span>
                <b>{baselines.length}</b> {baselines.length === 1 ? 'baseline' : 'baselines'}
              </span>
            </span>
          ) : null}
          <ArrowRight className="place__go" aria-hidden="true" />
        </Link>
        <Link to={{ name: 'standings' }} className="place" data-testid="home-standings-link">
          <span className="place__name">Standings</span>
          {leader ? (
            <span className="facts">
              <span>Leader</span>
              <span>
                <b>{escapeUnsafe(leader.entry.name)}</b>
              </span>
              <span>
                <b>{formatLapTime(leader.time_trial_score_s ?? null)}</b>
              </span>
            </span>
          ) : null}
          <ArrowRight className="place__go" aria-hidden="true" />
        </Link>
        <Link to={{ name: 'workshop' }} className="place" data-testid="home-workshop-link">
          <span className="place__name">Workshop</span>
          {live > 0 ? (
            <span className="facts">
              <span className="place__live">
                <span className="status__dot" aria-hidden="true" />
                <b>{live}</b> live
              </span>
            </span>
          ) : null}
          <ArrowRight className="place__go" aria-hidden="true" />
        </Link>
      </nav>

      {races.status === 'ok' && races.data.length > 0 ? (
        <section className="section" aria-labelledby="recent-h" data-testid="recent-races">
          <h2 id="recent-h" className="section-title">
            Races
          </h2>
          <div className="panel panel--flush">
            <div className="races__row races__row--head" aria-hidden="true">
              <span>Track</span>
              <span className="num">Cars</span>
              <span className="num">Laps</span>
              <span className="num">Seed</span>
              <span>Winner</span>
              <span />
            </div>
            <ul className="races">
              {races.data.slice(0, 6).map((r) => {
                const winnerEntry =
                  entries.status === 'ok' && r.winner
                    ? entries.data.find((e) => e.id === r.winner?.entry_id)
                    : undefined;
                return (
                  <li key={r.id}>
                    <Link
                      to={{ name: 'race', id: r.id }}
                      className="races__row"
                      data-testid="recent-race"
                    >
                      <span className="races__track">{r.track_name}</span>
                      <span className="num">{r.cars.length}</span>
                      <span className="num">{r.laps}</span>
                      <span className="num">{r.seed}</span>
                      <span className="races__winner">
                        {r.winner ? (
                          <>
                            <span
                              className="livery"
                              style={liveryBar(
                                winnerEntry?.design.cosmetic?.primary_color ?? NEUTRAL_LIVERY,
                              )}
                              aria-hidden="true"
                            />
                            {r.winner.name}
                          </>
                        ) : (
                          <span className="races__none">No winner</span>
                        )}
                      </span>
                      <CaretRight className="races__go" aria-hidden="true" />
                    </Link>
                  </li>
                );
              })}
            </ul>
          </div>
        </section>
      ) : null}
    </div>
  );
}
