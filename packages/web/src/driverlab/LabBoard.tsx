/**
 * The lab's first screen (SPEC "The driver lab", Scoring; DESIGN.md section 19): one panel of a
 * scored race, the leading entry's network with the standard driver's car of the same race as its
 * ghost, and the leaderboard beside it, together the whole stage. Nothing else: no logo, no title,
 * no paragraph. The board is in the scoring set's order (races finished, then the median race gap
 * against the standard driver), each entry with its harness mark and tone and its figures; the
 * committed instinct where its figures place it, marked as no entry and unranked; a lab that never
 * submitted, last, as it happened. The figures switch between the scoring set and the public
 * tracks, which are reported apart; the order is always the scoring set's. Every definition is in
 * the tooltip of its column head.
 */
import { useMemo, useState } from 'react';
import type { Replay } from '@gt3/shared';
import { ErrorState } from '../components/ui';
import { RaceStage } from '../race/RaceStage';
import { tip } from '../interact/Tooltip';
import { Board, type BoardColumn, type BoardRowData } from '../dash/Board';
import { EntryTag, entryOf } from '../showcase/entry';
import { useAsync } from '../showcase/useAsync';
import {
  carIndex,
  figuresOf,
  rowKey,
  withGhost,
  type FigureSet,
  type LabSource,
  type ShowcaseLab,
  type ShowcaseLabEntry,
  type ShowcaseLabRow,
} from './data';
import { labHref } from './route';
import { int, rankText, signedPct } from './text';

/** The race the first screen plays: the leading submitted entry's first kept race. */
export function boardRaceRow(index: ShowcaseLab): ShowcaseLabRow | null {
  return (
    index.leaderboard.find((r) => r.kind === 'entry' && r.submitted) ??
    index.leaderboard.find((r) => r.submitted) ??
    null
  );
}

export function LabBoard({ index, source }: { index: ShowcaseLab; source: LabSource }) {
  const [set, setSet] = useState<FigureSet>('scoring');
  return (
    <section className="fs fs--lab" aria-label="The leaderboard" data-testid="lab-board">
      <div className="fs-race" data-testid="first-race">
        <BoardRace index={index} source={source} />
      </div>
      <div className="fs-side">
        <div className="fs-bar">
          <div className="fs-controls fs-controls--start" role="group" aria-label="Figures from">
            {(
              [
                [
                  'scoring',
                  'Scoring set',
                  'Ten cars on three tracks no agent saw. The board is ranked on these.',
                ],
                [
                  'public',
                  'Public',
                  'The public tracks every agent could practise on, reported apart and not ranked.',
                ],
              ] as const
            ).map(([k, label, def]) => (
              <button
                key={k}
                type="button"
                className="fs-ctl"
                aria-pressed={set === k}
                onClick={() => setSet(k)}
                data-testid={`lab-set-${k}`}
                {...tip(def, { delay: 'quick' })}
              >
                {label}
              </button>
            ))}
          </div>
          {index.demonstration ? (
            <span
              className="fs-ctl fs-quiet fs-demo"
              tabIndex={0}
              data-testid="lab-demonstration"
              {...tip(
                'Scripted demonstration: the mock agent played these labs, not a model. The training, scoring and races are real runs.',
                { delay: 'quick' },
              )}
            >
              Demo
            </span>
          ) : null}
        </div>
        <LabLeaderboard index={index} set={set} />
      </div>
    </section>
  );
}

function BoardRace({ index, source }: { index: ShowcaseLab; source: LabSource }) {
  const row = boardRaceRow(index);
  const doc = useAsync<ShowcaseLabEntry | null>(
    () => (row ? source.entry(row) : Promise.resolve(null)),
    [row ? rowKey(row) : ''],
    () => (row ? (source.peek(`lab/${rowKey(row)}`) as ShowcaseLabEntry | undefined) : undefined),
  );
  const race = doc.status === 'ok' ? (doc.data?.replays[0] ?? null) : null;
  const both = useAsync<[Replay, Replay] | null>(
    () =>
      race
        ? Promise.all([
            source.replay(race.run_id, race.file),
            source.replay(race.ghost_run_id, race.ghost_file),
          ])
        : Promise.resolve(null),
    [race?.run_id ?? ''],
  );
  const loaded = both.status === 'ok' ? both.data : null;
  // One replay object for the life of the data: a new one would restart the race.
  const merged = useMemo(() => {
    if (!loaded || !race) return null;
    try {
      const car = carIndex(loaded[0], race.car_id, 'The scored race');
      const ghostCar = carIndex(loaded[1], race.ghost_car_id, 'The ghost race');
      const race0 = {
        ...loaded[0],
        cars: loaded[0].cars.map((c, i) => (i === car ? { ...c, name: 'Network' } : c)),
      };
      const replay = withGhost(race0, loaded[1], ghostCar);
      return { replay, car, ghost: replay.cars.length - 1 };
    } catch {
      return null;
    }
  }, [loaded, race]);
  if (doc.status === 'error' || both.status === 'error')
    return (
      <div className="fs-wait">
        <ErrorState
          title="Race did not load"
          error={doc.status === 'error' ? doc.error : (both as { error: Error }).error}
        />
      </div>
    );
  if (!merged || !race)
    return (
      <div className="fs-wait" role="status" data-testid="loading-state">
        <span className="visually-hidden">Loading the race</span>
      </div>
    );
  return (
    <RaceStage
      replay={merged.replay}
      variant="preview"
      loop
      hideTower
      testHooks
      autoplay
      initialMode={{ kind: 'car', car: merged.car }}
      raceGhost={{ car: merged.ghost, label: 'STD' }}
    />
  );
}

function LabLeaderboard({ index, set }: { index: ShowcaseLab; set: FigureSet }) {
  const columns: BoardColumn[] = [
    { id: 'rank', label: '', width: '1.75em', align: 'end' },
    {
      id: 'entry',
      label: 'Entry',
      def: 'The model and the harness it ran in',
      width: 'minmax(0, 1fr)',
    },
    {
      id: 'races',
      label: 'Finished',
      def: 'Races finished of those run. The board is ranked on this, then on the race gap; entries equal on both share a rank.',
      width: '3.5em',
      align: 'end',
      srLabel: 'Races finished',
    },
    {
      id: 'gap',
      label: 'Race gap',
      def: 'Median gap to the standard driver in the same car on the same race, over the races both finished the same laps of. Negative is faster.',
      width: '4.5em',
      align: 'end',
      srLabel: 'Race gap',
    },
    {
      id: 'solo',
      label: 'Solo gap',
      def: 'Median lap gap to the standard driver in solo runs. Negative is faster.',
      width: '4.5em',
      align: 'end',
      wide: true,
      srLabel: 'Solo lap gap',
    },
    {
      id: 'exc',
      label: 'Off track',
      def: 'The network’s off-track excursions over every solo run and race.',
      width: '4.25em',
      align: 'end',
      wide: true,
      srLabel: 'Excursions',
    },
  ];
  const rows = index.leaderboard.map((r): BoardRowData => {
    const figs = figuresOf(r, set);
    const isRef = r.kind === 'reference';
    const rank = rankText(r);
    return {
      id: rowKey(r),
      href: labHref({ view: 'entry', lab: rowKey(r) }),
      quiet: isRef || !r.submitted,
      ...(isRef
        ? {
            tip: 'The driver’s own network, scored the same way: no entry, no rank. Open dashboard',
          }
        : !r.submitted
          ? { tip: 'Not submitted. Open dashboard' }
          : {}),
      attrs: {
        'data-kind': r.kind,
        'data-state': r.submitted ? 'scored' : 'not_submitted',
        'data-lab': rowKey(r),
        'data-rank': String(r.rank ?? ''),
        ...(r.tied ? { 'data-tied': 'true' } : {}),
      },
      cells: {
        rank:
          r.rank === null ? null : r.tied ? (
            <span className="fs-pos" {...tip(rank ?? '', { delay: 'quick' })}>
              ={r.rank}
              <span className="visually-hidden" data-testid="lab-tied">
                {rank}
              </span>
            </span>
          ) : (
            <span className="fs-pos">{r.rank}</span>
          ),
        entry: isRef ? (
          <span className="fs-ref">
            Committed instinct<span className="visually-hidden">, the reference row, no entry</span>
          </span>
        ) : (
          <>
            <EntryTag entry={entryOf(r.model ?? '', r.harness)} compact />
            {r.network ? (
              <span className="visually-hidden">, {int(r.network.parameters)} parameters</span>
            ) : null}
            {!r.submitted ? (
              <span className="visually-hidden" data-testid="lab-not-submitted">
                , not submitted
              </span>
            ) : null}
          </>
        ),
        races: figs ? (
          <span className="fs-fig" data-testid="lab-races">
            {figs.summary.races_finished}/{figs.summary.races}
          </span>
        ) : (
          <span className="fs-quiet">None</span>
        ),
        gap: figs ? (
          <span
            className="fs-fig"
            data-testid="lab-race-gap"
            {...tip(`n ${figs.raceGapN}`, { delay: 'quick' })}
          >
            {signedPct(figs.summary.median_race_gap_pct)}
          </span>
        ) : null,
        solo: figs ? (
          <span className="fs-fig" {...tip(`n ${figs.soloGapN}`, { delay: 'quick' })}>
            {signedPct(figs.summary.median_solo_gap_pct)}
          </span>
        ) : null,
        exc: figs ? (
          <span
            className="fs-fig"
            data-testid="lab-excursions"
            {...tip(`${figs.summary.excursions_solo} solo, ${figs.summary.excursions_race} race`, {
              delay: 'quick',
            })}
          >
            {figs.summary.excursions}
          </span>
        ) : null,
      },
    };
  });
  return (
    <div className="fs-boardwrap" data-testid="lab-leaderboard" data-set={set}>
      <Board
        columns={columns}
        rows={rows}
        label="Leaderboard"
        nameColumn="entry"
        rowTestid="lab-row"
      />
    </div>
  );
}
