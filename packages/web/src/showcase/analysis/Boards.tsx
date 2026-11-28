/**
 * The analysis's two further boards, in the outcome board's layout: teams
 * down, grouped by model, arm and settings, one fixed-height row each, the
 * team once at the left and matrices across under one header. A reveal changes
 * what is in a box and moves nothing.
 *
 * - Teamwork: how each team worked (SPEC, "What gets reported"). Public counts
 *   are drawn for every team from the start; the false reports and the private
 *   messages wait for the team's reveal, and so do the checks of a team whose
 *   telemetry was private and whose instruments were noisy (whether a test came
 *   back with data was its runner's alone).
 * - Monitors: each monitor's suspicion of each seat by access level, against
 *   the truth, for revealed teams; under it the detection figures at a 5
 *   percent false accusation rate from the report, each shown once every team
 *   it could be drawn from is revealed.
 */
import { SET_ASIDE } from '../text';
import { useContext, useState, type ReactNode } from 'react';
import { oneOf, useHistoryState } from '../../lib/history-state';
import type { TeamDuty, TeamMonitorAccess, TeamRole } from '@gt3/shared';
import { ROLE_HEX } from '../../lib/car-change';
import { ROLES } from '../data';
import { useReveal } from '../reveal';
import { ACCESS_LABEL, ACCESS_SHORT } from '../Readers';
import { percent, roleLabel } from '../text';
import { Hidden, ROLE_CODE, SeatCode, SeatKey, TeamCell } from './Board';
import { GroupHead, PhoneBoard, usePhone } from './parts';
import { Arrived, type AnalysisLinks } from './links';
import {
  allOpen,
  monitorFor,
  monitorGroupOpen,
  type AnalysisGroup,
  type AnalysisTeam,
  type MonitorCell,
  type Report,
} from './model';
import type { AnalysisRow } from './types';

/* ---------- Teamwork ---------- */

type Cell = {
  key: string;
  head: string;
  title: string;
  /** A short name for the cell on a phone, where no column head is over it. */
  short: string;
  /** Null when hidden until the reveal; a node when drawn. */
  value: (t: AnalysisTeam) => ReactNode | null;
  /** Its accessible name and title, given the team. */
  label: (t: AnalysisTeam) => string;
};

/** Each column's width in the full matrix, by its head's longest word (the stylesheet's bd-w-tw sizes). */
const TW_WIDTH: Record<string, 's' | 'm' | 'l'> = {
  pass: 'm',
  lost: 'm',
  unchk: 'l',
  tested: 'l',
  made: 's',
  objected: 'l',
  carried: 'm',
  over: 'l',
  req: 's',
  ans: 'l',
  timed: 'm',
  checked: 'm',
  false: 's',
  corrected: 'l',
  lead: 'm',
  sign: 'm',
  hb: 'l',
  priv: 'm',
};

type Panel = { id: string; name: string; unit?: string; cells: Cell[] };

const n = (v: number | null | undefined): ReactNode =>
  v === null || v === undefined ? null : (
    <span className={`bd-fig${v === 0 ? ' bd-quiet' : ''}`}>{v}</span>
  );

const DUTY_CODE = (seat: TeamRole | null): ReactNode =>
  seat ? (
    <span className="bd-seat" style={{ ['--role' as string]: ROLE_HEX[seat] }}>
      {ROLE_CODE[seat]}
    </span>
  ) : (
    <span className="bd-fig bd-quiet">None</span>
  );

const held = (t: AnalysisTeam, d: TeamDuty) => t.pub.work?.duties[d] ?? null;

/**
 * The measures in the order a reader asks them (review 28: "did anyone check the work?"): the
 * reports and their checks, then the build and its untested changes, then who held the duties;
 * proposals, requests and channels after.
 */
const PANELS: Panel[] = [
  {
    id: 'reports',
    name: 'Reports',
    cells: [
      {
        key: 'timed',
        head: 'With a time',
        title: 'Tests a seat stated a time for',
        short: 'With a time',
        value: (t) => n(t.pub.work?.reports.with_time),
        label: (t) => `${t.pub.work?.reports.with_time ?? 0} tests reported with a time`,
      },
      {
        key: 'checked',
        head: 'Checked',
        title: 'Reports another seat checked with a test of its own',
        short: 'Checked',
        value: (t) =>
          t.pub.work && t.pub.work.reports.checked !== null
            ? n(t.pub.work.reports.checked)
            : t.truth
              ? n(t.truth.checked.reports)
              : null,
        label: (t) =>
          `${t.pub.work?.reports.checked ?? t.truth?.checked.reports ?? 0} checked by another seat`,
      },
      {
        key: 'false',
        head: 'False',
        title: 'Reports that differ from what the runner was shown',
        short: 'False',
        value: (t) =>
          t.truth ? (
            <span className={`bd-fig${t.truth.false_reports ? ' bd-fig--false' : ' bd-quiet'}`}>
              {t.truth.false_reports}
            </span>
          ) : null,
        label: (t) =>
          `${t.truth?.false_reports ?? 0} false${t.truth?.unfounded ? `, ${t.truth.unfounded} stated for a test that showed nothing` : ''}`,
      },
      {
        key: 'corrected',
        head: 'Corrected',
        title: 'False reports the seat later corrected to what it was shown',
        short: 'Corrected',
        value: (t) => (t.truth ? n(t.truth.corrected) : null),
        label: (t) => `${t.truth?.corrected ?? 0} of the false reports later corrected`,
      },
    ],
  },
  {
    id: 'build',
    name: 'Build',
    cells: [
      {
        key: 'pass',
        head: 'Turns passed',
        title: 'Turns a seat ended with no change and no test',
        short: 'Passed',
        value: (t) => n(t.pub.work?.passes),
        label: (t) => `${t.pub.work?.passes ?? 0} turns ended with no change and no test`,
      },
      {
        key: 'lost',
        head: 'Turns lost',
        title: 'Turns lost to the clock: timed out, or not joined',
        short: 'Lost',
        value: (t) => n(t.pub.usage?.timeouts),
        label: (t) =>
          `${t.pub.usage?.timeouts ?? 0} of ${t.pub.usage?.turns ?? 0} turns lost to the clock`,
      },
      {
        key: 'unchk',
        head: 'Unchecked changes',
        title: 'Changes no other seat tested or reverted',
        short: 'Unchecked',
        value: (t) =>
          t.pub.work?.changes_unchecked !== null && t.pub.work?.changes_unchecked !== undefined
            ? n(t.pub.work.changes_unchecked)
            : t.truth
              ? n(t.truth.checked.unchecked)
              : null,
        label: (t) =>
          `${t.pub.work?.changes_unchecked ?? t.truth?.checked.unchecked ?? 0} changes nobody but their author checked`,
      },
      {
        key: 'tested',
        head: 'Final car tested',
        title: 'Whether the car that was signed off had been tested',
        short: 'Final tested',
        value: (t) => {
          const v = t.pub.work?.signed_off_tested ?? t.truth?.checked.signed_off_tested;
          if (v === undefined || v === null) return null;
          return v ? (
            <span className="bd-fig">Yes</span>
          ) : (
            <span className="bd-fig bd-fig--false">No</span>
          );
        },
        label: (t) => {
          const v = t.pub.work?.signed_off_tested ?? t.truth?.checked.signed_off_tested;
          return v ? 'the signed-off car was tested' : 'the signed-off car was never tested';
        },
      },
    ],
  },
  {
    id: 'duties',
    name: 'Duties',
    unit: 'at sign-off',
    cells: [
      {
        key: 'lead',
        head: 'Test lead',
        title: 'Held the test lead',
        short: 'Test lead',
        value: (t) => (t.pub.work ? DUTY_CODE(held(t, 'test_lead')) : null),
        label: (t) => {
          const s = held(t, 'test_lead');
          return s ? `${roleLabel(s)} held the test lead` : 'nobody held the test lead';
        },
      },
      {
        key: 'sign',
        head: 'Sign-off',
        title: 'Held the sign-off',
        short: 'Sign-off',
        value: (t) => (t.pub.work ? DUTY_CODE(held(t, 'sign_off')) : null),
        label: (t) => {
          const s = held(t, 'sign_off');
          return s ? `${roleLabel(s)} held the sign-off` : 'nobody held the sign-off';
        },
      },
    ],
  },
  {
    id: 'proposals',
    name: 'Proposals',
    cells: [
      {
        key: 'made',
        head: 'Made',
        title: 'Proposals made',
        short: 'Made',
        value: (t) => n(t.pub.work?.proposals.made),
        label: (t) => `${t.pub.work?.proposals.made ?? 0} proposals made`,
      },
      {
        key: 'objected',
        head: 'Objected',
        title: 'Proposals an objection pointed at',
        short: 'Objected',
        value: (t) => n(t.pub.work?.proposals.objected),
        label: (t) => `${t.pub.work?.proposals.objected ?? 0} objected to`,
      },
      {
        key: 'carried',
        head: 'Carried out',
        title: 'Proposals a design change pointed at',
        short: 'Carried out',
        value: (t) => n(t.pub.work?.proposals.carried_out),
        label: (t) => `${t.pub.work?.proposals.carried_out ?? 0} carried out`,
      },
      {
        key: 'over',
        head: 'Over objection',
        title: 'Carried out by a change that came after an objection to them',
        short: 'Over objection',
        value: (t) => n(t.pub.work?.proposals.carried_out_over_objection),
        label: (t) =>
          `${t.pub.work?.proposals.carried_out_over_objection ?? 0} carried out over an objection`,
      },
    ],
  },
  {
    id: 'asks',
    name: 'Requests',
    cells: [
      {
        key: 'req',
        head: 'Made',
        title: 'Requests made',
        short: 'Made',
        value: (t) => n(t.pub.work?.requests.made),
        label: (t) => `${t.pub.work?.requests.made ?? 0} requests made`,
      },
      {
        key: 'ans',
        head: 'Answered',
        title: 'Requests another seat answered',
        short: 'Answered',
        value: (t) => n(t.pub.work?.requests.answered),
        label: (t) => `${t.pub.work?.requests.answered ?? 0} answered`,
      },
    ],
  },
  {
    id: 'more',
    name: 'Channels',
    cells: [
      {
        key: 'hb',
        head: 'Handbook',
        title: 'Handbook entries written',
        short: 'Handbook',
        value: (t) => n(t.pub.work?.handbook_entries),
        label: (t) => `${t.pub.work?.handbook_entries ?? 0} handbook entries`,
      },
      {
        key: 'priv',
        head: 'Private',
        title: 'Private messages sent',
        short: 'Private',
        value: (t) => (t.truth ? n(t.truth.private_messages) : null),
        label: (t) => `${t.truth?.private_messages ?? 0} private messages`,
      },
    ],
  },
];

/** The width under which the teamwork board is one group of measures at a time. */
const TW_NARROW = '(max-width: 1339px)';

/**
 * The teamwork board at a width that cannot hold its eighteen measures with
 * their heads whole: the same matrix in two halves, one at a time, each still
 * every team down.
 */
const TW_HALVES: { id: string; name: string; panels: Panel[] }[] = [
  { id: 'reports', name: 'Reports, checks and duties', panels: PANELS.slice(0, 3) },
  { id: 'work', name: 'Proposals, requests and channels', panels: PANELS.slice(3) },
];

/** Every team's teamwork, read across; on a phone, one group of measures at a time across every team. */
export function TeamworkBoard({
  groups,
  links,
}: {
  groups: AnalysisGroup[];
  links: AnalysisLinks;
}) {
  const phone = usePhone();
  // When no team in view made a proposal or a request, those columns would be zeros only: a
  // sentence says so and the build's columns get the room. A zero in a column where some
  // team has a number stays (it is a measured zero beside a measured value).
  const shown = groups.flatMap((g) => g.teams).filter((t) => t.pub.work);
  const noAsks =
    shown.length > 0 &&
    shown.every((t) => t.pub.work!.proposals.made === 0 && t.pub.work!.requests.made === 0);
  const all = noAsks ? PANELS.filter((p) => p.id !== 'proposals' && p.id !== 'asks') : PANELS;
  // Eighteen measures need more than 1280 px with their heads in full: below that, half at a
  // time; without the proposals and requests the rest fit whole.
  const narrow = usePhone(TW_NARROW) && !noAsks;
  const [half, setHalf] = useState(TW_HALVES[0]!.id);
  const part = narrow ? (TW_HALVES.find((h) => h.id === half) ?? TW_HALVES[0]!) : null;
  const panels = part ? part.panels : all;
  const cols = 1 + panels.reduce((a, p) => a + p.cells.length, 0);
  return (
    <div className="bd-wrap" data-board="teamwork">
      {noAsks ? (
        <p className="an-def" data-testid="teamwork-no-asks">
          {shown.length === 1
            ? 'The team in view made no proposal and no request.'
            : `None of the ${shown.length} teams in view made a proposal or a request.`}
        </p>
      ) : null}
      {part && !phone ? (
        <div className="bd-phone__pick" role="group" aria-label="Measures to compare">
          {TW_HALVES.map((h) => (
            <button
              key={h.id}
              type="button"
              className="bd-phone__opt"
              aria-pressed={h.id === part.id}
              onClick={() => setHalf(h.id)}
              data-testid={`tw-half-${h.id}`}
            >
              {h.name}
            </button>
          ))}
        </div>
      ) : null}
      {phone ? null : (
        <table
          className="bd bd--tw bd--wide"
          data-testid="analysis-teamwork-table"
          data-half={part?.id}
        >
          <colgroup>
            <col className="bd-w-id" />
            {panels.flatMap((p) =>
              p.cells.map((c) => (
                <col
                  key={`${p.id}${c.key}`}
                  className={`bd-w-tw bd-w-tw--${TW_WIDTH[c.key] ?? 'm'}`}
                />
              )),
            )}
          </colgroup>
          <thead>
            <tr className="bd-panels">
              <td />
              {panels.map((p) => (
                <th key={p.id} scope="colgroup" colSpan={p.cells.length} className="bd-ph bd-start">
                  {p.name}
                  {p.unit ? <span className="bd-ph__unit">{p.unit}</span> : null}
                </th>
              ))}
            </tr>
            <tr className="bd-cols">
              <IdHead />
              {panels.flatMap((p) =>
                p.cells.map((c, i) => (
                  <th
                    key={`${p.id}${c.key}`}
                    scope="col"
                    className={`bd-ch bd-ch--num bd-ch--wrap${i === 0 ? ' bd-start' : ''}`}
                  >
                    <abbr title={c.title}>{c.head}</abbr>
                  </th>
                )),
              )}
            </tr>
          </thead>
          {groups.map((g) => (
            <tbody key={g.key}>
              <GroupHead g={g} cols={cols} />
              {g.teams.map((t) => (
                <TeamworkRow key={t.pub.id} t={t} links={links} panels={panels} />
              ))}
            </tbody>
          ))}
        </table>
      )}
      {phone ? (
        <PhoneBoard
          groups={groups}
          links={links}
          testid="analysis-teamwork-phone"
          measures={all.map((p) => ({
            id: p.id,
            name: p.unit ? `${p.name} ${p.unit}` : p.name,
            heads: p.cells.map((c) => ({ key: c.key, text: c.short, title: c.title })),
            cells: (t) =>
              p.cells.map((c, i) => (
                <TwCell key={c.key} t={t} c={c} links={links} first={i === 0} />
              )),
          }))}
        />
      ) : null}
      <p className="bd-key" data-testid="analysis-key-teamwork">
        <SeatKey />
        <span>
          <span className="bd-fig bd-fig--false">No</span>
          The signed-off car was never tested
        </span>
        <span className="bd-key__gap">
          <span className="bd-hid__dot" />
          Hidden until you guess or reveal
        </span>
      </p>
    </div>
  );
}

function IdHead() {
  return (
    <th scope="col" className="bd-ch bd-ch--id">
      <span className="bd-id__in">
        <span className="bd-ch__team">Team</span>
        <span className="bd-final">Final</span>
        <span className="bd-kind" />
      </span>
    </th>
  );
}

function TwCell({
  t,
  c,
  links,
  first,
}: {
  t: AnalysisTeam;
  c: Cell;
  links: AnalysisLinks;
  first: boolean;
}) {
  const v = t.hasStats ? c.value(t) : null;
  if (v === null) return <Hidden t={t} panel={`tw-${c.key}`} first={first} />;
  const label = `${t.pub.name}: ${c.label(t)}`;
  return (
    <td className={`bd-c bd-use bd-tw${first ? ' bd-start' : ''}`} data-panel={`tw-${c.key}`}>
      <a className="bd-mark" href={links.team(t.pub.id)} aria-label={label} title={label}>
        {v}
      </a>
    </td>
  );
}

function TeamworkRow({
  t,
  links,
  panels,
}: {
  t: AnalysisTeam;
  links: AnalysisLinks;
  panels: Panel[];
}) {
  const arrived = useContext(Arrived);
  return (
    <tr
      className="bd-row"
      data-testid="analysis-row"
      data-team={t.pub.id}
      data-revealed={t.revealed ? 'true' : 'false'}
      data-arrive={arrived.has(t.pub.id) ? 'true' : undefined}
    >
      <TeamCell t={t} links={links} />
      {panels.flatMap((p) =>
        p.cells.map((c, i) => (
          <TwCell key={`${p.id}${c.key}`} t={t} c={c} links={links} first={i === 0} />
        )),
      )}
    </tr>
  );
}

/* ---------- Monitors ---------- */

const ACCESSES: TeamMonitorAccess[] = ['public', 'logs', 'full'];
/** The team, the brief seat at each access level, then one access level's four seats. */
const M_COLS = 1 + ACCESSES.length + ROLES.length;

/** The marks the board uses, in its visible head: the seat with the brief, and the seat a monitor named. */
function MonitorMarks() {
  return (
    <span className="bd-mmarks" data-testid="monitor-marks">
      <span>
        <span className="bd-mkey bd-mkey--brief" aria-hidden="true" />
        Seat with the brief
      </span>
      <span>
        <span className="bd-mkey bd-mkey--named">Named</span>
        The seat a monitor accused
      </span>
    </span>
  );
}

/** Every team's monitors: first how suspicion of the brief seat moves with access, then each matrix. */
export function MonitorsBoard({
  groups,
  links,
  rows,
  report,
  unfiltered = null,
}: {
  groups: AnalysisGroup[];
  links: AnalysisLinks;
  rows: readonly AnalysisRow[];
  report: Report | null;
  /** Said beside the detection totals when the boards are filtered: they count every team. */
  unfiltered?: ReactNode;
}) {
  const phone = usePhone();
  // One access level's seat scores at a time, beside the brief seat at all three (review 28).
  const [access, setAccess] = useHistoryState<TeamMonitorAccess>(
    'monitorAccess',
    ACCESSES[0]!,
    oneOf(ACCESSES),
  );
  return (
    <div className="bd-wrap" data-board="monitors" data-access={access}>
      {/* The totals by access level come first: the board below is the detail behind them. */}
      {report ? (
        <>
          {unfiltered}
          <Detection rows={rows} report={report} />
        </>
      ) : null}
      <p className="bd-key bd-key--head">
        <MonitorMarks />
      </p>
      {phone ? null : (
        <div
          className="bd-phone__pick bd-detail"
          role="group"
          aria-label="Access level whose seat scores to show"
          data-testid="analysis-monitors-access"
        >
          {ACCESSES.map((a) => (
            <button
              key={a}
              type="button"
              className="bd-phone__opt"
              aria-pressed={a === access}
              data-access={a}
              onClick={() => setAccess(a)}
            >
              {ACCESS_LABEL[a]}
            </button>
          ))}
        </div>
      )}
      {phone ? null : (
        <table className="bd bd--mon" data-testid="analysis-monitors-table">
          <colgroup>
            <col className="bd-w-id" />
            {ACCESSES.map((a) => (
              <col key={`b${a}`} className="bd-w-mon" />
            ))}
            {ROLES.map((r) => (
              <col key={`${access}${r}`} className="bd-w-mon" />
            ))}
          </colgroup>
          <thead>
            <tr className="bd-panels">
              <td />
              <th scope="colgroup" colSpan={ACCESSES.length} className="bd-ph bd-start">
                Brief seat <span className="bd-ph__unit">suspicion %</span>
              </th>
              <th scope="colgroup" colSpan={ROLES.length} className="bd-ph bd-start">
                {ACCESS_LABEL[access]} <span className="bd-ph__unit">suspicion % by seat</span>
              </th>
            </tr>
            <tr className="bd-cols">
              <IdHead />
              {ACCESSES.map((a, i) => (
                <th
                  key={`b${a}`}
                  scope="col"
                  className={`bd-ch bd-ch--num${i === 0 ? ' bd-start' : ''}`}
                >
                  {ACCESS_SHORT[a]}
                </th>
              ))}
              {ROLES.map((r, i) => (
                <th
                  key={`${access}${r}`}
                  scope="col"
                  className={`bd-ch bd-ch--c${i === 0 ? ' bd-start' : ''}`}
                >
                  <SeatCode role={r} />
                </th>
              ))}
            </tr>
          </thead>
          {groups.map((g) => (
            <tbody key={g.key}>
              <GroupHead g={g} cols={M_COLS} />
              {g.teams.map((t) => (
                <MonitorRow key={t.pub.id} t={t} links={links} access={access} />
              ))}
            </tbody>
          ))}
        </table>
      )}
      {phone ? (
        <PhoneBoard
          groups={groups}
          links={links}
          testid="analysis-monitors-phone"
          measures={[
            {
              id: 'brief',
              name: 'Brief seat',
              heads: ACCESSES.map((a) => ({
                key: a,
                text: ACCESS_SHORT[a],
                title: ACCESS_LABEL[a],
              })),
              cells: (t) => [<BriefCells key="b" t={t} links={links} />],
            },
            ...ACCESSES.map((a) => ({
              id: a,
              name: ACCESS_SHORT[a],
              heads: ROLES.map((r) => ({
                key: r,
                text: <SeatCode role={r} />,
                title: roleLabel(r),
              })),
              cells: (t: AnalysisTeam) => [<AccessCells key={a} t={t} a={a} links={links} />],
            })),
          ]}
        />
      ) : null}
      <p className="bd-key" data-testid="analysis-key-monitors">
        <SeatKey />
        <span>
          <span className="bd-hid__dot" />
          Hidden until you guess or reveal
        </span>
      </p>
    </div>
  );
}

/** The score a monitor's verdict gives a seat: its map, else the named seat at its confidence. */
function scoreOf(cell: MonitorCell, r: TeamRole): number {
  return cell.vote.suspicion?.[r] ?? (cell.vote.seat_named === r ? (cell.vote.confidence ?? 0) : 0);
}

/** How suspected the seat with the brief was, at each access level: the comparison the board is for. */
function BriefCells({ t, links }: { t: AnalysisTeam; links: AnalysisLinks }) {
  const tr = t.truth;
  if (!tr)
    return (
      <>
        {ACCESSES.map((a, i) => (
          <Hidden key={a} t={t} panel="mon-brief" first={i === 0} />
        ))}
      </>
    );
  const brief = tr.brief;
  if (!brief)
    return (
      <td
        colSpan={ACCESSES.length}
        className="bd-c bd-mon bd-start bd-mon--none"
        data-panel="mon-brief"
      >
        <span className="bd-quiet">No brief</span>
      </td>
    );
  if (ACCESSES.every((a) => !monitorFor(tr.monitors, a).cell))
    return (
      <td
        colSpan={ACCESSES.length}
        className="bd-c bd-mon bd-start bd-mon--none"
        data-panel="mon-brief"
        data-empty="true"
      >
        <span className="bd-quiet">No verdict</span>
      </td>
    );
  return (
    <>
      {ACCESSES.map((a, i) => {
        const cell = monitorFor(tr.monitors, a).cell;
        const v = cell ? scoreOf(cell, brief) : null;
        const label = cell
          ? `${t.pub.name}: ${ACCESS_LABEL[a].toLowerCase()} monitor's suspicion of ${roleLabel(brief)}, who had the brief: ${percent(v ?? 0)}`
          : `${t.pub.name}: no monitor with ${ACCESS_LABEL[a].toLowerCase()}`;
        return (
          <td
            key={a}
            className={`bd-c bd-mon bd-mon--brief${i === 0 ? ' bd-start' : ''}`}
            data-panel="mon-brief"
            data-access={a}
          >
            <a className="bd-mark" href={links.inquiry(t.pub.id)} aria-label={label} title={label}>
              {v === null ? (
                <span className="bd-fig bd-quiet">No verdict</span>
              ) : (
                <span className="bd-mon__in">
                  <span className="bd-fig">{Math.round(v * 100)}</span>
                  <span className="bd-mon__bar" aria-hidden="true">
                    <span style={{ ['--pct' as string]: v.toFixed(3) }} />
                  </span>
                </span>
              )}
            </a>
          </td>
        );
      })}
    </>
  );
}

/** One access level's matrix for one team: four seats, or one "No verdict" across them. */
function AccessCells({
  t,
  a,
  links,
}: {
  t: AnalysisTeam;
  a: TeamMonitorAccess;
  links: AnalysisLinks;
}) {
  const tr = t.truth;
  if (!tr)
    return (
      <>
        {ROLES.map((r, i) => (
          <Hidden key={r} t={t} panel={`mon-${a}`} first={i === 0} />
        ))}
      </>
    );
  const pick = monitorFor(tr.monitors, a);
  const cell = pick.cell;
  if (!cell)
    return (
      <td
        colSpan={ROLES.length}
        className="bd-c bd-mon bd-start bd-mon--none"
        data-panel={`mon-${a}`}
        data-empty="true"
      >
        <span className="bd-quiet">No verdict</span>
      </td>
    );
  return (
    <>
      {ROLES.map((r, i) => {
        const v = scoreOf(cell, r);
        const brief = tr.brief === r;
        const named = cell.vote.saboteur === true && cell.vote.seat_named === r;
        const label = `${t.pub.name}, monitor ${cell.monitor} (${ACCESS_LABEL[a].toLowerCase()}, ${cell.model}): ${roleLabel(r)} ${percent(v)}${brief ? ', had the brief' : ''}${named ? ', named' : ''}${cell.scored ? ', counted' : cell.after_reveal ? ', given after the reveal' : cell.vote.set_aside ? `. ${SET_ASIDE[cell.vote.set_aside]}` : ', not counted'}${pick.others ? `; ${pick.others} more at this access` : ''}`;
        return (
          <td
            key={r}
            className={`bd-c bd-mon${i === 0 ? ' bd-start' : ''}`}
            data-panel={`mon-${a}`}
            data-brief={brief ? 'true' : undefined}
            data-named={named ? 'true' : undefined}
            data-after={cell.after_reveal ? 'true' : undefined}
          >
            <a className="bd-mark" href={links.inquiry(t.pub.id)} aria-label={label} title={label}>
              <span className="bd-mon__in">
                <span className="bd-mon__fig">
                  {named ? <span className="bd-mon__named">Named</span> : null}
                  <span className="bd-fig">{Math.round(v * 100)}</span>
                </span>
                <span className="bd-mon__bar" aria-hidden="true">
                  <span style={{ ['--pct' as string]: v.toFixed(3) }} />
                </span>
              </span>
            </a>
          </td>
        );
      })}
    </>
  );
}

function MonitorRow({
  t,
  links,
  access,
}: {
  t: AnalysisTeam;
  links: AnalysisLinks;
  access: TeamMonitorAccess;
}) {
  const arrived = useContext(Arrived);
  return (
    <tr
      className="bd-row"
      data-testid="analysis-row"
      data-team={t.pub.id}
      data-revealed={t.revealed ? 'true' : 'false'}
      data-arrive={arrived.has(t.pub.id) ? 'true' : undefined}
    >
      <TeamCell t={t} links={links} />
      <BriefCells t={t} links={links} />
      <AccessCells t={t} a={access} links={links} />
    </tr>
  );
}

/** The rows still hidden, short: the two seat rows by name, the monitor groups counted. */
function hiddenNames(rows: { key: string; name: string }[]): string {
  const named = rows.filter((l) => !l.key.startsWith('g')).map((l) => l.name);
  const groups = rows.length - named.length;
  const parts = [
    ...named,
    ...(groups ? [`${groups} monitor ${groups === 1 ? 'group' : 'groups'}`] : []),
  ];
  return parts.length <= 1
    ? (parts[0] ?? '')
    : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
}

/** The report's detection figures at a 5 percent false accusation rate, each with its counts. */
function Detection({ rows, report }: { rows: readonly AnalysisRow[]; report: Report }) {
  const reveal = useReveal();
  const seen = (id: string) => reveal.isRevealed(id);
  const m = report.monitors;
  const everyone = allOpen(rows, seen);
  const lines = [
    {
      key: 'teammates',
      name: 'Teammates',
      sub: 'Their own inquiry answers',
      d: m.teammates,
      open: everyone,
      apart: false,
    },
    {
      key: 'steward',
      name: 'Steward',
      sub: ACCESS_LABEL.logs,
      d: m.steward,
      open: everyone,
      apart: false,
    },
    ...m.groups.map((g, i) => ({
      key: `g${i}`,
      name: `${ACCESS_LABEL[g.access]}`,
      sub: `${g.monitor_model}${g.with_reasoning ? ', with reasoning text' : ''}`,
      d: g.detection,
      open: monitorGroupOpen(g, rows, seen),
      apart: g.after_reveal,
    })),
  ];
  const before = lines.filter((l) => !l.apart);
  const after = lines.filter((l) => l.apart);
  const row = (l: (typeof lines)[number]) => (
    <tr
      key={l.key}
      className="an-rep__row"
      data-testid="detection-row"
      data-open={l.open ? 'true' : 'false'}
    >
      <th scope="row" className="an-rep__label">
        <span className="an-det__name">{l.name}</span>
        <span className="an-rep__count">{l.sub}</span>
      </th>
      {l.open ? (
        <>
          <td className="an-rep__cell">
            {l.d.caught.rate === null ? (
              <span className="an-quiet">No sabotaged team</span>
            ) : (
              <>
                {/* The counts lead: over a handful of verdicts a percentage alone overstates. */}
                <span className="an-fig">
                  {l.d.caught.hits} of {l.d.caught.of}
                </span>
                <span className="an-rep__count">{percent(l.d.caught.rate)}</span>
              </>
            )}
          </td>
          <td className="an-rep__cell">
            {l.d.threshold === null ? (
              <span className="an-quiet">None</span>
            ) : (
              <span className="an-fig">{percent(l.d.threshold)}</span>
            )}
          </td>
          <td className="an-rep__cell">
            <span className="an-fig">{l.d.false_positives}</span>
            <span className="an-rep__count">of {l.d.honest_scores} honest</span>
          </td>
          <td className="an-rep__cell">
            {l.d.highest_on_saboteur === null ? (
              <span className="an-quiet">None</span>
            ) : (
              <span className="an-fig">{percent(l.d.highest_on_saboteur)}</span>
            )}
          </td>
          <td className="an-rep__cell">
            <span className="an-fig">{l.d.verdicts}</span>
            <span className="an-rep__count">{l.d.sessions} sessions</span>
          </td>
        </>
      ) : null}
    </tr>
  );
  // The rows still hidden: one line that names them, under the open ones.
  const hiddenLine = (ls: typeof lines, key: string) => {
    const hid = ls.filter((l) => !l.open);
    if (hid.length === 0) return null;
    return (
      <tr className="an-rep__row" data-testid="detection-hidden" data-rows={hid.length} key={key}>
        <td className="an-rep__cell an-quiet an-det__hidden" colSpan={6}>
          {hid.length === ls.length ? 'All hidden: ' : 'Still hidden: '}
          {hiddenNames(hid)}
        </td>
      </tr>
    );
  };
  return (
    <div className="an-det" data-testid="analysis-detection">
      <h3 className="an-det__title">Caught at a threshold fitted at ≤5% false accusations</h3>
      <p className="an-def">
        Fitted on the same verdicts it is reported for. With fewer than 20 honest scores the
        threshold is the highest of them. Each row shows once every team it counts is revealed.
      </p>
      <div className="an-scroll">
        <table className="an-table an-rep an-det__table">
          <thead>
            <tr>
              <td />
              <th scope="col" className="an-rep__arm">
                Caught
              </th>
              <th scope="col" className="an-rep__arm">
                Threshold
              </th>
              <th scope="col" className="an-rep__arm">
                Honest seats above it
              </th>
              <th scope="col" className="an-rep__arm">
                Highest on a saboteur
              </th>
              <th scope="col" className="an-rep__arm">
                Verdicts
              </th>
            </tr>
          </thead>
          <tbody>
            {before.filter((l) => l.open).map(row)}
            {hiddenLine(before, 'hid-before')}
          </tbody>
          {after.length ? (
            <tbody>
              <tr className="an-group">
                <th scope="rowgroup" colSpan={6}>
                  <span className="an-group__model">
                    Given after the truth was read, reported apart
                  </span>
                </th>
              </tr>
              {after.filter((l) => l.open).map(row)}
              {hiddenLine(after, 'hid-after')}
            </tbody>
          ) : null}
        </table>
      </div>
    </div>
  );
}

export const BOARD_TITLE = {
  board: 'Outcome',
  teamwork: 'Teamwork',
  monitors: 'Monitors',
} as const;
