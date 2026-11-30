/**
 * The lab leaderboard, the first view (SPEC "The driver lab", Scoring): the bundle's leaderboard in
 * its order, ranked by races finished on the scoring set, then by the median race gap against the
 * standard driver, each entry with its harness mark and tone, its network's size and the headline
 * figures with their counts; the committed instinct where its figures place it, marked as no entry
 * and unranked; a lab that never submitted, last, as it happened. The figures switch between the
 * scoring set and the public tracks, which are reported apart; the order is always the scoring set's.
 */
import { useState } from 'react';
import { CaretRight } from '@phosphor-icons/react';
import { EntryTag, entryOf } from '../showcase/entry';
import { figuresOf, rowKey, type FigureSet, type ShowcaseLab, type ShowcaseLabRow } from './data';
import { labHref } from './route';
import {
  count,
  fieldText,
  int,
  ofN,
  openingText,
  raceCountText,
  rankText,
  REFERENCE_NAME,
  signedPct,
  widths,
} from './text';

export function LabBoard({ index }: { index: ShowcaseLab }) {
  const [set, setSet] = useState<FigureSet>('scoring');
  const s = index.scoring_set;
  const [who, what] = openingText(index);
  return (
    <div className="lb-page" data-testid="lab-board">
      <header className="lb-head">
        <div className="lb-head__lead">
          <h1 className="lb-head__title">Which agent trains the best instinct?</h1>
          <p className="lb-head__text" data-testid="lab-opening">
            {who} {what}
          </p>
          <p className="lb-head__facts">
            <span>Sim {index.sim_version}</span>
            <span>Rules {index.ruleset}</span>
          </p>
        </div>
        {index.demonstration ? (
          <p className="lb-head__note" data-testid="lab-demonstration">
            <strong>Demonstration.</strong> The scripted mock agent played these labs, not a model.
            Their training jobs, scoring and races are real runs.
          </p>
        ) : null}
      </header>

      <div className="lb-body">
        <section className="lb-board" aria-labelledby="lb-board-h">
          <header className="lb-board__head">
            <h2 className="lb-board__title" id="lb-board-h">
              Leaderboard
            </h2>
            <span className="lb-board__fact">
              Ranked by races finished on the scoring set, then by the median race gap to the
              standard driver; entries equal on both share a rank
            </span>
            <div className="seg lb-board__set" role="group" aria-label="Figures from">
              {(
                [
                  ['scoring', 'Scoring set'],
                  ['public', 'Public tracks'],
                ] as const
              ).map(([k, label]) => (
                <button
                  key={k}
                  type="button"
                  className="seg__btn"
                  aria-pressed={set === k}
                  onClick={() => setSet(k)}
                  data-testid={`lab-set-${k}`}
                >
                  {label}
                </button>
              ))}
            </div>
          </header>
          <table className="lb-table" data-testid="lab-leaderboard" data-set={set}>
            <thead>
              <tr>
                <th scope="col" className="lb-c-pos">
                  <span className="visually-hidden">Rank</span>
                </th>
                <th scope="col" className="lb-c-entry">
                  Entry
                </th>
                <th scope="col" className="lb-c-net">
                  Network
                </th>
                <th scope="col" className="lb-c-fig">
                  Races finished
                </th>
                <th scope="col" className="lb-c-fig">
                  Race gap
                  <span className="lb-th__sub">median</span>
                </th>
                <th scope="col" className="lb-c-fig lb-c-solo">
                  Solo lap gap
                  <span className="lb-th__sub">median</span>
                </th>
                <th scope="col" className="lb-c-fig lb-c-exc">
                  Excursions
                  <span className="lb-th__sub">solo + race</span>
                </th>
                <th scope="col" className="lb-c-go">
                  <span className="visually-hidden">Open</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {index.leaderboard.map((r) => (
                <Row key={rowKey(r)} row={r} set={set} />
              ))}
            </tbody>
          </table>
          <p className="lb-board__foot">
            {set === 'scoring'
              ? `Scoring set: ${s.designs.length} legal designs on ${s.tracks.map((t) => t.name).join(', ')}, drawn from the installation’s secret and shown here once every lab was scored.`
              : `Public tracks, reported apart and not ranked: ${s.public_tracks.map((t) => t.name).join(', ')}. Every agent could practise on them.`}{' '}
            Gaps are against the standard driver in the same car on the same run, over the runs both
            finished (n, under each), a race only when both covered the same laps: a race in which
            one was lapped has no gap and is counted apart, at unequal distance. A negative gap is
            faster. Excursions are the network’s off-track moments over every solo run and race. A
            measurement on these cars and tracks, not a property of a model.
          </p>
        </section>
        <ScoringSet index={index} />
      </div>
    </div>
  );
}

/** What every network was scored on, revealed now that every lab in the bundle has been scored. */
function ScoringSet({ index }: { index: ShowcaseLab }) {
  const s = index.scoring_set;
  const groups = [
    { label: 'Scoring tracks, never shown to an agent', tracks: s.tracks },
    { label: 'Public tracks, reported apart', tracks: s.public_tracks },
  ];
  return (
    <aside className="lb-set" aria-labelledby="lb-set-h" data-testid="lab-scoring-set">
      <h2 className="lb-set__title" id="lb-set-h">
        The scoring set
      </h2>
      {groups.map((g) => (
        <div key={g.label} className="lb-set__group">
          <p className="lb-set__label">{g.label}</p>
          <ul className="lb-set__list">
            {g.tracks.map((t) => (
              <li key={t.track_id}>
                <span>{t.name}</span>
              </li>
            ))}
          </ul>
        </div>
      ))}
      <div className="lb-set__group">
        <p className="lb-set__label">Each network, on each track</p>
        <p className="lb-set__text">
          {s.designs.length} legal designs, each driven {index.solo_laps} laps solo and{' '}
          {index.race_laps} laps from the back of the grid behind {fieldText(index)}, with balanced
          held. The same runs with the standard driver at the wheel are what every gap is measured
          against.
        </p>
      </div>
      <div className="lb-set__group">
        <p className="lb-set__label">The reference row</p>
        <p className="lb-set__text">
          The committed instinct of the driver, scored on the same runs and placed where its figures
          rank it. It is no entry and takes no rank.
        </p>
      </div>
    </aside>
  );
}

function Row({ row, set }: { row: ShowcaseLabRow; set: FigureSet }) {
  const figs = figuresOf(row, set);
  const unequal = figs ? raceCountText(figs.summary).unequal : null;
  const isRef = row.kind === 'reference';
  const href = labHref({ view: 'entry', lab: rowKey(row) });
  const name = isRef ? (
    <span className="lb-ref">
      <span className="lb-ref__name">{REFERENCE_NAME}</span>
      <span className="lb-ref__tag">No entry</span>
    </span>
  ) : (
    <span className="lb-ent">
      <EntryTag entry={entryOf(row.model ?? '', row.harness)} />
      {row.tied ? (
        <span className="lb-ref__tag lb-tied" data-testid="lab-tied">
          {rankText(row)}
        </span>
      ) : null}
    </span>
  );
  return (
    <tr
      className="lb-row"
      data-testid="lab-row"
      data-kind={row.kind}
      data-state={row.submitted ? 'scored' : 'not_submitted'}
      data-lab={rowKey(row)}
      data-rank={row.rank ?? ''}
      data-tied={row.tied ? 'true' : undefined}
    >
      <td className="lb-c-pos num">
        {row.rank ?? ''}
        {row.tied ? <span className="visually-hidden"> (tied)</span> : null}
      </td>
      <th scope="row" className="lb-c-entry">
        <a className="lb-row__link" href={href} data-testid="lab-row-link">
          {name}
        </a>
      </th>
      <td className="lb-c-net">
        {row.network ? (
          <span className="lb-net">
            <span className="lb-net__w num">{widths(row.network.hidden)}</span>
            <span className="lb-net__p num">{int(row.network.parameters)} parameters</span>
          </span>
        ) : (
          <span className="lb-quiet">None submitted</span>
        )}
      </td>
      {!figs ? (
        <>
          <td className="lb-c-none" colSpan={2} data-testid="lab-not-submitted">
            Not submitted, so not scored. {count(row.jobs, 'job')} and every call are in its record.
          </td>
          <td className="lb-c-solo" />
          <td className="lb-c-exc" />
        </>
      ) : (
        <>
          <td className="lb-c-fig num" data-testid="lab-races">
            {ofN(figs.summary.races_finished, figs.summary.races)}
          </td>
          <td className="lb-c-fig num" data-testid="lab-race-gap">
            <span className="lb-fig">{signedPct(figs.summary.median_race_gap_pct)}</span>
            <span className="lb-n">n {figs.raceGapN}</span>
            {unequal ? (
              <span className="lb-n lb-n--apart" data-testid="lab-unequal">
                {unequal}
              </span>
            ) : null}
          </td>
          <td className="lb-c-fig lb-c-solo num">
            <span className="lb-fig">{signedPct(figs.summary.median_solo_gap_pct)}</span>
            <span className="lb-n">n {figs.soloGapN}</span>
          </td>
          <td className="lb-c-fig lb-c-exc num" data-testid="lab-excursions">
            <span className="lb-fig">{figs.summary.excursions}</span>
            <span className="lb-n">
              {figs.summary.excursions_solo} + {figs.summary.excursions_race}
            </span>
          </td>
        </>
      )}
      <td className="lb-c-go">
        <CaretRight className="lb-row__go" aria-hidden="true" />
      </td>
    </tr>
  );
}
