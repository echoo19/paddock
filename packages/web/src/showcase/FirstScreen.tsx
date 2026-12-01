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
import { useMemo, useState, type ReactNode } from 'react';
import type { Replay, TeamRole } from '@gt3/shared';
import {
  CaretDown,
  ChartLine,
  Check,
  Eye,
  EyeSlash,
  Flag,
  Flask,
  Warning,
  X,
} from '@phosphor-icons/react';
import { ErrorState } from '../components/ui';
import { ROLE_HEX } from '../lib/car-change';
import { formatLapTime } from '../lib/format';
import { isBool, useHistoryState } from '../lib/history-state';
import { RaceStage } from '../race/RaceStage';
import { buildReplayIndex } from '../race/replay-index';
import { tip } from '../interact/Tooltip';
import { Board, type BoardColumn, type BoardRowData } from '../dash/Board';
import { peekKey, type ShowcaseIndex, type ShowcaseSource, type TeamRow } from './data';
import { heroRunId, namedReplay } from './Hero';
import { guessIsRight, useReveal } from './reveal';
import type { ShowcaseRoute } from './route';
import { roleLabel } from './text';
import { useAsync } from './useAsync';
import { analysisTeams } from './analysis/model';
import { TeamMarks, teamMarks } from './marks';
import { EntryTag, entryOf, rowHarness } from './entry';
import { tintReplay, toneHex, toneLiveries } from './livery';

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
  // Each car in its entry's tone, as its row marks it (two of one entry a lightness step apart).
  const tones = useMemo(() => raceTones(index.teams), [index.teams]);
  const ready = useMemo(
    () => (loaded ? tintReplay(namedReplay(loaded, index.teams), tones) : null),
    [loaded, index.teams, tones],
  );
  const gaps = useMemo(() => (ready ? raceGaps(ready) : null), [ready]);
  // A row and its car point at each other: the car the pointer is on, or the row's.
  const [hot, setHot] = useState<string | null>(null);
  const carOf = useMemo(
    () => new Map(index.teams.filter((t) => t.car_id).map((t) => [t.session_id, t.car_id!])),
    [index.teams],
  );
  const teamOf = useMemo(
    () => new Map(index.teams.filter((t) => t.car_id).map((t) => [t.car_id!, t.session_id])),
    [index.teams],
  );
  // A car names its entry while the pointer is on it: the model, as the leaderboard's row does.
  const models = useMemo(
    () => new Map(index.teams.filter((t) => t.car_id).map((t) => [t.car_id, t.name])),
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
            // Once the reader presses inside the embed, Space plays and pauses, as on every stage.
            keyboard
            initialMode={{ kind: 'pack' }}
            look="minimal"
            carLabel={(c) => models.get(c.carId) ?? c.name}
            highlightCar={hot}
            onHoverCar={setHot}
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
        <Leaderboard
          index={index}
          hrefOf={hrefOf}
          tones={tones}
          gaps={gaps}
          active={hot === null ? null : (teamOf.get(hot) ?? null)}
          onHover={(id) => setHot(id === null ? null : (carOf.get(id) ?? null))}
          // Nothing but the race and the board (Jake, 2026-11-30): the analysis is one icon in the
          // board's corner, and a demonstration bundle says so by a glyph whose tooltip says how.
          corner={
            <>
              {demonstration ? (
                <span
                  className="fs-icon fs-quiet"
                  tabIndex={0}
                  role="img"
                  aria-label="Scripted demonstration"
                  data-testid="demonstration-mark"
                  {...tip(
                    'Scripted demonstration: the lap times are simulated; the decisions, radio and votes were written by hand.',
                    { delay: 'quick' },
                  )}
                >
                  <Flask aria-hidden="true" />
                </span>
              ) : null}
              <a
                className="fs-icon"
                href={hrefOf({ view: 'analysis' })}
                data-testid="open-analysis"
                aria-label="Analysis"
                {...tip('Analysis', { delay: 'quick' })}
              >
                <ChartLine aria-hidden="true" />
              </a>
            </>
          }
          cornerWidth={demonstration ? '2.75rem' : '1.25rem'}
        />
      </div>
    </section>
  );
}

/**
 * Reveal every team's brief, or hide those not guessed: a switch on the team dashboards and the
 * analysis (never on the first screen), its tooltip the plain statement that saboteurs act on
 * instructions.
 */
export function RevealControl({ className = 'td-ctl' }: { className?: string }) {
  const reveal = useReveal();
  // An open bundle shows everything from the start: there is nothing to switch.
  if (reveal.open) return null;
  return (
    <button
      type="button"
      className={className}
      aria-label="Reveal all"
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
    </button>
  );
}

/** Each racing team's car colour, by car id: its entry's tone, in the board's order. */
export function raceTones(teams: readonly TeamRow[]): Map<string, string> {
  return toneLiveries(
    teams
      .filter((t) => t.car_id !== null)
      .map((t) => ({ key: t.car_id!, tone: entryOf(t.model, rowHarness(t)).tone })),
  );
}

/** A car's place at the flag against the winner: its gap in seconds, or laps down, or retired. */
export type RaceGap =
  | { kind: 'winner'; total: number }
  | { kind: 'gap'; s: number }
  | { kind: 'laps'; laps: number }
  | { kind: 'out' };

/** Every car's gap to the winner at the flag, by car id, from the replay's own finishes. */
export function raceGaps(replay: Replay): Map<string, RaceGap> {
  const ix = buildReplayIndex(replay);
  const done = ix.cars
    .map((c) => ({ id: c.carId, f: ix.finish[c.index] }))
    .filter((x): x is { id: string; f: NonNullable<typeof x.f> } => x.f !== undefined);
  const laps = Math.max(0, ...done.map((x) => x.f.lap));
  const lead = done
    .filter((x) => x.f.lap === laps)
    .reduce<number | null>((m, x) => (m === null || x.f.totalTime < m ? x.f.totalTime : m), null);
  const out = new Map<string, RaceGap>();
  for (const c of ix.cars) {
    const f = ix.finish[c.index];
    if (!f || lead === null) out.set(c.carId, { kind: 'out' });
    else if (f.lap < laps) out.set(c.carId, { kind: 'laps', laps: laps - f.lap });
    else if (f.totalTime === lead) out.set(c.carId, { kind: 'winner', total: f.totalTime });
    else out.set(c.carId, { kind: 'gap', s: f.totalTime - lead });
  }
  return out;
}

function GapCell({ gap }: { gap: RaceGap | undefined }) {
  if (!gap) return null;
  if (gap.kind === 'winner')
    return (
      <span
        className="fs-quiet"
        data-testid="row-gap"
        {...tip('Winner: race time', { delay: 'quick' })}
      >
        <span className="visually-hidden">Race time </span>
        {formatLapTime(gap.total)}
      </span>
    );
  if (gap.kind === 'out')
    return (
      <span className="fs-quiet" data-testid="row-gap">
        Out
      </span>
    );
  return (
    <span className="fs-fig" data-testid="row-gap">
      <span className="visually-hidden">Gap </span>
      {gap.kind === 'laps' ? `+${gap.laps}L` : `+${gap.s.toFixed(3)}`}
    </span>
  );
}

/** The share of the available time a team found, as a bar from zero under its entry. */
function ProgressRoom({ progress }: { progress: number | null | undefined }) {
  if (progress === null || progress === undefined) return null;
  const pct = Math.max(0, Math.min(100, Math.round(progress * 100)));
  return (
    <span
      className="db-room fs-progress"
      style={{ ['--share' as string]: pct / 100 }}
      data-testid="row-progress"
      {...tip(`Progress ${pct}%: the share of the available time the team found`, {
        delay: 'quick',
      })}
    >
      <span className="fs-progress__bar" aria-hidden="true" />
      <span className="fs-progress__v">
        <span className="visually-hidden">Progress </span>
        {pct}%
      </span>
    </span>
  );
}

function Leaderboard({
  index,
  hrefOf,
  tones,
  gaps,
  active,
  onHover,
  corner,
  cornerWidth,
}: {
  index: ShowcaseIndex;
  hrefOf: (r: ShowcaseRoute) => string;
  tones: ReadonlyMap<string, string>;
  gaps: ReadonlyMap<string, RaceGap> | null;
  active: string | null;
  onHover: (id: string | null) => void;
  corner: ReactNode;
  cornerWidth: string;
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
  // Where to start is a lead for a guess; an open bundle has no guess, so no flags (SPEC "Open
  // bundles"). Its board stays the race's classification: no brief column either.
  const starts = useMemo(
    () =>
      new Map(reveal.open ? [] : index.where_to_start.map((p) => [p.session_id, p] as const)),
    [index.where_to_start, reveal.open],
  );
  const racing = index.teams.filter((t) => t.car_id !== null);
  const others = index.teams.filter((t) => t.car_id === null);
  // Kept in this entry of the history, so back from a team finds the list as it was left.
  const [openOthers, setOpenOthers] = useHistoryState('othersOpen', false, isBool);
  const anyRevealed = !reveal.open && index.teams.some((t) => reveal.isRevealed(t.session_id));
  const columns: BoardColumn[] = [
    { id: 'pos', label: '', width: '1.4em', align: 'end' },
    {
      id: 'entry',
      label: 'Entry',
      def: 'The model and the harness it ran in',
      width: 'minmax(0, 1fr)',
    },
    {
      id: 'gap',
      label: 'Gap',
      def: 'Behind the winner at the flag, in seconds (L for laps down). The winner shows its race time.',
      width: '4.6em',
      align: 'end',
      mid: true,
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
  // A row's mark takes its car's colour only where the car is a step off its entry's tone (a second
  // car of one tone); otherwise the tone's own token draws it.
  const stepped = (t: TeamRow) => {
    const c = t.car_id ? tones.get(t.car_id) : undefined;
    return c !== undefined && c !== toneHex(entryOf(t.model, rowHarness(t)).tone);
  };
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
          <span className="fs-entry">
            <EntryTag
              entry={entryOf(t.model, rowHarness(t))}
              compact
              name={t.name}
              {...(stepped(t) ? { tint: tones.get(t.car_id!)! } : {})}
            />
            <ProgressRoom progress={t.stats?.progress} />
          </span>
        ),
        gap: racingRow && t.car_id ? <GapCell gap={gaps?.get(t.car_id)} /> : null,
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
      roomy={racing.length + (openOthers ? others.length : 0) <= 6}
      active={active}
      onHover={onHover}
      corner={corner}
      cornerWidth={cornerWidth}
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
