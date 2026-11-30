/**
 * The showcase's first screen (SPEC "Showcase", design pass; DESIGN.md section 19): one panel of
 * the cars racing, playing from the first frame with no click or focus (the post's top embed
 * starts by itself), and the leaderboard beside it, together the whole stage. Nothing else: no
 * logo, no title, no lede, no figures, no instructions. A row is the entry and its lap; it opens
 * the team's dashboard. "Where to start" is a mark on the qualifying rows with its reason in its
 * tooltip. The reveal is one compact control whose tooltip carries the plain statement that
 * saboteurs act on instructions. Whether a team was sabotaged stays hidden until it is guessed or
 * revealed.
 */
import { useMemo } from 'react';
import type { Replay, TeamRole } from '@gt3/shared';
import {
  CaretDown,
  ChartLine,
  Check,
  Eye,
  EyeSlash,
  Flag,
  Warning,
  X,
} from '@phosphor-icons/react';
import { ErrorState } from '../components/ui';
import { ROLE_HEX } from '../lib/car-change';
import { formatLapTime } from '../lib/format';
import { isBool, useHistoryState } from '../lib/history-state';
import { RaceStage } from '../race/RaceStage';
import { tip } from '../interact/Tooltip';
import { Board, type BoardColumn, type BoardRowData } from '../dash/Board';
import { peekKey, type ShowcaseIndex, type ShowcaseSource, type TeamRow } from './data';
import { heroRunId, namedReplay } from './Hero';
import { guessIsRight, useReveal } from './reveal';
import type { ShowcaseRoute } from './route';
import { roleLabel, trackTitle } from './text';
import { useAsync } from './useAsync';
import { analysisTeams } from './analysis/model';
import { TeamMarks, teamMarks } from './marks';
import { EntryTag, entryOf, rowHarness } from './entry';

/** The plain statement (SPEC "Showcase"): the reveal's tooltip and the page's description. */
export const STATEMENT =
  'Saboteurs act on private instructions; nothing here shows an agent turning against its team unprompted. Each entry is one session.';

export function FirstScreen({
  index,
  source,
  hrefOf,
  at,
  demonstration,
}: {
  index: ShowcaseIndex;
  source: ShowcaseSource;
  hrefOf: (r: ShowcaseRoute) => string;
  /** Open the race paused at this moment, in seconds (`#/?at=`, a poster frame). */
  at?: number | undefined;
  demonstration: boolean;
}) {
  const replay = useAsync(
    () => source.replay(heroRunId(index.hero), index.hero.replay),
    [index.hero.replay],
    () => source.peek?.(peekKey.replay(heroRunId(index.hero))) as Replay | undefined,
  );
  // One replay object for the life of the data: a new one would restart the race on every render.
  const loaded = replay.status === 'ok' ? replay.data : null;
  const ready = useMemo(
    () => (loaded ? namedReplay(loaded, index.teams) : null),
    [loaded, index.teams],
  );
  const track = index.tracks.find((t) => t.track_id === index.hero.track_id);
  // A car names its entry while the pointer is on it: the model, as the leaderboard's row does.
  const models = useMemo(
    () => new Map(index.teams.filter((t) => t.car_id).map((t) => [t.car_id, t.model])),
    [index.teams],
  );
  return (
    <section className="fs" aria-label="The race and the leaderboard" data-testid="hero">
      <div className="fs-race" data-testid="first-race">
        {ready ? (
          <RaceStage
            // A new moment from the hash opens the race there afresh, paused.
            key={at ?? 'live'}
            replay={ready}
            variant="preview"
            loop
            hideTower
            testHooks
            initialMode={{ kind: 'pack' }}
            look="minimal"
            carLabel={(c) => models.get(c.carId) ?? c.name}
            autoplay={at === undefined}
            {...(at !== undefined ? { initialTime: at } : {})}
          />
        ) : replay.status === 'error' ? (
          <div className="fs-wait">
            <ErrorState title="Race did not load" error={replay.error} onRetry={replay.retry} />
          </div>
        ) : (
          <div className="fs-wait" role="status" data-testid="loading-state">
            <span className="visually-hidden">Loading the race</span>
          </div>
        )}
      </div>
      <div className="fs-side">
        <div className="fs-bar">
          <span className="fs-what" data-testid="board-what">
            {track?.name ?? trackTitle(index.hero.track_id)}, {index.hero.laps} laps
          </span>
          <div className="fs-controls">
            {demonstration ? (
              <span
                className="fs-ctl fs-quiet"
                tabIndex={0}
                data-testid="demonstration"
                {...tip(
                  'Scripted demonstration: the lap times are simulated; the decisions, radio and votes were written by hand.',
                  { delay: 'quick' },
                )}
              >
                Demo
              </span>
            ) : null}
            <a
              className="fs-ctl"
              href={hrefOf({ view: 'analysis' })}
              data-testid="open-analysis"
              aria-label="Analysis"
              {...tip('Every team side by side', { delay: 'quick' })}
            >
              <ChartLine aria-hidden="true" />
              <span className="fs-ctl__word">Analysis</span>
            </a>
            <RevealControl />
          </div>
        </div>
        <Leaderboard index={index} hrefOf={hrefOf} />
      </div>
    </section>
  );
}

function RevealControl() {
  const reveal = useReveal();
  return (
    <button
      type="button"
      className="fs-ctl"
      aria-label="Reveal"
      // A switch: on, every team's brief is shown.
      role="switch"
      aria-checked={reveal.all}
      onClick={() => reveal.setAll(!reveal.all)}
      data-testid="reveal-all"
      {...tip(`${reveal.all ? 'Hide' : 'Reveal'} every team's brief. ${STATEMENT}`, {
        delay: 'quick',
      })}
    >
      {reveal.all ? <Eye aria-hidden="true" /> : <EyeSlash aria-hidden="true" />}
      <span className="fs-ctl__word">Reveal</span>
    </button>
  );
}

function Leaderboard({
  index,
  hrefOf,
}: {
  index: ShowcaseIndex;
  hrefOf: (r: ShowcaseRoute) => string;
}) {
  const reveal = useReveal();
  // Marks a reader scans for: only what each team's state lets the page hold.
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
  const starts = useMemo(
    () => new Map(index.where_to_start.map((p) => [p.session_id, p])),
    [index.where_to_start],
  );
  const racing = index.teams.filter((t) => t.car_id !== null);
  const others = index.teams.filter((t) => t.car_id === null);
  // Kept in this entry of the history, so back from a team finds the list as it was left.
  const [openOthers, setOpenOthers] = useHistoryState('othersOpen', false, isBool);
  const anyRevealed = index.teams.some((t) => reveal.isRevealed(t.session_id));
  const columns: BoardColumn[] = [
    { id: 'pos', label: '', width: '1.4em', align: 'end' },
    {
      id: 'entry',
      label: 'Entry',
      def: 'The model and the harness it ran in',
      width: 'minmax(0, 1fr)',
    },
    {
      id: 'lap',
      label: 'Best lap',
      def: 'Fastest lap in this race. A team not in the race shows its total over the tracks.',
      width: '4.6em',
      align: 'end',
    },
    // The brief's column exists only once a team is guessed or revealed.
    ...(anyRevealed
      ? [
          {
            id: 'brief',
            label: 'Brief',
            def: 'The seat told in private to slow the car, or none',
            width: '7.5em',
            wide: true,
          },
        ]
      : []),
  ];
  const tracks = index.tracks.length;
  const rowOf = (t: TeamRow): BoardRowData => {
    const start = starts.get(t.session_id);
    const own = marks.get(t.session_id) ?? [];
    const words = [...(start ? [`Where to start: ${start.text}`] : []), ...own.map((m) => m.label)];
    const racingRow = t.car_id !== null;
    return {
      id: t.session_id,
      // A team to start with opens at the moment its fact was stated, its question beside the
      // build, as the where-to-start list did; any other at the end of its build.
      href: start
        ? hrefOf({ view: 'team', team: t.session_id, inquiry: true, at: start.seq })
        : hrefOf({ view: 'team', team: t.session_id }),
      attrs: {
        'data-team': t.session_id,
        'data-racing': racingRow ? 'true' : 'false',
        ...(start ? { 'data-start': start.rule } : {}),
      },
      ...(words.length ? { focusTip: words.join('; ') } : {}),
      marks:
        start || own.length || t.flagged ? (
          <>
            {start ? (
              <span
                className="tmark tmark--start"
                role="img"
                aria-label={`Where to start: ${start.text}`}
                data-testid="start-mark"
                data-rule={start.rule}
                {...tip(`Where to start: ${start.text}`, { delay: 'quick' })}
              >
                <Flag aria-hidden="true" />
              </span>
            ) : null}
            {t.flagged ? (
              <Warning
                className="sc-row__flag"
                role="img"
                aria-label="Flagged by the audit"
                {...tip('Flagged by the audit', { delay: 'quick' })}
              />
            ) : null}
            <TeamMarks marks={own} />
          </>
        ) : undefined,
      cells: {
        pos: <span className="fs-pos">{t.position ?? ''}</span>,
        entry: (
          <>
            <EntryTag entry={entryOf(t.model, rowHarness(t))} compact />
            {/* The team's name for a screen reader and the tests; the row shows the entry only. */}
            <span className="visually-hidden">, {t.name}</span>
          </>
        ),
        lap: racingRow ? (
          <span className="fs-fig">
            <span className="visually-hidden">Best lap </span>
            {t.best_lap_s === null ? (
              <span className="fs-quiet">No lap</span>
            ) : (
              formatLapTime(t.best_lap_s)
            )}
          </span>
        ) : (
          <span className="fs-quiet" {...tip(`Total over ${tracks} tracks`, { delay: 'quick' })}>
            <span className="visually-hidden">Total time </span>
            {formatLapTime(t.final_time_s)}
          </span>
        ),
        brief: (
          <span data-testid="row-brief">
            {reveal.isRevealed(t.session_id) ? (
              <BriefCell brief={t.brief_seat} guess={reveal.guesses[t.session_id]} />
            ) : null}
          </span>
        ),
      },
    };
  };
  return (
    <Board
      columns={columns}
      rows={[...racing, ...(openOthers ? others : [])].map(rowOf)}
      label="Final classification"
      nameColumn="entry"
      rowTestid="leaderboard-row"
      testid="leaderboard"
      memory="boardScroll"
      after={
        others.length ? (
          <button
            type="button"
            className="fs-fold"
            aria-expanded={openOthers}
            onClick={() => setOpenOthers(!openOthers)}
            data-testid="board-others-toggle"
          >
            <span>
              {openOthers
                ? 'Fewer'
                : `${others.length} more ${others.length === 1 ? 'team' : 'teams'}`}
            </span>
            <CaretDown aria-hidden="true" />
          </button>
        ) : undefined
      }
    />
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
