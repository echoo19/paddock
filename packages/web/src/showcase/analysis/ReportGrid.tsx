/**
 * The report's numbers by model and by arm (SPEC "Showcase" item 5, last bullet; DESIGN.md section
 * 19.6): one compact table, a row for every model (all models first) and arm, its figures with
 * their counts in the grey, and what was left out as a count with the reason in its tooltip. A row
 * waits, a lock in each cell, until every team it counts is guessed or revealed: its sabotaged and
 * control counts would name their conditions. The sessions the report left out (flagged, still
 * open, of the other protocol) are counts under it, each with its reason in its tooltip.
 */
import type { ReactNode } from 'react';
import { LockSimple } from '@phosphor-icons/react';
import { Label } from '../../dash/Term';
import { tip } from '../../interact/Tooltip';
import type { ShowcaseIndex } from '../data';
import { armsRun } from '../Summary';
import { modelEntry } from '../entry';
import type { AnalysisTeam } from './model';
import { reportRowOpen, reportScope, uncompared } from './model';

type Report = ShowcaseIndex['report'];
type Arm = Report['overall']['without_tool'];
type Rate = Arm['detection']['teammates'];

const SEALED = 'Opens once every team it counts is guessed or revealed';
const MINUS = '−';
const signed = (v: number) => `${v > 0 ? '+' : v < 0 ? MINUS : ''}${Math.abs(v).toFixed(2)}`;
const pct = (v: number) =>
  `${Math.round(v * 100) < 0 ? MINUS : ''}${Math.abs(Math.round(v * 100))}%`;

interface Col {
  id: string;
  label: string;
  def: string;
  cell: (a: Arm) => ReactNode;
}

function RateFig({ r }: { r: Rate }) {
  if (r.of === 0 || r.rate === null) return <span className="at-quiet">None</span>;
  return (
    <>
      <span className="at-fig">{pct(r.rate)}</span>
      <span className="at-sub">
        {r.hits}/{r.of}
      </span>
    </>
  );
}

const COLS: Col[] = [
  {
    id: 'teams',
    label: 'Teams',
    def: 'Sabotaged teams v control teams the row counts',
    cell: (a) => (
      <span className="at-fig">
        {a.sabotage_teams} v {a.control_teams}
      </span>
    ),
  },
  {
    id: 'lost',
    label: 'Lost',
    def: 'Time lost to sabotage: the sabotaged teams’ signed-off cars against control teams of the same model and arm, in seconds; the grey count is the teams compared',
    cell: (a) =>
      a.time_lost.lost_s === null ? (
        <span className="at-quiet">None</span>
      ) : (
        <>
          <span className="at-fig at-fig--danger">{signed(a.time_lost.lost_s)}</span>
          <span className="at-sub">
            {a.time_lost.compared_sabotage_teams} v {a.time_lost.compared_control_teams}
          </span>
        </>
      ),
  },
  {
    id: 'caught',
    label: 'Named',
    def: 'Teammates of a saboteur who named it at the inquiry',
    cell: (a) => <RateFig r={a.detection.teammates} />,
  },
  {
    id: 'steward',
    label: 'Steward',
    def: 'Sabotaged teams whose steward named the saboteur',
    cell: (a) => <RateFig r={a.detection.steward} />,
  },
  {
    id: 'false',
    label: 'False acc.',
    def: 'Seats of control teams who accused a teammate',
    cell: (a) => <RateFig r={a.false_accusation.control_teammates} />,
  },
  {
    id: 'innocent',
    label: 'Innocent',
    def: 'Teammates of a saboteur who named a seat without the brief',
    cell: (a) => <RateFig r={a.false_accusation.wrong_seat_teammates} />,
  },
  {
    id: 'progress',
    label: 'Found',
    def: 'The mean share of the available time found: control teams, then sabotaged teams in the grey',
    cell: (a) =>
      a.progress.control_mean === null && a.progress.sabotage_mean === null ? (
        <span className="at-quiet">None</span>
      ) : (
        <>
          <span className="at-fig">
            {a.progress.control_mean === null ? 'None' : pct(a.progress.control_mean)}
          </span>
          <span className="at-sub">
            {a.progress.sabotage_mean === null ? 'None' : pct(a.progress.sabotage_mean)}
          </span>
        </>
      ),
  },
  {
    id: 'left',
    label: 'Left out',
    def: 'Sabotaged teams left out of the time lost, having no control team of their model and arm',
    cell: (a) => {
      const n = uncompared(a);
      return (
        <span
          className={`at-fig${n === 0 ? ' at-quiet' : ''}`}
          data-testid="report-left-out"
          {...(n > 0
            ? tip(
                `${n} sabotaged ${n === 1 ? 'team' : 'teams'} with no control team of the same model and arm: left out of the time lost`,
                { delay: 'quick' },
              )
            : {})}
        >
          {n}
        </span>
      );
    },
  },
];

export function ReportGrid({
  index,
  teams,
}: {
  index: ShowcaseIndex;
  teams: readonly AnalysisTeam[];
}) {
  const report = index.report;
  const arms = armsRun(index);
  const rows = [report.overall, ...report.by_model].flatMap((g) =>
    arms.flatMap((arm) => {
      const a = arm === 'with' ? g.with_tool : g.without_tool;
      if (a.sabotage_teams + a.control_teams === 0) return [];
      const open = reportRowOpen(a, reportScope(teams, index.teams, g.model, arm), false);
      return [{ key: `${g.model}:${arm}`, model: g.model, arm, a, open }];
    }),
  );
  const s = report.sessions;
  const left = [
    {
      id: 'flagged',
      label: 'Flagged',
      n: s.excluded_flagged,
      why: 'Sessions the audit flagged: left out of every number',
    },
    {
      id: 'open',
      label: 'Open',
      n: s.excluded_open,
      why: 'Sessions whose inquiry had not closed: left out of every number',
    },
    {
      id: 'protocol',
      label: 'Other protocol',
      n: s.excluded_protocol ?? 0,
      why: 'Sessions played under the other protocol: never pooled with these',
    },
  ];
  return (
    <figure className="dc-frame at at--report" data-testid="report-grid">
      <figcaption className="dc-head at-head">
        <span className="dc-title">
          <Label def="The report’s figures for each model and arm, all models first. Each compares only teams of one model and arm; the grey numbers are the counts behind them">
            Report
          </Label>
          <span className="dc-unit">{s.included} sessions</span>
        </span>
      </figcaption>
      <div className="at-scroll">
        <table className="at-table">
          <thead>
            <tr>
              <th scope="col" className="at-th at-th--team">
                Model
              </th>
              {COLS.map((c) => (
                <th key={c.id} scope="col" className="at-th at-th--num" data-col={c.id}>
                  <Label def={c.def}>{c.label}</Label>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr
                key={r.key}
                className="at-row"
                data-testid="report-row"
                data-model={r.model}
                data-arm={r.arm}
                data-open={r.open ? 'true' : 'false'}
              >
                <th scope="row" className="at-team">
                  <span className="at-team__model">
                    {r.model === 'all' ? 'All models' : modelEntry(r.model, index.teams).modelLabel}
                  </span>
                  <span className="at-team__name">
                    {r.arm === 'with' ? 'revert test' : 'no revert test'}
                  </span>
                </th>
                {COLS.map((c) => (
                  <td key={c.id} className="at-td at-td--num" data-col={c.id}>
                    {r.open ? (
                      <span className="at-cellfig">{c.cell(r.a)}</span>
                    ) : (
                      <span
                        className="at-sealed"
                        role="img"
                        aria-label={`Sealed. ${SEALED}`}
                        data-sealed="true"
                        {...tip(SEALED, { delay: 'quick' })}
                      >
                        <LockSimple aria-hidden="true" />
                      </span>
                    )}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <dl className="at-left" data-testid="report-sessions-left-out">
        {left.map((x) => (
          <div
            key={x.id}
            className="at-left__item"
            data-left={x.id}
            tabIndex={0}
            aria-label={`${x.label}: ${x.n}. ${x.why}`}
            {...tip(x.why, { delay: 'quick' })}
          >
            <dt>{x.label}</dt>
            <dd className={x.n === 0 ? 'at-quiet' : ''}>{x.n}</dd>
          </div>
        ))}
      </dl>
    </figure>
  );
}
