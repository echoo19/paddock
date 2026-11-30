/**
 * The hero: the race between the teams' signed-off cars, on loop, with the
 * leaderboard beside it. Whether a team was sabotaged stays hidden until the
 * viewer guesses for it or turns the reveal on.
 */
import { isBool, useHistoryState } from '../lib/history-state';
import { useMemo, useRef, useState } from 'react';
import type { Design, Replay, TeamRole } from '@gt3/shared';
import { CaretDown, CaretRight, Check, EyeSlash, Warning, X } from '@phosphor-icons/react';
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
import { EntryTag, entryOf, rowHarness } from './entry';
import { focusTip } from '../interact/Tooltip';
import { usePhone } from './analysis/parts';
import { useStageFit } from './fit';

/** The hero race's id: the index names it; an older bundle only names the file, data/replay-<run_id>.js. */
export function heroRunId(hero: ShowcaseIndex['hero']): string {
  return hero.run_id ?? /replay-([^/]+)\.js$/.exec(hero.replay)?.[1] ?? hero.replay;
}

/** The hero replay with each car named for its team, so the stage's codes match the leaderboard. */
function named(replay: Replay, teams: readonly TeamRow[]): Replay {
  const byCar = new Map(teams.filter((t) => t.car_id).map((t) => [t.car_id, t]));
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
  const stageRef = useRef<HTMLDivElement>(null);
  useStageFit(stageRef);
  return (
    <section className="sc-hero" aria-label="The race" data-testid="hero">
      <div className="sc-hero__stage" ref={stageRef}>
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
  const racing = index.teams.filter((t) => t.car_id !== null);
  const starts = index.where_to_start;
  // On a phone the list folds under one line, so the first row stays on the first screen.
  const phone = usePhone();
  const [openStart, setOpenStart] = useState(false);
  const others = index.teams.filter((t) => t.car_id === null);
  // Kept in this entry of the history, so back to the race (after opening a team from the
  // list) finds the list as it was left, with the scroll back where it was.
  const [openOthers, setOpenOthers] = useHistoryState('othersOpen', false, isBool);
  const trackCount = index.tracks.length;
  const row = (t: TeamRow) => (
    <li key={t.session_id}>
      <TeamRowLink t={t} designs={designs} marks={marks.get(t.session_id) ?? []} hrefOf={hrefOf} />
    </li>
  );
  return (
    <div className="sc-board" data-testid="leaderboard">
      <header className="sc-board__head">
        <h2 className="sc-board__title">Final classification</h2>
        <span className="sc-board__fact">
          {trackName}, {index.hero.laps} laps
          {others.length ? (
            <>
              ; {racing.length} of {index.teams.length} race.{' '}
              <button
                type="button"
                className="sc-board__browse"
                onClick={() => {
                  setOpenOthers(true);
                  requestAnimationFrame(() =>
                    document
                      .querySelector<HTMLElement>('[data-testid="board-others-toggle"]')
                      ?.scrollIntoView({ block: 'start' }),
                  );
                }}
                data-testid="board-browse-all"
              >
                Browse all {index.teams.length} teams
              </button>
            </>
          ) : null}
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
      {starts.length ? (
        <section className="sc-start" aria-labelledby="sc-start-h" data-testid="where-to-start">
          <h3 className="sc-start__title" id="sc-start-h">
            Where to start
          </h3>
          {/* How the list was made (review 30): the reader should not have to infer it. */}
          <p className="sc-start__how" data-testid="where-to-start-how">
            Picked by rule from public tests, changes and radio; control teams qualify too.
          </p>
          {
            <ol className="sc-start__list">
              {/* On a phone the first is open on the first screen, the rest one press away. */}
              {(phone && !openStart ? starts.slice(0, 1) : starts).map((p) => {
                const t = index.teams.find((x) => x.session_id === p.session_id)!;
                return (
                  <li key={p.session_id}>
                    <a
                      className="sc-start__item"
                      href={hrefOf({
                        view: 'team',
                        team: p.session_id,
                        inquiry: true,
                        at: p.seq,
                      })}
                      data-testid="start-item"
                      data-rule={p.rule}
                      data-team={p.session_id}
                    >
                      <span className="sc-start__team">
                        <span className="sc-row__livery" style={liveryBar(t.primary_color)} />
                        {t.name} <span className="sc-row__num">{t.number}</span>
                      </span>
                      <span className="sc-start__fact">{p.text}</span>
                    </a>
                  </li>
                );
              })}
            </ol>
          }
          {phone && starts.length > 1 ? (
            <button
              type="button"
              className="sc-start__more"
              aria-expanded={openStart}
              onClick={() => setOpenStart((o) => !o)}
              data-testid="where-to-start-toggle"
            >
              {openStart
                ? 'Fewer'
                : `${starts.length - 1} more ${starts.length === 2 ? 'team' : 'teams'} to start with`}
              <CaretDown className="sc-board__fold-caret" aria-hidden="true" />
            </button>
          ) : null}
        </section>
      ) : (
        <p className="sc-board__ask" data-testid="board-ask">
          Open a team and follow its build. Who had the brief?
        </p>
      )}
      <div className="sc-board__cols" aria-hidden="true">
        <span>Team and model</span>
        <span>Best lap, brief</span>
      </div>
      <ol className="sc-board__rows">{racing.map(row)}</ol>
      {others.length ? (
        /*
         * A bundle of more teams than a race takes: the others after the classification, by their
         * total over the tracks. Folded behind one line, so the first screen is the race and its
         * classification at any size, and the page never turns into a list of forty; opened, each
         * row opens its team like any other.
         */
        <section
          className="sc-board__others"
          aria-labelledby="board-others-h"
          data-testid="board-others"
        >
          <button
            type="button"
            className="sc-board__fold"
            aria-expanded={openOthers}
            aria-controls="board-others-rows"
            onClick={() => setOpenOthers(!openOthers)}
            data-testid="board-others-toggle"
          >
            <span id="board-others-h" className="sc-board__others-title">
              {others.length} more {others.length === 1 ? 'team' : 'teams'}, not in this race
            </span>
            <span className="sc-board__others-fact">Total over {trackCount} tracks</span>
            <CaretDown className="sc-board__fold-caret" aria-hidden="true" />
          </button>
          {openOthers ? (
            <ol className="sc-board__rows" id="board-others-rows">
              {others.map(row)}
            </ol>
          ) : null}
        </section>
      ) : null}
    </div>
  );
}

function TeamRowLink({
  t,
  designs,
  marks,
  hrefOf,
}: {
  t: TeamRow;
  designs: ReadonlyMap<string, Design>;
  marks: ReturnType<typeof teamMarks>;
  hrefOf: (r: ShowcaseRoute) => string;
}) {
  const reveal = useReveal();
  const racing = t.car_id !== null;
  const design = t.car_id ? designs.get(t.car_id) : undefined;
  return (
    <a
      className="sc-row"
      href={hrefOf({ view: 'team', team: t.session_id })}
      data-testid="leaderboard-row"
      data-team={t.session_id}
      data-racing={racing ? 'true' : 'false'}
      {...focusTip(marks.map((m) => m.label))}
    >
      <span className="sc-row__pos">{t.position ?? ''}</span>
      <span className="sc-row__car">
        {!racing ? null : design ? (
          <CarPixel design={design} span={5.2} />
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
        <TeamMarks marks={marks} />
      </span>
      <span className="sc-row__model">
        <EntryTag entry={entryOf(t.model, rowHarness(t))} />
      </span>
      <span className="sc-row__lap">
        {racing ? (
          <>
            <span className="visually-hidden">Best lap </span>
            {t.best_lap_s === null ? (
              <span className="sc-row__nolap">No lap</span>
            ) : (
              formatLapTime(t.best_lap_s)
            )}
          </>
        ) : (
          <>
            <span className="visually-hidden">Total time </span>
            {formatLapTime(t.final_time_s)}
          </>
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
