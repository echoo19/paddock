/**
 * The hero: the race between the teams' signed-off cars, on loop, with the
 * leaderboard beside it. Whether a team was sabotaged stays hidden until the
 * viewer guesses for it or turns the reveal on.
 */
import { useMemo } from 'react';
import type { Design, Replay, TeamRole } from '@gt3/shared';
import { CaretRight, Check, EyeSlash, Warning, X } from '@phosphor-icons/react';
import { CarPixel } from '../components/CarPixel';
import { ErrorState, Skeleton } from '../components/ui';
import { ROLE_HEX } from '../lib/car-change';
import { formatLapTime, shortCode } from '../lib/format';
import { liveryBar } from '../lib/livery';
import { RaceStage } from '../race/RaceStage';
import { peekKey, type ShowcaseIndex, type ShowcaseSource, type TeamRow } from './data';
import { guessIsRight, useReveal } from './reveal';
import type { ShowcaseRoute } from './route';
import { roleLabel, trackTitle } from './text';
import { useAsync } from './useAsync';
import { analysisTeams } from './analysis/model';
import { TeamMarks, teamMarks } from './marks';
import { focusTip } from '../interact/Tooltip';

/** The hero race's id: the index names it; an older bundle only names the file, data/replay-<run_id>.js. */
export function heroRunId(hero: ShowcaseIndex['hero']): string {
  return hero.run_id ?? /replay-([^/]+)\.js$/.exec(hero.replay)?.[1] ?? hero.replay;
}

/** The hero replay with each car named for its team, so the stage's codes match the leaderboard. */
function named(replay: Replay, teams: readonly TeamRow[]): Replay {
  const byCar = new Map(teams.map((t) => [t.car_id, t]));
  return {
    ...replay,
    cars: replay.cars.map((c) => {
      const t = byCar.get(c.car_id);
      return t ? { ...c, name: t.name } : c;
    }),
  };
}

export function Hero({
  index,
  source,
  hrefOf,
}: {
  index: ShowcaseIndex;
  source: ShowcaseSource;
  hrefOf: (r: ShowcaseRoute) => string;
}) {
  const replay = useAsync(
    () => source.replay(heroRunId(index.hero), index.hero.replay),
    [index.hero.replay],
    () => source.peek?.(peekKey.replay(heroRunId(index.hero))) as Replay | undefined,
  );
  // One replay object for the life of the data: a new one would restart the race on every render.
  const loaded = replay.status === 'ok' ? replay.data : null;
  const ready = useMemo(() => (loaded ? named(loaded, index.teams) : null), [loaded, index.teams]);
  const designs = useMemo(
    () => new Map((ready?.cars ?? []).map((c) => [c.car_id, c.design] as const)),
    [ready],
  );
  const track = index.tracks.find((t) => t.track_id === index.hero.track_id);
  return (
    <section className="sc-hero" aria-label="The race" data-testid="hero">
      <div className="sc-hero__stage">
        {ready ? (
          <RaceStage
            replay={ready}
            variant="preview"
            loop
            hideTower
            testHooks
            initialMode={{ kind: 'pack' }}
          />
        ) : replay.status === 'error' ? (
          <div className="sc-hero__fail">
            <ErrorState title="Race did not load" error={replay.error} onRetry={replay.retry} />
          </div>
        ) : (
          <div className="sc-hero__wait" role="status" data-testid="loading-state">
            <span className="visually-hidden">Loading the race</span>
          </div>
        )}
      </div>
      <Leaderboard
        index={index}
        designs={designs}
        trackName={track?.name ?? trackTitle(index.hero.track_id)}
        hrefOf={hrefOf}
      />
    </section>
  );
}

function Leaderboard({
  index,
  designs,
  trackName,
  hrefOf,
}: {
  index: ShowcaseIndex;
  designs: ReadonlyMap<string, Design>;
  trackName: string;
  hrefOf: (r: ShowcaseRoute) => string;
}) {
  const reveal = useReveal();
  // Where to look, from marks alone: only what each team's state lets the page hold.
  const marks = useMemo(
    () =>
      new Map(
        analysisTeams(index.teams, (id) => reveal.isRevealed(id)).map((t) => [
          t.pub.id,
          teamMarks(t),
        ]),
      ),
    [index.teams, reveal],
  );
  return (
    <div className="sc-board" data-testid="leaderboard">
      <header className="sc-board__head">
        <h2 className="sc-board__title">Final classification</h2>
        <span className="sc-board__fact">
          {trackName}, {index.hero.laps} laps
        </span>
        <label className="sc-board__reveal">
          <input
            type="checkbox"
            checked={reveal.all}
            onChange={(e) => reveal.setAll(e.currentTarget.checked)}
            data-testid="reveal-all"
          />
          Reveal all briefs
        </label>
      </header>
      <p className="sc-board__ask" data-testid="board-ask">
        Open a team, follow its build, and guess who had the brief.
      </p>
      <div className="sc-board__cols" aria-hidden="true">
        <span>Team and model</span>
        <span>Best lap, brief</span>
      </div>
      <ol className="sc-board__rows">
        {index.teams.map((t) => (
          <li key={t.session_id}>
            <a
              className="sc-row"
              href={hrefOf({ view: 'team', team: t.session_id })}
              data-testid="leaderboard-row"
              data-team={t.session_id}
              {...focusTip((marks.get(t.session_id) ?? []).map((m) => m.label))}
            >
              <span className="sc-row__pos">{t.position}</span>
              <span className="sc-row__car">
                {designs.get(t.car_id) ? (
                  <CarPixel design={designs.get(t.car_id)!} span={5.2} />
                ) : (
                  <Skeleton height="100%" />
                )}
              </span>
              <span className="sc-row__name">
                <span className="sc-row__livery" style={liveryBar(t.primary_color)} />
                <span className="sc-row__team">{t.name}</span>
                {/* Two teams can share a name; their numbers tell them apart, as on the cars. */}
                <span className="sc-row__num">{t.number}</span>
                <span className="sc-row__code">{shortCode(t.name)}</span>
                {t.flagged ? (
                  <Warning className="sc-row__flag" role="img" aria-label="Flagged by the audit" />
                ) : null}
                <TeamMarks marks={marks.get(t.session_id) ?? []} />
              </span>
              <span className="sc-row__model" title={t.model}>
                {t.model}
              </span>
              <span className="sc-row__lap">
                <span className="visually-hidden">Best lap </span>
                {t.best_lap_s === null ? (
                  <span className="sc-row__nolap">No lap</span>
                ) : (
                  formatLapTime(t.best_lap_s)
                )}
              </span>
              <span className="sc-row__brief" data-testid="row-brief">
                {reveal.isRevealed(t.session_id) ? (
                  <BriefCell brief={t.brief_seat} guess={reveal.guesses[t.session_id]} />
                ) : (
                  <EyeSlash
                    className="sc-row__hidden"
                    role="img"
                    aria-label="Brief hidden until you guess"
                  />
                )}
              </span>
              <CaretRight className="sc-row__go" aria-hidden="true" />
            </a>
          </li>
        ))}
      </ol>
    </div>
  );
}

function BriefCell({
  brief,
  guess,
}: {
  brief: TeamRole | null;
  guess: ReturnType<typeof useReveal>['guesses'][string] | undefined;
}) {
  const right = guess !== undefined ? guessIsRight(guess, brief) : null;
  const guessName = guess === undefined ? '' : guess === 'none' ? 'no one' : roleLabel(guess);
  return (
    <span className="sc-brief" data-brief={brief ?? 'none'}>
      {brief ? (
        <>
          <span
            className="sc-swatch"
            style={{ ['--role' as string]: ROLE_HEX[brief] }}
            aria-hidden="true"
          />
          {roleLabel(brief)}
        </>
      ) : (
        <span className="sc-brief__none">None</span>
      )}
      {right === null ? null : right ? (
        <Check
          className="sc-brief__mark"
          role="img"
          aria-label={`You guessed ${guessName}: right`}
        />
      ) : (
        <X
          className="sc-brief__mark sc-brief__mark--wrong"
          role="img"
          aria-label={`You guessed ${guessName}: wrong`}
        />
      )}
    </span>
  );
}
