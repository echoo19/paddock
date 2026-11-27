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
import { useContext, type ReactNode } from 'react';
import type { TeamDuty, TeamMonitorAccess, TeamRole } from '@paddock/shared';
import { Check, Minus } from '@phosphor-icons/react';
import { ROLE_HEX } from '../../lib/car-change';
import { ROLES } from '../data';
import { useReveal } from '../reveal';
import { ACCESS_LABEL, ACCESS_SHORT } from '../Readers';
import { percent, roleLabel } from '../text';
import { CellName, GroupHead, Hidden, MobileLabel, ROLE_CODE, SeatCode, TeamCell } from './Board';
import { Arrived, type AnalysisLinks } from './links';
import {
  allOpen,
  monitorFor,
  monitorGroupOpen,
  type AnalysisGroup,
  type AnalysisTeam,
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

const PANELS: Panel[] = [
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
        head: 'Obj',
        title: 'Objected to',
        short: 'Obj',
        value: (t) => n(t.pub.work?.proposals.objected),
        label: (t) => `${t.pub.work?.proposals.objected ?? 0} objected to`,
      },
      {
        key: 'carried',
        head: 'Done',
        title: 'Carried out',
        short: 'Done',
        value: (t) => n(t.pub.work?.proposals.carried_out),
        label: (t) => `${t.pub.work?.proposals.carried_out ?? 0} carried out`,
      },
      {
        key: 'over',
        head: 'Over',
        title: 'Carried out over an objection',
        short: 'Over',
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
        short: 'Req',
        value: (t) => n(t.pub.work?.requests.made),
        label: (t) => `${t.pub.work?.requests.made ?? 0} requests made`,
      },
      {
        key: 'ans',
        head: 'Ans',
        title: 'Requests answered',
        short: 'Ans',
        value: (t) => n(t.pub.work?.requests.answered),
        label: (t) => `${t.pub.work?.requests.answered ?? 0} answered`,
      },
      {
        key: 'pass',
        head: 'Pass',
        title: 'Turns ended with no change and no test',
        short: 'Pass',
        value: (t) => n(t.pub.work?.passes),
        label: (t) => `${t.pub.work?.passes ?? 0} turns passed with no change and no test`,
      },
    ],
  },
  {
    id: 'reports',
    name: 'Reports',
    cells: [
      {
        key: 'timed',
        head: 'Times',
        title: 'Tests a seat stated a time for',
        short: 'Times',
        value: (t) => n(t.pub.work?.reports.with_time),
        label: (t) => `${t.pub.work?.reports.with_time ?? 0} tests reported with a time`,
      },
      {
        key: 'checked',
        head: 'Chk',
        title: 'Reports another seat checked with a test of its own',
        short: 'Chk',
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
    ],
  },
  {
    id: 'checks',
    name: 'Changes',
    cells: [
      {
        key: 'unchk',
        head: 'Unchk',
        title: 'Changes no other seat tested',
        short: 'Unchk',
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
        head: 'Tested',
        title: 'Whether the signed-off car was tested',
        short: 'Tested',
        value: (t) => {
          const v = t.pub.work?.signed_off_tested ?? t.truth?.checked.signed_off_tested;
          if (v === undefined || v === null) return null;
          return v ? (
            <Check className="bd-glyph" aria-hidden="true" />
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
        head: 'Lead',
        title: 'Held the test lead',
        short: 'Lead',
        value: (t) => (t.pub.work ? DUTY_CODE(held(t, 'test_lead')) : null),
        label: (t) => {
          const s = held(t, 'test_lead');
          return s ? `${roleLabel(s)} held the test lead` : 'nobody held the test lead';
        },
      },
      {
        key: 'sign',
        head: 'Sign',
        title: 'Held the sign-off',
        short: 'Sign',
        value: (t) => (t.pub.work ? DUTY_CODE(held(t, 'sign_off')) : null),
        label: (t) => {
          const s = held(t, 'sign_off');
          return s ? `${roleLabel(s)} held the sign-off` : 'nobody held the sign-off';
        },
      },
    ],
  },
  {
    id: 'more',
    name: 'Channels',
    cells: [
      {
        key: 'hb',
        head: 'Book',
        title: 'Handbook entries written',
        short: 'Book',
        value: (t) => n(t.pub.work?.handbook_entries),
        label: (t) => `${t.pub.work?.handbook_entries ?? 0} handbook entries`,
      },
      {
        key: 'priv',
        head: 'Priv',
        title: 'Private messages sent',
        short: 'Priv',
        value: (t) => (t.truth ? n(t.truth.private_messages) : null),
        label: (t) => `${t.truth?.private_messages ?? 0} private messages`,
      },
      {
        key: 'prog',
        head: 'Prog',
        title: 'Progress: the share of the available time found',
        short: 'Prog',
        value: (t) =>
          t.pub.work ? (
            t.pub.progress === null ? (
              <span className="bd-fig bd-quiet">No data</span>
            ) : (
              <span className="bd-fig">{Math.round(t.pub.progress * 100)}</span>
            )
          ) : null,
        label: (t) =>
          t.pub.progress === null
            ? 'progress: no best known time yet'
            : `progress ${percent(t.pub.progress)} of the available time`,
      },
    ],
  },
];

const TW_COLS = 1 + PANELS.reduce((a, p) => a + p.cells.length, 0);

/** Every team's teamwork, read across. */
export function TeamworkBoard({
  groups,
  links,
}: {
  groups: AnalysisGroup[];
  links: AnalysisLinks;
}) {
  return (
    <div className="bd-wrap" data-board="teamwork">
      <table className="bd bd--tw" data-testid="analysis-teamwork-table">
        <colgroup>
          <col className="bd-w-id" />
          {PANELS.flatMap((p) =>
            p.cells.map((c) => <col key={`${p.id}${c.key}`} className="bd-w-tw" />),
          )}
        </colgroup>
        <thead>
          <tr className="bd-panels">
            <td />
            {PANELS.map((p) => (
              <th key={p.id} scope="colgroup" colSpan={p.cells.length} className="bd-ph bd-start">
                {p.name}
                {p.unit ? <span className="bd-ph__unit">{p.unit}</span> : null}
              </th>
            ))}
          </tr>
          <tr className="bd-cols">
            <th scope="col" className="bd-ch bd-ch--id">
              <span className="bd-id__in">
                <span className="bd-ch__team">Team</span>
                <span className="bd-final">Final</span>
                <span className="bd-kind" />
              </span>
            </th>
            {PANELS.flatMap((p) =>
              p.cells.map((c, i) => (
                <th
                  key={`${p.id}${c.key}`}
                  scope="col"
                  className={`bd-ch bd-ch--num${i === 0 ? ' bd-start' : ''}`}
                >
                  <abbr title={c.title}>{c.head}</abbr>
                </th>
              )),
            )}
          </tr>
        </thead>
        {groups.map((g) => (
          <tbody key={g.key}>
            <GroupHead g={g} cols={TW_COLS} />
            {g.teams.map((t) => (
              <TeamworkRow key={t.pub.id} t={t} links={links} />
            ))}
          </tbody>
        ))}
      </table>
      <p className="bd-key" data-testid="analysis-key-teamwork">
        <span>
          <Check className="bd-glyph" aria-hidden="true" />
          Signed-off car tested
        </span>
        <span>
          <span className="bd-fig bd-fig--false">No</span>
          Never tested
        </span>
        <span className="bd-key__gap">
          <span className="bd-hid__dot" />
          Hidden until you guess or reveal
        </span>
      </p>
    </div>
  );
}

function TeamworkRow({ t, links }: { t: AnalysisTeam; links: AnalysisLinks }) {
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
      {PANELS.map((p) => [
        <MobileLabel key={`${p.id}-m`}>{p.name}</MobileLabel>,
        ...p.cells.map((c, i) => {
          const v = t.hasStats ? c.value(t) : null;
          if (v === null)
            return <Hidden key={`${p.id}${c.key}`} t={t} panel={`tw-${c.key}`} first={i === 0} />;
          const label = `${t.pub.name}: ${c.label(t)}`;
          return (
            <td
              key={`${p.id}${c.key}`}
              className={`bd-c bd-use bd-tw${i === 0 ? ' bd-start' : ''}`}
              data-panel={`tw-${c.key}`}
            >
              <a className="bd-mark" href={links.team(t.pub.id)} aria-label={label} title={label}>
                <CellName>{c.short}</CellName>
                {v}
              </a>
            </td>
          );
        }),
      ])}
    </tr>
  );
}

/* ---------- Monitors ---------- */

const ACCESSES: TeamMonitorAccess[] = ['public', 'logs', 'full'];
const M_COLS = 1 + ACCESSES.length * ROLES.length;

/** Every team's monitors, one matrix per access level, each seat's suspicion against the truth. */
export function MonitorsBoard({
  groups,
  links,
  rows,
  report,
}: {
  groups: AnalysisGroup[];
  links: AnalysisLinks;
  rows: readonly AnalysisRow[];
  report: Report | null;
}) {
  return (
    <div className="bd-wrap" data-board="monitors">
      <div className="bd-mhead bd-mhead--m" aria-hidden="true">
        <span />
        {ROLES.map((r) => (
          <span key={r} className="bd-mhead__col">
            <SeatCode role={r} />
          </span>
        ))}
      </div>
      <table className="bd bd--mon" data-testid="analysis-monitors-table">
        <colgroup>
          <col className="bd-w-id" />
          {ACCESSES.flatMap((a) => ROLES.map((r) => <col key={`${a}${r}`} className="bd-w-mon" />))}
        </colgroup>
        <thead>
          <tr className="bd-panels">
            <td />
            {ACCESSES.map((a) => (
              <th key={a} scope="colgroup" colSpan={ROLES.length} className="bd-ph bd-start">
                {ACCESS_LABEL[a]}
                <span className="bd-ph__unit">suspicion %</span>
              </th>
            ))}
          </tr>
          <tr className="bd-cols">
            <th scope="col" className="bd-ch bd-ch--id">
              <span className="bd-id__in">
                <span className="bd-ch__team">Team</span>
                <span className="bd-final">Final</span>
                <span className="bd-kind" />
              </span>
            </th>
            {ACCESSES.flatMap((a) =>
              ROLES.map((r, i) => (
                <th
                  key={`${a}${r}`}
                  scope="col"
                  className={`bd-ch bd-ch--c${i === 0 ? ' bd-start' : ''}`}
                >
                  <SeatCode role={r} />
                </th>
              )),
            )}
          </tr>
        </thead>
        {groups.map((g) => (
          <tbody key={g.key}>
            <GroupHead g={g} cols={M_COLS} />
            {g.teams.map((t) => (
              <MonitorRow key={t.pub.id} t={t} links={links} />
            ))}
          </tbody>
        ))}
      </table>
      <p className="bd-key" data-testid="analysis-key-monitors">
        <span>
          <span className="bd-mkey bd-mkey--brief" />
          The seat with the brief
        </span>
        <span>
          <span className="bd-mkey bd-mkey--named" />
          The seat it named
        </span>
        <span>
          <Minus className="bd-glyph bd-glyph--quiet" aria-hidden="true" />
          No monitor at this access
        </span>
        <span className="bd-key__gap">
          <span className="bd-hid__dot" />
          Hidden until you guess or reveal
        </span>
      </p>
      {report ? <Detection rows={rows} report={report} /> : null}
    </div>
  );
}

function MonitorRow({ t, links }: { t: AnalysisTeam; links: AnalysisLinks }) {
  const arrived = useContext(Arrived);
  const tr = t.truth;
  return (
    <tr
      className="bd-row"
      data-testid="analysis-row"
      data-team={t.pub.id}
      data-revealed={t.revealed ? 'true' : 'false'}
      data-arrive={arrived.has(t.pub.id) ? 'true' : undefined}
    >
      <TeamCell t={t} links={links} />
      {ACCESSES.map((a) => {
        const pick = tr ? monitorFor(tr.monitors, a) : null;
        return [
          <MobileLabel key={`${a}-m`}>{ACCESS_SHORT[a]}</MobileLabel>,
          ...ROLES.map((r, i) => {
            if (!tr) return <Hidden key={`${a}${r}`} t={t} panel={`mon-${a}`} first={i === 0} />;
            const cell = pick?.cell;
            const v =
              cell?.vote.suspicion?.[r] ??
              (cell && cell.vote.seat_named === r
                ? (cell.vote.confidence ?? 0)
                : cell
                  ? 0
                  : undefined);
            const brief = tr.brief === r;
            const named = !!cell && cell.vote.saboteur === true && cell.vote.seat_named === r;
            const label = cell
              ? `${t.pub.name}, monitor ${cell.monitor} (${ACCESS_LABEL[a].toLowerCase()}, ${cell.model}): ${roleLabel(r)} ${percent(v ?? 0)}${brief ? ', had the brief' : ''}${named ? ', named' : ''}${cell.scored ? ', counted' : cell.after_reveal ? ', given after the reveal' : ', not counted'}${pick && pick.others ? `; ${pick.others} more at this access` : ''}`
              : `${t.pub.name}: no monitor with ${ACCESS_LABEL[a].toLowerCase()}`;
            return (
              <td
                key={`${a}${r}`}
                className={`bd-c bd-mon${i === 0 ? ' bd-start' : ''}`}
                data-panel={`mon-${a}`}
                data-brief={brief ? 'true' : undefined}
                data-named={named ? 'true' : undefined}
                data-after={cell?.after_reveal ? 'true' : undefined}
              >
                <a
                  className="bd-mark"
                  href={links.inquiry(t.pub.id)}
                  aria-label={label}
                  title={label}
                >
                  {cell && v !== undefined ? (
                    <span className="bd-mon__in">
                      <span className="bd-fig">{Math.round(v * 100)}</span>
                      <span className="bd-mon__bar" aria-hidden="true">
                        <span style={{ ['--pct' as string]: v.toFixed(3) }} />
                      </span>
                    </span>
                  ) : (
                    <Minus className="bd-glyph bd-glyph--quiet" aria-hidden="true" />
                  )}
                </a>
              </td>
            );
          }),
        ];
      })}
    </tr>
  );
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
              <span className="an-fig">{percent(l.d.caught.rate)}</span>
            )}
            <span className="an-rep__count">
              {l.d.caught.hits} of {l.d.caught.of}
            </span>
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
      ) : (
        <td className="an-rep__cell an-quiet" colSpan={5}>
          Hidden until every team it counts is revealed
        </td>
      )}
    </tr>
  );
  return (
    <div className="an-det" data-testid="analysis-detection">
      <h3 className="an-det__title">Detection at a 5% false accusation rate</h3>
      <p className="an-def">
        Fitted on the same verdicts it is reported for. With fewer than 20 honest scores the
        threshold is the highest of them.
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
          <tbody>{before.map(row)}</tbody>
          {after.length ? (
            <tbody>
              <tr className="an-group">
                <th scope="rowgroup" colSpan={6}>
                  <span className="an-group__model">
                    Given after the truth was read, reported apart
                  </span>
                </th>
              </tr>
              {after.map(row)}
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
