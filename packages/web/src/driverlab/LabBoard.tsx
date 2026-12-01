/**
 * The lab's first screen (SPEC "The driver lab", Scoring; DESIGN.md section 19): one panel of a
 * scored race, the leading entry's network with the standard driver's car of the same race as its
 * ghost, and the leaderboard beside it, together the whole stage. Nothing else: no logo, no title,
 * no paragraph. The board is in the scoring set's order (races finished, then the median race gap
 * against the standard driver), each entry with its harness mark and tone and its figures; the
 * committed instinct where its figures place it, marked as no entry and unranked; a lab that never
 * submitted, last, as it happened. The figures are the scoring set's; the public tracks' are
 * reported apart, on each entry's dashboard. Every definition is in the tooltip of its column
 * head, and nothing but the race and the board is on the screen (Jake, 2026-11-30).
 */
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Flask } from '@phosphor-icons/react';
import { ErrorState } from '../components/ui';
import { RaceStage } from '../race/RaceStage';
import { tip } from '../interact/Tooltip';
import { Board, type BoardColumn, type BoardRowData } from '../dash/Board';
import { useSize } from '../dash/frame';
import { EntryTag, entryOf } from '../showcase/entry';
import { useAsync } from '../showcase/useAsync';
import {
  figuresOf,
  rowKey,
  type FigureSet,
  type LabSource,
  type ShowcaseLab,
  type ShowcaseLabEntry,
  type ShowcaseLabRow,
} from './data';
import { leadRace, RefMark } from './LabEntry';
import { useRaceReplays } from './RacePanel';
import { labHref } from './route';
import { int, labCarColor, rankText, signedPct } from './text';

/** The race the first screen plays: the leading submitted entry's first kept race. */
export function boardRaceRow(index: ShowcaseLab): ShowcaseLabRow | null {
  return (
    index.leaderboard.find((r) => r.kind === 'entry' && r.submitted) ??
    index.leaderboard.find((r) => r.submitted) ??
    null
  );
}

/** The board's column heads, in px: the room the board needs besides its rows. */
const BOARD_CHROME = 28;

/**
 * How the race and the board share the stage: beside each other (`split`) while the board's rows
 * fill its column; on a stage tall enough to leave room under them, the race above at the stage's
 * width and the board under it at its rows' height (`stack`), so no part of the stage is empty.
 */
export function boardLayout(width: number, height: number, rows: number): 'split' | 'stack' {
  if (width < 900 || height < 560 || width <= height) return 'split';
  const row = height >= 900 ? 52 : 40;
  return (height - (BOARD_CHROME + rows * row)) / width >= 0.3 ? 'stack' : 'split';
}

export function LabBoard({ index, source }: { index: ShowcaseLab; source: LabSource }) {
  const [ref, size] = useSize<HTMLElement>();
  const layout = boardLayout(size.width, size.height, index.leaderboard.length);
  return (
    <section
      className="fs fs--lab"
      aria-label="The leaderboard"
      data-testid="lab-board"
      data-layout={layout}
      ref={ref}
    >
      <div className="fs-race" data-testid="first-race">
        <BoardRace index={index} source={source} />
      </div>
      <div className="fs-side">
        <LabLeaderboard
          index={index}
          set="scoring"
          corner={
            index.demonstration ? (
              <span
                className="fs-icon fs-quiet"
                tabIndex={0}
                role="img"
                aria-label="Scripted demonstration"
                data-testid="lab-demonstration"
                {...tip(
                  'Scripted demonstration: the mock agent played these labs, not a model. The training, scoring and races are real runs.',
                  { delay: 'quick' },
                )}
              >
                <Flask aria-hidden="true" />
              </span>
            ) : null
          }
        />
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
  const race = doc.status === 'ok' && doc.data ? leadRace(doc.data) : null;
  const { both, merged } = useRaceReplays(source, race, row ? labCarColor(index, row) : null);
  if (doc.status === 'error' || both.status === 'error')
    return (
      <div className="fs-wait">
        <ErrorState
          title="Race did not load"
          error={doc.status === 'error' ? doc.error : (both as { error: Error }).error}
        />
      </div>
    );
  if (!merged?.replay || !race)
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
      // Once the reader presses inside the embed, Space plays and pauses, as on every stage.
      keyboard
      autoplay
      initialMode={{ kind: 'car', car: merged.car }}
      raceGhost={{ car: merged.ghost, label: 'STD' }}
    />
  );
}

const REF_NAME = 'Committed instinct';

/**
 * The reference row's name. Where its column cuts it (the smallest phones), it is whole in its
 * tooltip, as an entry's name is in its tag's.
 */
function RefName() {
  const ref = useRef<HTMLSpanElement>(null);
  const [cut, setCut] = useState(false);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const check = () => setCut(el.scrollWidth > el.clientWidth + 0.5);
    check();
    let live = true;
    // The name's width changes as the font arrives; the column's, as the stage does.
    void document.fonts?.ready.then(() => live && check());
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(check);
    ro?.observe(el);
    return () => {
      live = false;
      ro?.disconnect();
    };
  }, []);
  return (
    <span className="fs-ref" ref={ref} {...(cut ? { title: REF_NAME } : {})}>
      {REF_NAME}
      <span className="visually-hidden">, the reference row, no entry</span>
    </span>
  );
}

/** A row's figures as its cells write them ("None" where it has no races to count). */
export function figureTexts(r: ShowcaseLabRow, set: FigureSet) {
  const figs = figuresOf(r, set);
  return {
    races: figs ? `${figs.summary.races_finished}/${figs.summary.races}` : 'None',
    gap: figs ? signedPct(figs.summary.median_race_gap_pct) : '',
    solo: figs ? signedPct(figs.summary.median_solo_gap_pct) : '',
    exc: figs ? String(figs.summary.excursions) : '',
  };
}

/** The longest of a column's texts: in tabular figures of one format, the widest. */
export const widest = (texts: readonly string[]): string =>
  texts.reduce((a, b) => (b.length > a.length ? b : a), '');

function LabLeaderboard({
  index,
  set,
  corner,
}: {
  index: ShowcaseLab;
  set: FigureSet;
  corner: ReactNode;
}) {
  // The figures' columns are as wide as their widest figure (or their head), in every row, and
  // the entry's column takes the rest: a name is cut only when the figures leave it no room.
  const texts = index.leaderboard.map((r) => figureTexts(r, set));
  const fit = (k: keyof ReturnType<typeof figureTexts>) => widest(texts.map((t) => t[k]));
  const ranks = index.leaderboard.map((r) =>
    r.rank === null ? '' : `${r.tied ? '=' : ''}${r.rank}`,
  );
  const columns: BoardColumn[] = [
    // As wide as the widest rank ("=2") or the reference's ring.
    { id: 'rank', label: '', width: 'auto', fit: widest(ranks), align: 'end' },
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
      width: 'auto',
      fit: fit('races'),
      align: 'end',
      srLabel: 'Races finished',
    },
    {
      id: 'gap',
      label: 'Race gap',
      def: 'Median gap to the standard driver in the same car on the same race, over the races both finished the same laps of. Negative is faster.',
      width: 'auto',
      fit: fit('gap'),
      align: 'end',
      srLabel: 'Race gap',
    },
    {
      id: 'solo',
      label: 'Solo gap',
      def: 'Median lap gap to the standard driver in solo runs. Negative is faster.',
      width: 'auto',
      fit: fit('solo'),
      align: 'end',
      wide: true,
      srLabel: 'Solo lap gap',
    },
    {
      id: 'exc',
      label: 'Off track',
      def: 'The network’s off-track excursions over every solo run and race.',
      width: 'auto',
      fit: fit('exc'),
      align: 'end',
      wide: true,
      srLabel: 'Excursions',
    },
  ];
  const rows = index.leaderboard.map((r, i): BoardRowData => {
    const figs = figuresOf(r, set);
    const said = texts[i]!;
    const isRef = r.kind === 'reference';
    const rank = rankText(r);
    return {
      id: rowKey(r),
      href: labHref({ view: 'entry', lab: rowKey(r) }),
      quiet: isRef || !r.submitted,
      ...(isRef
        ? { tip: 'Reference: the driver’s own network, no entry. Open dashboard' }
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
        rank: isRef ? (
          <span className="fs-pos fs-pos--ref">
            <RefMark />
          </span>
        ) : r.rank === null ? null : r.tied ? (
          <span className="fs-pos" {...tip(rank ?? '', { delay: 'quick' })}>
            {ranks[i]}
            <span className="visually-hidden" data-testid="lab-tied">
              {rank}
            </span>
          </span>
        ) : (
          <span className="fs-pos">{ranks[i]}</span>
        ),
        entry: isRef ? (
          <RefName />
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
            {said.races}
          </span>
        ) : (
          <span className="fs-quiet">{said.races}</span>
        ),
        gap: figs ? (
          <span
            className="fs-fig"
            data-testid="lab-race-gap"
            {...tip(
              `n ${figs.raceGapN}${figs.summary.races_unequal_distance ? `, ${figs.summary.races_unequal_distance} lapped` : ''}`,
              { delay: 'quick' },
            )}
          >
            {said.gap}
          </span>
        ) : null,
        solo: figs ? (
          <span className="fs-fig" {...tip(`n ${figs.soloGapN}`, { delay: 'quick' })}>
            {said.solo}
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
            {said.exc}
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
        corner={corner}
        // The chevron's track holds the space before it: a narrow board has no column gaps.
        cornerWidth="calc(1.25rem + var(--sp-2))"
      />
    </div>
  );
}
