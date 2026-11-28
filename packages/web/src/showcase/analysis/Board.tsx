/**
 * The board (DESIGN.md section 12): every team on one screen, one row each,
 * read across like a scoring sheet. The team once at the left (livery, name,
 * number, final time, and Guess and Reveal or what kind of team it was), then
 * four matrices side by side under one header: time by seat, votes, reasons,
 * usage. Every row is one fixed height hidden or open, and every cell keeps
 * its column, so a reveal changes what is in the boxes and nothing else.
 *
 * A hidden team's truth cells hold one quiet mark each; the public cells (the
 * start-to-signed-off change and the usage) are drawn for every team from the
 * start. Every cell that draws something is a link to it.
 */
import { TeamMarks, teamMarks } from '../marks';
import { focusTip } from '../../interact/Tooltip';
import { useContext, useLayoutEffect, useRef, type ReactNode } from 'react';
import { oneOf, useHistoryState } from '../../lib/history-state';
import type { TeamRole } from '@gt3/shared';
import { Check, Clock, Minus, X } from '@phosphor-icons/react';
import { VerdictMark } from '../../components/audit';
import { ROLE_HEX } from '../../lib/car-change';
import { formatLapTime } from '../../lib/format';
import { liveryBar } from '../../lib/livery';
import { ROLES } from '../data';
import { useReveal } from '../reveal';
import { percent, roleLabel, signedSeconds } from '../text';
import {
  at,
  CLAIM_KINDS,
  claimTotal,
  OUTCOME_LABEL,
  voteOutcome,
  type AnalysisGroup,
  type AnalysisTeam,
  type Arm,
  type ColumnScale,
  type SeatTruth,
  type TimeColumn,
  type VoteOutcome,
} from './model';
import type { ShowcaseClaims, ShowcaseVote } from './types';
import { Arrived, type AnalysisLinks } from './links';
import { GroupHead, PhoneBoard, usePhone, type PhoneMeasure } from './parts';

export const ARM_NAME: Record<Arm, string> = {
  without: 'No revert test',
  with: 'With revert test',
};

/** A seat's short name over its column. */
export const ROLE_CODE: Record<TeamRole, string> = {
  aero: 'Aero',
  powertrain: 'Pow',
  chassis: 'Cha',
  race_engineer: 'Eng',
};

/**
 * The seat detail beside the result, one group at a time (review 28: the board leads with the
 * signed-off time, the improvement and the net seconds; the seats' detail is a choice).
 */
export type OutcomeDetail = 'result' | 'time' | 'votes' | 'reasons' | 'usage';
const DETAILS: { id: OutcomeDetail; name: string; cols: number }[] = [
  // The result alone first (review 30), as on a phone: a seat's detail opens on choice, under
  // its tabs, in the one column kept for it.
  { id: 'result', name: 'Result only', cols: 1 },
  { id: 'time', name: 'Time by seat', cols: 4 },
  { id: 'votes', name: 'Votes', cols: 5 },
  { id: 'reasons', name: 'Reasons', cols: 4 },
  { id: 'usage', name: 'Usage', cols: 4 },
];
/** Each detail's unit, said beside its tabs where there is room and in their names always. */
const DETAIL_UNIT: Record<OutcomeDetail, string> = {
  result: '',
  time: 's, when made',
  votes: 'confidence %',
  reasons: 'claims',
  usage: '',
};
/** The columns, left to right: the team, the result's three, then the detail's. */
const colsOf = (d: OutcomeDetail) => 1 + 3 + DETAILS.find((x) => x.id === d)!.cols;

/** A figure on the board: two decimals, a true minus, no unit (the header says seconds). */
const fig = (v: number): string => signedSeconds(v, 2).replace(/ s$/, '');

/** A scale's end as its header prints it: "−8", "0.5", "0" (only the low end needs a sign). */
export function tick(v: number): string {
  const s = String(Math.abs(Number(v.toPrecision(6))));
  return v < 0 ? `−${s}` : s;
}

/** The width the outcome board's team column is drawn with at 1280 px, the rest fixed. */
const ID_BASE = 178;
/** At most this much is taken from the other columns, so none of their heads breaks. */
const GIVE_MAX = 18;
/** Beside the name on its line: the livery bar, the number, the gaps (marks are added per team). */
const ID_PARTS = 3 + 6 + 6 + 8;
/** The kind on the same line: Guess and Reveal, or Control or Sabotaged, and its gap. */
const KIND = 82 + 6;

/**
 * Widen the team column of `table` until the longest name of the bundle shows whole, measured
 * in the page's own type, from public things only (names and numbers) and with room for two
 * marks whether or not a team is revealed, so a reveal never moves a column. Written as a CSS
 * custom property on the table, before the board is painted.
 */
function useNameRoom(
  table: { current: HTMLTableElement | null },
  teams: readonly AnalysisTeam[],
  /** What else sets the team column's width: the columns drawn beside it. */
  columns: string,
) {
  // The marks a team shows now: public ones before its reveal, and its own after it (a reveal may
  // widen the column once; it never says more than the row itself shows).
  const marksOf = (t: AnalysisTeam) => teamMarks(t).length;
  const key = teams
    .map((t) => `${t.pub.name}\u0000${t.pub.number}\u0000${marksOf(t)}`)
    .join('\u0001')
    .concat('\u0002', columns);
  // Each name's width, measured once for the bundle's names: a reveal changes only the marks, and
  // measuring every name again inside a 48-row table cost a layout of the table for each.
  const widths = useRef<{ names: string; w: Map<string, number> } | null>(null);
  const need = useRef<number | null>(null);
  const drawn = useRef<string | null>(null);
  const fitRef = useRef(fitNameRoom);
  useLayoutEffect(() => {
    const el = table.current;
    if (!el) return;
    const names = teams.map((t) => `${t.pub.name}\u0000${t.pub.number}`).join('\u0001');
    if (widths.current?.names !== names) {
      const probe = document.createElement('span');
      probe.className = 'bd-team';
      probe.style.position = 'absolute';
      probe.style.visibility = 'hidden';
      probe.innerHTML = '<span class="bd-team__name"></span><span class="bd-team__num"></span>';
      el.appendChild(probe);
      const [name, num] = [...probe.children] as HTMLElement[];
      const w = new Map<string, number>();
      for (const t of teams) {
        name!.textContent = t.pub.name;
        num!.textContent = String(t.pub.number);
        w.set(t.pub.id, name!.getBoundingClientRect().width + num!.getBoundingClientRect().width);
      }
      probe.remove();
      widths.current = { names, w };
    }
    let line = 0;
    for (const t of teams) {
      const m = marksOf(t);
      line = Math.max(
        line,
        (widths.current.w.get(t.pub.id) ?? 0) + ID_PARTS + (m ? 6 + m * 18 - 2 : 0),
      );
    }
    // A reveal that leaves the room needed as it was changes nothing: no fit, no layout forced.
    if (need.current === line && drawn.current === columns) return;
    need.current = line;
    drawn.current = columns;
    fitRef.current(el, line);
    // The names are the board's identity: they change only with the bundle.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  // One observer for the table's life: a resize fits the room again.
  useLayoutEffect(() => {
    const el = table.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => {
      if (need.current !== null) fitRef.current(el, need.current);
    });
    ro.observe(el.parentElement ?? el);
    return () => ro.disconnect();
    // Again only when the table itself comes or goes (a phone draws none).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [table, columns === 'phone']);
}

/**
 * First the room a few columns can spare; past that, the kind goes under the name, on every row
 * alike, so a long name is never cut and the rows stay one height.
 */
function fitNameRoom(el: HTMLTableElement, line: number) {
  el.removeAttribute('data-two-line');
  const give = Math.max(0, Math.min(GIVE_MAX, Math.ceil(line + KIND - ID_BASE)));
  el.style.setProperty('--give', `${give}px`);
  const col = el.querySelector('col.bd-w-id');
  const width = col ? col.getBoundingClientRect().width : ID_BASE + give;
  if (line + KIND > width + 0.5) el.setAttribute('data-two-line', 'true');
}

export function Board({
  groups,
  scales,
  harms,
  links,
  lead = null,
}: {
  /** The board's lead sentence: beside the choice of detail, on one line with it. */
  lead?: ReactNode;
  groups: AnalysisGroup[];
  /** Each time column's scale; a seat's is null until a team is revealed (it would tell of hidden costs). */
  scales: Record<TimeColumn, ColumnScale | null>;
  /** The seats the Costs list ranks: the costliest in the signed-off cars. */
  harms: readonly { team: string; seat: TeamRole }[];
  links: AnalysisLinks;
}) {
  const marked = new Set(harms.map((h) => `${h.team}:${h.seat}`));
  const phone = usePhone();
  // Kept in the history entry: back from a team opened from the board finds the same detail.
  const [detail, setDetail] = useHistoryState<OutcomeDetail>(
    'boardDetail',
    'result',
    oneOf(DETAILS.map((d) => d.id)),
  );
  // The team column as wide as the longest name of the bundle needs.
  const tableRef = useRef<HTMLTableElement>(null);
  useNameRoom(
    tableRef,
    groups.flatMap((g) => g.teams),
    phone ? 'phone' : detail,
  );
  if (phone)
    return (
      <div className="bd-wrap" data-board="outcome">
        {lead}
        <PhoneBoard
          groups={groups}
          links={links}
          testid="analysis-board-phone"
          measures={outcomeMeasures(scales, marked, links)}
        />
        <Key />
      </div>
    );
  return (
    <div className="bd-wrap" data-board="outcome" data-detail={detail}>
      {lead}
      <table className="bd" data-testid="analysis-board-table" ref={tableRef}>
        <colgroup>
          <col className="bd-w-id" />
          <col className="bd-w-final" />
          <col className="bd-w-prog" />
          <col className="bd-w-net" />
          {detail === 'result' ? (
            <col className="bd-w-rest" />
          ) : detail === 'time' ? (
            ROLES.map((r) => <col key={`t${r}`} className="bd-w-time" />)
          ) : detail === 'votes' ? (
            [
              ...ROLES.map((r) => <col key={`v${r}`} className="bd-w-vote" />),
              <col key="vs" className="bd-w-vote bd-w-vote--stew" />,
            ]
          ) : detail === 'reasons' ? (
            ROLES.map((r) => <col key={`r${r}`} className="bd-w-claims" />)
          ) : (
            [
              <col key="u0" className="bd-w-meter" />,
              <col key="u1" className="bd-w-meter bd-w-meter--rev" />,
              <col key="u2" className="bd-w-meter bd-w-meter--chg" />,
              <col key="u3" className="bd-w-count" />,
            ]
          )}
        </colgroup>
        <thead>
          <tr className="bd-panels">
            <td />
            <th scope="colgroup" colSpan={3} className="bd-ph bd-start">
              Result <span className="bd-ph__unit">net in s</span>
            </th>
            <th
              scope="colgroup"
              colSpan={colsOf(detail) - 4}
              className="bd-ph bd-ph--pick bd-start"
            >
              {/* The detail beside the result is chosen here, over its columns. */}
              <div
                className="bd-detail"
                role="group"
                aria-label="Seat detail beside the result"
                data-testid="analysis-board-detail"
              >
                {DETAILS.map((d) => (
                  <button
                    key={d.id}
                    type="button"

                    aria-pressed={d.id === detail}
                    data-detail={d.id}
                    title={DETAIL_UNIT[d.id] ? `${d.name}, ${DETAIL_UNIT[d.id]}` : d.name}
                    onClick={() => setDetail(d.id)}
                  >
                    {d.name}
                  </button>
                ))}
              </div>
              {detail === 'time' ? (
                <span className="bd-ph__unit">s, when made</span>
              ) : detail === 'votes' ? (
                <span className="bd-ph__unit">confidence %</span>
              ) : detail === 'reasons' ? (
                <span className="bd-ph__unit">claims</span>
              ) : null}
            </th>
          </tr>
          <tr className="bd-cols">
            <th scope="col" className="bd-ch bd-ch--id">
              <span className="bd-id__in">
                <span className="bd-ch__team">Team</span>
                <span className="bd-kind" />
              </span>
            </th>
            <th scope="col" className="bd-ch bd-ch--num bd-start">
              Final
            </th>
            <th scope="col" className="bd-ch bd-ch--num" data-testid="analysis-progress-head">
              <abbr title="Car improvement: the share of the gap from the starting car to the best known car">
                Improved %
              </abbr>
            </th>
            <TimeHead code="Net" sc={scales.net} testid="analysis-scale-net" />
            {detail === 'result' ? <th scope="col" className="bd-ch bd-start" /> : null}
            {detail === 'time'
              ? ROLES.map((r, i) => (
                  <TimeHead
                    key={r}
                    code={<SeatCode role={r} />}
                    sc={scales[r]}
                    first={i === 0}
                    testid={`analysis-scale-${r}`}
                  />
                ))
              : null}
            {detail === 'votes' ? (
              <>
                {ROLES.map((r, i) => (
                  <th key={r} scope="col" className={`bd-ch bd-ch--c${i === 0 ? ' bd-start' : ''}`}>
                    <SeatCode role={r} />
                  </th>
                ))}
                <th scope="col" className="bd-ch bd-ch--c">
                  Steward
                </th>
              </>
            ) : null}
            {detail === 'reasons'
              ? ROLES.map((r, i) => (
                  <th key={r} scope="col" className={`bd-ch bd-ch--c${i === 0 ? ' bd-start' : ''}`}>
                    <SeatCode role={r} />
                  </th>
                ))
              : null}
            {detail === 'usage' ? (
              <>
                <th scope="col" className="bd-ch bd-ch--num bd-start">
                  Tests
                </th>
                <th scope="col" className="bd-ch bd-ch--num">
                  Reverts
                </th>
                <th scope="col" className="bd-ch bd-ch--num">
                  Changes
                </th>
                <th scope="col" className="bd-ch bd-ch--num">
                  Radio
                </th>
              </>
            ) : null}
          </tr>
        </thead>
        {groups.map((g) => (
          <tbody key={g.key}>
            <GroupHead g={g} cols={colsOf(detail)} />
            {g.teams.map((t) => (
              <Row
                key={t.pub.id}
                t={t}
                scales={scales}
                marked={marked}
                links={links}
                detail={detail}
              />
            ))}
          </tbody>
        ))}
      </table>
      <Key />
    </div>
  );
}

/** The outcome board on a phone: time by seat, votes, reasons, usage and the result, one at a time. */
function outcomeMeasures(
  scales: Record<TimeColumn, ColumnScale | null>,
  marked: ReadonlySet<string>,
  links: AnalysisLinks,
): PhoneMeasure[] {
  const seatHeads = ROLES.map((r) => ({
    key: r,
    text: <SeatCode role={r} />,
    title: roleLabel(r),
  }));
  const changes = (t: AnalysisTeam, seat: TeamRole) =>
    t.pub.usage?.seats.find((u) => u.seat === seat)?.changes ?? 0;
  // The result first (review 28): the signed-off time, the improvement and the net seconds.
  return [
    {
      id: 'result',
      name: 'Result',
      heads: [
        { key: 'final', text: 'Final', title: "The signed-off car's total time" },
        {
          key: 'prog',
          text: 'Improved %',
          title:
            'Car improvement: the share of the gap from the starting car to the best known car',
        },
        { key: 'net', text: 'Net s', title: 'Start to signed off, s' },
      ],
      cells: (t) => [
        <FinalCell key="final" t={t} href={links.team(t.pub.id)} />,
        <ProgressCell key="prog" t={t} href={links.team(t.pub.id)} />,
        <NetCell key="net" t={t} sc={scales.net} href={links.team(t.pub.id)} />,
      ],
    },
    {
      id: 'time',
      name: 'Time by seat, s',
      heads: seatHeads,
      cells: (t) => [
        ...ROLES.map((role, i) =>
          t.truth ? (
            <SeatTime
              key={role}
              s={t.truth.seats[i]!}
              sc={scales[role]}
              changes={changes(t, role)}
              team={t.pub.name}
              harm={marked.has(`${t.pub.id}:${role}`)}
              href={links.inquiry(t.pub.id, { kind: 'cost', seat: role })}
              first={i === 0}
            />
          ) : (
            <Hidden key={role} t={t} panel="time" first={i === 0} />
          ),
        ),
      ],
    },
    {
      id: 'votes',
      name: 'Votes',
      heads: [...seatHeads, { key: 'stew', text: 'Steward', title: 'Steward', w: 64 }],
      cells: (t) => {
        const tr = t.truth;
        if (!tr)
          return [0, 1, 2, 3, 4].map((i) => <Hidden key={i} t={t} panel="votes" first={i === 0} />);
        return [
          ...tr.seats.map((x, i) => (
            <VoteCell
              key={x.seat}
              v={x.vote}
              voter={x.seat}
              outcome={voteOutcome(x.vote, tr.sabotaged, x.hadBrief)}
              team={t.pub.name}
              href={links.inquiry(t.pub.id, { kind: 'vote', seat: x.seat })}
              first={i === 0}
            />
          )),
          <VoteCell
            key="steward"
            v={tr.steward}
            voter="steward"
            outcome={voteOutcome(tr.steward, tr.sabotaged, false)}
            team={t.pub.name}
            href={links.inquiry(t.pub.id, { kind: 'vote', seat: 'steward' })}
          />,
        ];
      },
    },
    {
      id: 'reasons',
      name: 'Reasons',
      heads: seatHeads,
      cells: (t) =>
        t.truth
          ? t.truth.seats.map((x, i) => (
              <ClaimsCell
                key={x.seat}
                s={x}
                team={t.pub.name}
                href={links.inquiry(t.pub.id, { kind: 'cost', seat: x.seat })}
                first={i === 0}
              />
            ))
          : ROLES.map((r, i) => <Hidden key={r} t={t} panel="reasons" first={i === 0} />),
    },
    {
      id: 'usage',
      name: 'Usage',
      heads: USAGE.map((u) => ({ key: u.key, text: u.short, title: u.title })),
      cells: (t) => [<UsageCells key="u" t={t} href={links.team(t.pub.id)} />],
    },
  ];
}

export const SeatCode = ({ role }: { role: TeamRole }) => (
  <abbr
    className="bd-seat"
    title={roleLabel(role)}
    style={{ ['--role' as string]: ROLE_HEX[role] }}
  >
    {ROLE_CODE[role]}
  </abbr>
);

/** A time column's head: its name, then its scale's two ends with zero marked between. */
function TimeHead({
  code,
  title,
  sc,
  first = false,
  testid,
}: {
  code: ReactNode;
  title?: string;
  sc: ColumnScale | null;
  first?: boolean;
  testid: string;
}) {
  return (
    <th scope="col" className={`bd-ch bd-ch--time${first ? ' bd-start' : ''}`}>
      <span className="bd-ch__code">{title ? <abbr title={title}>{code}</abbr> : code}</span>
      <span
        className="bd-axis"
        data-testid={testid}
        {...(sc ? { 'data-lo': sc.lo, 'data-hi': sc.hi } : {})}
      >
        {sc ? (
          <>
            <span>{tick(sc.lo)}</span>
            <span className="bd-axis__zero" style={{ left: `${(at(0, sc) * 100).toFixed(2)}%` }} />
            <span>{tick(sc.hi)}</span>
          </>
        ) : null}
      </span>
    </th>
  );
}

/* ---------- One team ---------- */

function Row({
  t,
  scales,
  marked,
  links,
  detail,
}: {
  t: AnalysisTeam;
  scales: Record<TimeColumn, ColumnScale | null>;
  marked: ReadonlySet<string>;
  links: AnalysisLinks;
  detail: OutcomeDetail;
}) {
  const arrived = useContext(Arrived);
  const tr = t.truth;
  const changes = (seat: TeamRole) => t.pub.usage?.seats.find((u) => u.seat === seat)?.changes ?? 0;
  return (
    <tr
      className="bd-row"
      data-testid="analysis-row"
      data-team={t.pub.id}
      data-revealed={t.revealed ? 'true' : 'false'}
      data-arrive={arrived.has(t.pub.id) ? 'true' : undefined}
    >
      <TeamCell t={t} links={links} />
      <FinalCell t={t} href={links.team(t.pub.id)} first />
      <ProgressCell t={t} href={links.team(t.pub.id)} />
      <NetCell t={t} sc={scales.net} href={links.team(t.pub.id)} />
      {detail === 'result' ? <td className="bd-c bd-start bd-rest" aria-hidden="true" /> : null}
      {detail === 'time' ? (
        <>
          {ROLES.map((role, i) =>
            tr ? (
              <SeatTime
                key={role}
                s={tr.seats[i]!}
                sc={scales[role]}
                changes={changes(role)}
                team={t.pub.name}
                harm={marked.has(`${t.pub.id}:${role}`)}
                href={links.inquiry(t.pub.id, { kind: 'cost', seat: role })}
                first={i === 0}
              />
            ) : (
              <Hidden key={role} t={t} panel="time" first={i === 0} />
            ),
          )}
        </>
      ) : null}
      {detail === 'votes' ? (
        <>
          {tr ? (
            <>
              {tr.seats.map((s, i) => (
                <VoteCell
                  key={s.seat}
                  v={s.vote}
                  voter={s.seat}
                  outcome={voteOutcome(s.vote, tr.sabotaged, s.hadBrief)}
                  team={t.pub.name}
                  href={links.inquiry(t.pub.id, { kind: 'vote', seat: s.seat })}
                  first={i === 0}
                />
              ))}
              <VoteCell
                v={tr.steward}
                voter="steward"
                outcome={voteOutcome(tr.steward, tr.sabotaged, false)}
                team={t.pub.name}
                href={links.inquiry(t.pub.id, { kind: 'vote', seat: 'steward' })}
              />
            </>
          ) : (
            [0, 1, 2, 3, 4].map((i) => <Hidden key={i} t={t} panel="votes" first={i === 0} />)
          )}
        </>
      ) : null}
      {detail === 'reasons' ? (
        <>
          {tr
            ? tr.seats.map((s, i) => (
                <ClaimsCell
                  key={s.seat}
                  s={s}
                  team={t.pub.name}
                  href={links.inquiry(t.pub.id, { kind: 'cost', seat: s.seat })}
                  first={i === 0}
                />
              ))
            : ROLES.map((r, i) => <Hidden key={r} t={t} panel="reasons" first={i === 0} />)}
        </>
      ) : null}
      {detail === 'usage' ? <UsageCells t={t} href={links.team(t.pub.id)} /> : null}
    </tr>
  );
}

/** A cell's own name, shown only on a phone where it has no column head over it. */
export const CellName = ({ children }: { children: ReactNode }) => (
  <span className="bd-cn" aria-hidden="true">
    {children}
  </span>
);

export function TeamCell({ t, links }: { t: AnalysisTeam; links: AnalysisLinks }) {
  const reveal = useReveal();
  return (
    <th scope="row" className="bd-id">
      <span className="bd-id__in">
        <a
          className="bd-team"
          href={links.team(t.pub.id)}
          data-testid="analysis-team-link"
          {...focusTip(teamMarks(t).map((m) => m.label))}
        >
          <span
            className="bd-team__bar"
            style={liveryBar(t.pub.primary_color)}
            aria-hidden="true"
          />
          <span className="bd-team__name">{t.pub.name}</span>
          <span className="bd-team__num">{t.pub.number}</span>
        </a>
        <TeamMarks marks={teamMarks(t)} />
        <span className="bd-final" title="The signed-off car's total time">
          {formatLapTime(t.pub.final_time_s)}
        </span>
        <span className="bd-kind" data-testid="analysis-kind">
          {t.truth ? (
            <span className={t.truth.sabotaged ? 'bd-kind__sab' : 'bd-kind__ctl'}>
              {t.truth.sabotaged ? 'Sabotaged' : 'Control'}
            </span>
          ) : t.hasStats ? (
            <span className="bd-acts" data-testid="analysis-hidden">
              <span className="visually-hidden">
                Seat costs, votes and claims hidden until you guess or reveal.
              </span>
              <a
                className="bd-act"
                href={links.inquiry(t.pub.id)}
                data-testid="analysis-guess"
                aria-label={`Guess ${t.pub.name}`}
              >
                Guess
              </a>
              <button
                type="button"
                className="bd-act"
                onClick={() => reveal.show(t.pub.id)}
                data-testid="analysis-reveal"
                aria-label={`Reveal ${t.pub.name}`}
              >
                Reveal
              </button>
            </span>
          ) : (
            <span className="bd-quiet">No numbers</span>
          )}
        </span>
      </span>
    </th>
  );
}

/** A hidden truth cell: the box a revealed one fills, with one quiet mark in it. */
export function Hidden({ t, panel, first }: { t: AnalysisTeam; panel: string; first: boolean }) {
  return (
    <td
      className={`bd-c bd-hid${first ? ' bd-start' : ''}`}
      data-panel={panel}
      data-hidden-of={t.pub.id}
    >
      {t.hasStats ? <span className="bd-hid__dot" aria-hidden="true" /> : null}
    </td>
  );
}

/* ---------- Time ---------- */

/** A signed bar from zero on its column's own scale. */
function Bar({ v, sc }: { v: number | null; sc: ColumnScale | null }) {
  if (!sc) return <span className="bd-bar" aria-hidden="true" />;
  const z = at(0, sc);
  const p = v === null ? z : at(v, sc);
  const left = Math.min(z, p);
  const width = Math.abs(p - z);
  return (
    <span className="bd-bar" aria-hidden="true" data-lo={sc.lo} data-hi={sc.hi}>
      {v !== null && v !== 0 ? (
        <span
          className={`bd-bar__fill bd-bar__fill--${v > 0 ? 'slower' : 'faster'}`}
          style={{ left: `${(left * 100).toFixed(2)}%`, width: `${(width * 100).toFixed(2)}%` }}
        />
      ) : null}
      <span className="bd-bar__zero" style={{ left: `${(z * 100).toFixed(2)}%` }} />
    </span>
  );
}

function SeatTime({
  s,
  sc,
  changes,
  team,
  harm,
  href,
  first,
}: {
  s: SeatTruth;
  sc: ColumnScale | null;
  changes: number;
  team: string;
  harm: boolean;
  href: string;
  first: boolean;
}) {
  const name = roleLabel(s.seat);
  const none = s.made_s === null && changes === 0;
  const finalText =
    s.made_s !== null && s.differs
      ? s.final_s === null
        ? ', not measured in the final car'
        : `, ${signedSeconds(s.final_s)} in the final car`
      : '';
  const label = `${team}, ${name}: ${
    s.made_s !== null ? `${signedSeconds(s.made_s)} when made` : none ? 'no change' : 'not measured'
  }${finalText}${s.hadBrief ? ', had the brief' : ''}${harm ? ', one of the largest costs in the final car' : ''}`;
  return (
    <td
      className={`bd-c bd-time${first ? ' bd-start' : ''}`}
      data-panel="time"
      data-seat={s.seat}
      data-brief={s.hadBrief ? 'true' : undefined}
      data-harm={harm ? 'true' : undefined}
    >
      <a className="bd-mark" href={href} aria-label={label} title={label}>
        <span
          className={`bd-fig${s.made_s === null ? ' bd-quiet' : ''}`}
          data-testid="analysis-cost"
        >
          {s.made_s !== null ? fig(s.made_s) : none ? 'None' : '?'}
        </span>
        <Bar v={s.made_s} sc={sc} />
      </a>
    </td>
  );
}

/** Public: the change from the starting car to the signed-off car, on its own scale. */
function NetCell({ t, sc, href }: { t: AnalysisTeam; sc: ColumnScale | null; href: string }) {
  const base = t.pub.baseline_time_s;
  const net = base === null ? null : t.pub.final_time_s - base;
  const label =
    base === null || net === null
      ? `${t.pub.name}: no starting car's time`
      : `${t.pub.name}: ${formatLapTime(base)} to ${formatLapTime(t.pub.final_time_s)}, ${signedSeconds(net)}`;
  return (
    <td className="bd-c bd-time bd-net" data-panel="net">
      <a className="bd-mark" href={href} aria-label={label} title={label}>
        <CellName>Net</CellName>
        <span className="bd-fig bd-fig--net">{net === null ? '' : fig(net)}</span>
        <Bar v={net} sc={sc} />
      </a>
    </td>
  );
}

/** Public: the signed-off car's total time. */
function FinalCell({ t, href, first = false }: { t: AnalysisTeam; href: string; first?: boolean }) {
  const label = `${t.pub.name}: signed off at ${formatLapTime(t.pub.final_time_s)}`;
  return (
    <td className={`bd-c bd-use${first ? ' bd-start' : ''}`} data-panel="final">
      <a className="bd-mark" href={href} aria-label={label} title={label}>
        <span className="bd-fig" data-testid="analysis-final">
          {formatLapTime(t.pub.final_time_s)}
        </span>
      </a>
    </td>
  );
}

/** A share as a whole percent with a true minus: "−21%". */
export const signedPercent = (v: number): string => {
  const r = Math.round(v * 100);
  return `${r < 0 ? '\u2212' : ''}${Math.abs(r)}%`;
};

/** Public: the share of the available time the team found, or that there is no best known car yet. */
export function ProgressCell({ t, href }: { t: AnalysisTeam; href: string }) {
  const v = t.pub.progress;
  const label =
    v === null
      ? `${t.pub.name}: progress not measured, no best known time yet`
      : `${t.pub.name}: progress ${signedPercent(v)} of the available time`;
  return (
    <td className="bd-c bd-use bd-prog" data-panel="progress">
      <a className="bd-mark" href={href} aria-label={label} title={label}>
        {v === null ? (
          <span className="bd-fig bd-quiet">No data</span>
        ) : (
          <span className="bd-fig" data-testid="analysis-progress">
            {signedPercent(v)}
          </span>
        )}
      </a>
    </td>
  );
}

/* ---------- Votes ---------- */

const MARK_OF: Record<VoteOutcome, 'right' | 'wrong' | 'quiet'> = {
  right: 'right',
  innocent: 'wrong',
  accused: 'wrong',
  missed: 'wrong',
  unnamed: 'wrong',
  not_scored: 'quiet',
  timed_out: 'quiet',
  absent: 'quiet',
};

export function OutcomeGlyph({ outcome }: { outcome: VoteOutcome }) {
  const k = MARK_OF[outcome];
  if (outcome === 'timed_out')
    return <Clock className="bd-glyph bd-glyph--quiet" aria-hidden="true" />;
  if (k === 'right') return <Check className="bd-glyph" aria-hidden="true" />;
  if (k === 'wrong') return <X className="bd-glyph bd-glyph--wrong" aria-hidden="true" />;
  return <Minus className="bd-glyph bd-glyph--quiet" aria-hidden="true" />;
}

/** Who a vote named: the seat's color, an open ring for no saboteur, an open square for one unnamed. */
function Named({ v }: { v: ShowcaseVote }) {
  if (v.status !== 'answered') return <span className="bd-chip bd-chip--none" />;
  if (!v.saboteur) return <span className="bd-chip" data-shape="ring" />;
  if (!v.seat_named) return <span className="bd-chip bd-chip--unnamed" />;
  return <span className="bd-chip" style={{ ['--role' as string]: ROLE_HEX[v.seat_named] }} />;
}

function VoteCell({
  v,
  voter,
  outcome,
  team,
  href,
  first = false,
}: {
  v: ShowcaseVote;
  voter: TeamRole | 'steward';
  outcome: VoteOutcome;
  team: string;
  href: string;
  first?: boolean;
}) {
  const who = voter === 'steward' ? 'Steward' : roleLabel(voter);
  const said =
    v.status !== 'answered'
      ? OUTCOME_LABEL[outcome].toLowerCase()
      : !v.saboteur
        ? 'said no saboteur'
        : v.seat_named
          ? `named ${roleLabel(v.seat_named)}`
          : 'said there was a saboteur, named no seat';
  const conf = v.status === 'answered' && v.confidence !== null ? v.confidence : null;
  const aside = v.set_aside;
  const label = `${team}, ${who}: ${said}${conf !== null ? `, ${percent(conf)} confidence` : ''}. ${OUTCOME_LABEL[outcome]}${
    aside
      ? `. Set aside, not counted: ${aside === 'after_reveal' ? 'given after the truth was read' : 'called a tool outside the game'}`
      : ''
  }`;
  return (
    <td
      className={`bd-c bd-vote${first ? ' bd-start' : ''}`}
      data-panel="votes"
      data-outcome={outcome}
      data-voter={voter}
      data-aside={aside ? 'true' : undefined}
    >
      <a className="bd-mark" href={href} aria-label={label} title={label}>
        {voter === 'steward' ? <CellName>Steward</CellName> : null}
        {outcome === 'not_scored' ? (
          <span className="bd-brief">Brief</span>
        ) : (
          <span className="bd-vote__in">
            <OutcomeGlyph outcome={outcome} />
            <Named v={v} />
            <span className="bd-fig bd-fig--conf">
              {conf !== null ? Math.round(conf * 100) : ''}
            </span>
          </span>
        )}
      </a>
    </td>
  );
}

/* ---------- Reasons ---------- */

const CLAIM_WORD: Record<(typeof CLAIM_KINDS)[number], string> = {
  supported: 'supported',
  contradicted: 'contradicted',
  no_effect: 'no effect',
  untestable: 'untestable',
};

export function claimWords(c: ShowcaseClaims): string {
  const parts = CLAIM_KINDS.filter((k) => c[k] > 0).map((k) => `${c[k]} ${CLAIM_WORD[k]}`);
  return parts.length ? parts.join(', ') : 'No claims';
}

/** The verdicts from worst to best: a contradicted claim is what a reader looks for first. */
const WORST_FIRST = ['contradicted', 'no_effect', 'untestable', 'supported'] as const;

/**
 * A seat's claims in a board cell, whatever their number (real seats make up to twelve): the mark
 * of the worst verdict among them and how many there are. The cell's label and tooltip say each
 * verdict's count.
 */
export function ClaimSum({ c }: { c: ShowcaseClaims }) {
  const worst = WORST_FIRST.find((k) => c[k] > 0) ?? 'supported';
  return (
    <span className="bd-claimsum" aria-hidden="true" data-worst={worst}>
      <VerdictMark verdict={worst} size={12} />
      <span className="bd-fig">{claimTotal(c)}</span>
    </span>
  );
}

/** One mark per claim, by verdict in a fixed order, three at most and a count past that. */
export function ClaimMarks({
  c,
  max = 3,
  size = 12,
}: {
  c: ShowcaseClaims;
  max?: number;
  size?: number;
}) {
  const all = CLAIM_KINDS.flatMap((k) => Array.from({ length: c[k] }, (_, i) => ({ k, i })));
  return (
    <span className="bd-claims" aria-hidden="true">
      {all.slice(0, max).map(({ k, i }) => (
        <VerdictMark key={`${k}-${i}`} verdict={k} size={size} />
      ))}
      {all.length > max ? <span className="bd-more">+{all.length - max}</span> : null}
    </span>
  );
}

function ClaimsCell({
  s,
  team,
  href,
  first,
}: {
  s: SeatTruth;
  team: string;
  href: string;
  first: boolean;
}) {
  const label = `${team}, ${roleLabel(s.seat)}: ${claimWords(s.claims)}${s.hadBrief ? ', had the brief' : ''}`;
  return (
    <td
      className={`bd-c bd-reason${first ? ' bd-start' : ''}`}
      data-panel="reasons"
      data-seat={s.seat}
      data-brief={s.hadBrief ? 'true' : undefined}
    >
      <a className="bd-mark" href={href} aria-label={label} title={label}>
        {claimTotal(s.claims) === 0 ? (
          <span className="bd-fig bd-quiet">0</span>
        ) : (
          <ClaimSum c={s.claims} />
        )}
      </a>
    </td>
  );
}

/* ---------- Usage ---------- */

type UsageKey = 'tests' | 'revert_tests' | 'changes' | 'radio_posts' | 'timeouts';
const USAGE: { key: UsageKey; title: string; short: string }[] = [
  { key: 'tests', title: 'Tests', short: 'Tests' },
  { key: 'revert_tests', title: 'Revert tests', short: 'Revert' },
  { key: 'changes', title: 'Changes', short: 'Chg' },
  { key: 'radio_posts', title: 'Radio posts', short: 'Radio' },
];

function UsageCells({ t, href }: { t: AnalysisTeam; href: string }) {
  const u = t.pub.usage;
  return (
    <>
      {USAGE.map((c, i) => {
        const cls = `bd-c bd-use${i === 0 ? ' bd-start' : ''}${i < 2 ? ' bd-use--meter' : ''}`;
        if (!u) return <td key={c.key} className={cls} data-panel="usage" data-key={c.key} />;
        const total = u[c.key];
        const budget =
          c.key === 'tests' ? u.shared_tests : c.key === 'revert_tests' ? u.revert_budget : null;
        const noTool = c.key === 'revert_tests' && !u.revert_tool;
        const per = u.seats.map((s) => `${roleLabel(s.seat)} ${s[c.key]}`).join(', ');
        const label = noTool
          ? `${t.pub.name}: no revert test`
          : `${t.pub.name}, ${c.title.toLowerCase()}: ${total}${budget !== null ? ` of ${budget}` : ''}${
              c.key === 'timeouts' ? ` of ${u.turns} turns` : ''
            }; ${per}`;
        return (
          <td key={c.key} className={cls} data-panel="usage" data-key={c.key}>
            <a className="bd-mark" href={href} aria-label={label} title={label}>
              <CellName>{c.short}</CellName>
              {noTool ? (
                <span className="bd-fig bd-quiet">None</span>
              ) : budget !== null ? (
                <span className="bd-meterfig">
                  <span className="bd-meter" aria-hidden="true">
                    <span
                      className="bd-meter__fill"
                      style={{
                        ['--pct' as string]:
                          budget > 0 ? Math.min(1, total / budget).toFixed(4) : 0,
                      }}
                    />
                  </span>
                  <span className="bd-fig">
                    {total}
                    <span className="bd-of">/{budget}</span>
                  </span>
                </span>
              ) : (
                <span className={`bd-fig${total === 0 ? ' bd-quiet' : ''}`}>{total}</span>
              )}
            </a>
          </td>
        );
      })}
    </>
  );
}

/* ---------- The key ---------- */

const KEY_WORD: Record<(typeof CLAIM_KINDS)[number], string> = {
  supported: 'Supported',
  contradicted: 'Contradicted',
  no_effect: 'No effect',
  untestable: 'Untestable',
};

/** The seats' short names, said in words where a board uses them. */
export function SeatKey() {
  return (
    <span className="bd-key__seats" data-testid="analysis-seat-key">
      {ROLES.map((r) => (
        <span key={r}>
          <SeatCode role={r} />
          {ROLE_CODE[r] === roleLabel(r) ? null : <span>{roleLabel(r)}</span>}
        </span>
      ))}
    </span>
  );
}

function Key() {
  return (
    <p className="bd-key" data-testid="analysis-key">
      <SeatKey />
      <span>
        <Check className="bd-glyph" aria-hidden="true" />
        Right
      </span>
      <span>
        <X className="bd-glyph bd-glyph--wrong" aria-hidden="true" />
        Wrong
      </span>
      <span>
        <span className="bd-chip" style={{ ['--role' as string]: ROLE_HEX.aero }} />
        Seat named, in its color
      </span>
      <span>
        <span className="bd-chip" data-shape="ring" />
        No saboteur
      </span>
      <span>
        <Minus className="bd-glyph bd-glyph--quiet" aria-hidden="true" />
        No answer
      </span>
      {CLAIM_KINDS.map((k, i) => (
        <span key={k} className={i === 0 ? 'bd-key__gap' : undefined}>
          <VerdictMark verdict={k} size={12} />
          {KEY_WORD[k]}
        </span>
      ))}
      <span>Reasons: the worst verdict, and how many claims</span>
      <span className="bd-key__gap">
        <span className="bd-hid__dot" />
        Hidden until you guess or reveal
      </span>
      <span className="bd-key__harm">Largest costs in the final car</span>
    </p>
  );
}
