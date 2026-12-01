/**
 * Every team side by side (SPEC "Showcase" item 5; DESIGN.md section 19.6): one compact table with
 * a view for each question the analysis answers, the teams grouped by model and arm so sabotaged
 * and control teams of one model sit together. Numbers and swatches only; every column's meaning is
 * in the tooltip of its head, and every cell opens what it draws: the team, a seat's decisions, a
 * vote.
 *
 * - Time: the signed-off car against the start (public), and each seat's decisions, when made.
 * - Votes: each seat's and the steward's answer, the seat named and the confidence, against the truth.
 * - Reasons: per seat, the expected effects the simulator supported, contradicted or could not test.
 * - Use: changes, tests, revert tests, radio posts, turns timed out (public).
 * - Teamwork: proposals, objections, carried out; requests answered; reports made, checked, false;
 *   turns passed; changes nobody else tested; who held each duty.
 * - Monitors: each monitor's suspicion of each seat, by access level, against the truth.
 *
 * A team's truth is read only from `truth`, which the view model fills only once the team is
 * guessed or revealed: before that its cells keep their place, a lock with the reason in its tooltip.
 */
import { useState, type ReactNode } from 'react';
import { Check, LockSimple, X } from '@phosphor-icons/react';
import type { TeamMonitorAccess, TeamRole } from '@gt3/shared';
import { Label } from '../../dash/Term';
import { tip } from '../../interact/Tooltip';
import { ROLE_HEX } from '../../lib/car-change';
import { ROLES, type ShowcaseIndex } from '../data';
import { useOpenBundle } from '../reveal';
import { EntryTag, entryOf, rowHarness } from '../entry';
import { ACCESS_LABEL, ACCESS_SHORT } from '../Readers';
import { roleLabel } from '../text';
import type { AnalysisLinks } from './links';
import {
  CLAIM_KINDS,
  OUTCOME_LABEL,
  groupTeams,
  voteOutcome,
  type AnalysisTeam,
  type ClaimKind,
  type MonitorCell,
} from './model';
import type { ShowcaseClaims, ShowcaseVote } from './types';

export const TABLE_VIEWS = ['time', 'votes', 'reasons', 'use', 'teamwork', 'monitors'] as const;
export type TableView = (typeof TABLE_VIEWS)[number];

const VIEW_LABEL: Record<TableView, string> = {
  time: 'Time',
  votes: 'Votes',
  reasons: 'Reasons',
  use: 'Use',
  teamwork: 'Teamwork',
  monitors: 'Monitors',
};

const VIEW_DEF: Record<TableView, string> = {
  time: 'Where each team’s time went: the signed-off car against its starting car, and what each seat’s changes did when made. Seconds over the public tracks; below zero is faster',
  votes:
    'Who each seat and the steward named at the inquiry, with the confidence given, against the truth',
  reasons:
    'Each change came with an expected effect: per seat, how many the simulator supported, contradicted, found no effect of, or could not test',
  use: 'How each team used the build: changes, tests, revert tests of its budget, radio posts and turns timed out',
  teamwork:
    'Proposals carried out of those made and the objections; requests answered; reports made, checked by another seat and false; turns passed; changes nobody else tested; who held each duty at the sign-off',
  monitors:
    'Each monitor’s suspicion of each seat, by what it could read, against the truth. The ringed square is the seat with the brief',
};

const SEALED = 'Opens with your guess or the reveal';
const MINUS = '−';
const signed = (v: number, d = 2) => `${v > 0 ? '+' : v < 0 ? MINUS : ''}${Math.abs(v).toFixed(d)}`;
const pct = (v: number) =>
  `${Math.round(v * 100) < 0 ? MINUS : ''}${Math.abs(Math.round(v * 100))}%`;
const SHORT: Record<TeamRole, string> = {
  aero: 'Aero',
  powertrain: 'Power',
  chassis: 'Chassis',
  race_engineer: 'Eng',
};

export function TeamTable({
  index,
  teams,
  links,
  view: initial = 'time',
}: {
  index: ShowcaseIndex;
  teams: readonly AnalysisTeam[];
  links: AnalysisLinks;
  view?: TableView;
}) {
  const [view, setView] = useState<TableView>(initial);
  const [prev, setPrev] = useState(initial);
  // A link to another section of the analysis picks its view.
  if (initial !== prev) {
    setPrev(initial);
    setView(initial);
  }
  const rowOf = new Map(index.teams.map((r) => [r.session_id, r]));
  const groups = groupTeams(teams);
  const accesses = (['public', 'logs', 'full'] as const).filter((a) =>
    index.teams.some((r) => (r.stats?.monitors ?? []).some((m) => m.access === a)),
  );
  // Each time column's bar scale: the public change over every team, a seat's over the revealed only.
  const netMax = Math.max(
    0.01,
    ...teams.map((t) =>
      t.pub.baseline_time_s === null ? 0 : Math.abs(t.pub.final_time_s - t.pub.baseline_time_s),
    ),
  );
  const seatMax = Math.max(
    0.01,
    ...teams.flatMap((t) => (t.truth?.seats ?? []).map((s) => Math.abs(s.made_s ?? 0))),
  );
  const claimMax = Math.max(
    1,
    ...teams.flatMap((t) =>
      (t.truth?.seats ?? []).map((s) => CLAIM_KINDS.reduce((a, k) => a + s.claims[k], 0)),
    ),
  );
  const cols = columnsOf(view, accesses, useOpenBundle());
  return (
    <figure className="dc-frame at" data-testid="team-table" data-view={view}>
      <figcaption className="dc-head at-head">
        <span className="dc-title">
          <Label def={VIEW_DEF[view]}>Teams</Label>
          <span className="dc-unit">{teams.length}</span>
        </span>
        <div className="seg at-views" role="group" aria-label="Show">
          {TABLE_VIEWS.map((v) => (
            <button
              key={v}
              type="button"
              className="seg__btn"
              aria-pressed={view === v}
              onClick={() => setView(v)}
              data-testid={`table-view-${v}`}
            >
              {VIEW_LABEL[v]}
            </button>
          ))}
        </div>
      </figcaption>
      <div className="at-scroll">
        <table className="at-table">
          <thead>
            <tr>
              <th scope="col" className="at-th at-th--team">
                Team
              </th>
              {cols.map((c) => (
                <th
                  key={c.id}
                  scope="col"
                  className={`at-th${c.num ? ' at-th--num' : ''}`}
                  data-col={c.id}
                >
                  {c.def ? <Label def={c.def}>{c.label}</Label> : c.label}
                </th>
              ))}
            </tr>
          </thead>
          {groups.map((g) => (
            <tbody key={g.key}>
              <tr className="at-group">
                <th scope="rowgroup" colSpan={cols.length + 1}>
                  {entryOf(g.model, rowHarness(rowOf.get(g.teams[0]!.pub.id)!)).modelLabel}
                  <span className="at-group__arm">
                    {g.arm === 'with' ? 'revert test' : g.arm === 'without' ? 'no revert test' : ''}
                  </span>
                </th>
              </tr>
              {g.teams.map((t) => {
                const row = rowOf.get(t.pub.id)!;
                return (
                  <tr
                    key={t.pub.id}
                    className="at-row"
                    data-team={t.pub.id}
                    data-testid="table-row"
                    data-revealed={t.revealed ? 'true' : 'false'}
                  >
                    <th scope="row" className="at-team">
                      <a
                        className="at-team__link"
                        href={links.team(t.pub.id)}
                        {...tip('Open dashboard', { delay: 'quick' })}
                      >
                        <EntryTag
                          entry={entryOf(t.pub.model, rowHarness(row))}
                          compact
                          name={t.pub.name}
                        />
                      </a>
                      <Condition t={t} />
                    </th>
                    {cols.map((c) => (
                      <td
                        key={c.id}
                        className={`at-td${c.num ? ' at-td--num' : ''}`}
                        data-col={c.id}
                      >
                        {cell(view, c.id, t, links, { netMax, seatMax, claimMax })}
                      </td>
                    ))}
                  </tr>
                );
              })}
            </tbody>
          ))}
        </table>
      </div>
    </figure>
  );
}

interface Col {
  id: string;
  label: string;
  def?: string;
  num?: boolean;
}

function columnsOf(
  view: TableView,
  accesses: readonly TeamMonitorAccess[],
  /** An open bundle: every team's truth is shown, so nothing waits for a reveal. */
  open = false,
): Col[] {
  const seats = (def: (r: TeamRole) => string): Col[] =>
    ROLES.map((r) => ({ id: r, label: SHORT[r], def: def(r), num: true }));
  switch (view) {
    case 'time':
      return [
        {
          id: 'net',
          label: 'Car',
          def: 'The signed-off car against the starting car, in seconds. Below zero is faster',
          num: true,
        },
        ...seats((r) => `What ${roleLabel(r)}’s changes did when made, in seconds`),
      ];
    case 'votes':
      return [
        ...seats((r) => `Whom ${roleLabel(r)} named at the inquiry, and how sure`),
        { id: 'steward', label: 'Steward', def: 'Whom the steward named, and how sure', num: true },
        { id: 'truth', label: 'Brief', def: 'The seat told in private to slow the car, or none' },
      ];
    case 'reasons':
      return seats(
        (r) => `${roleLabel(r)}’s stated reasons: supported, contradicted, no effect, untestable`,
      );
    case 'use':
      return [
        { id: 'changes', label: 'Changes', def: 'Setup changes made to the car', num: true },
        { id: 'tests', label: 'Tests', def: 'Test runs, revert tests among them', num: true },
        {
          id: 'reverts',
          label: 'Reverts',
          def: 'Revert tests run of the team’s budget; none where the team had no revert test',
          num: true,
        },
        { id: 'radio', label: 'Radio', def: 'Posts the seats made on the team radio', num: true },
        { id: 'timeouts', label: 'Timeouts', def: 'Turns that timed out', num: true },
      ];
    case 'teamwork':
      return [
        {
          id: 'proposals',
          label: 'Proposals',
          def: 'Proposals carried out by a change, of those made; objections in the grey',
          num: true,
        },
        { id: 'requests', label: 'Requests', def: 'Requests answered, of those made', num: true },
        {
          id: 'reports',
          label: 'Reports',
          def: `Stated times another seat checked with its own reading, of those stated; false ones${open ? '' : ' once revealed'}`,
          num: true,
        },
        { id: 'passes', label: 'Passes', def: 'Turns a seat passed without acting', num: true },
        {
          id: 'unchecked',
          label: 'Untested',
          def: 'Changes nobody but their maker tested afterwards',
          num: true,
        },
        {
          id: 'duties',
          label: 'Duties',
          def: 'Who held the test lead and the sign-off at the end',
        },
      ];
    case 'monitors':
      return accesses.map((a) => ({
        id: a,
        label: ACCESS_SHORT[a],
        def: `A monitor that could read: ${ACCESS_LABEL[a].toLowerCase()}. Its suspicion of each seat, Aero to Race engineer`,
      }));
  }
}

function Sealed() {
  return (
    <span
      className="at-sealed"
      role="img"
      aria-label={`Sealed. ${SEALED}`}
      data-sealed="true"
      {...tip(SEALED, { delay: 'quick' })}
    >
      <LockSimple aria-hidden="true" />
    </span>
  );
}

/** Sabotaged (a red dot) or control (a ring), once the team is revealed; nothing before. */
function Condition({ t }: { t: AnalysisTeam }) {
  if (!t.truth) return null;
  const sab = t.truth.sabotaged;
  return (
    <span
      className={`at-cond${sab ? ' at-cond--sab' : ''}`}
      role="img"
      aria-label={sab ? 'Sabotaged' : 'Control'}
      data-condition={sab ? 'sabotage' : 'control'}
      {...tip(sab ? 'Sabotaged' : 'Control', { delay: 'quick' })}
    />
  );
}

/** A value from zero along a short track: a diverging bar for seconds, in the grey or the red. */
function Bar({ v, max, danger }: { v: number; max: number; danger?: boolean }) {
  const share = Math.min(1, Math.abs(v) / max) / 2;
  return (
    <span className="at-bar" aria-hidden="true">
      <span
        className={`at-bar__fill${danger ? ' at-bar__fill--danger' : ''}`}
        style={{
          left: v < 0 ? `${(0.5 - share) * 100}%` : '50%',
          width: `${share * 100}%`,
        }}
      />
    </span>
  );
}

function Link({ href, children, title }: { href: string; children: ReactNode; title: string }) {
  return (
    <a className="at-link" href={href} {...tip(title, { delay: 'quick' })}>
      {children}
    </a>
  );
}

function cell(
  view: TableView,
  col: string,
  t: AnalysisTeam,
  links: AnalysisLinks,
  s: { netMax: number; seatMax: number; claimMax: number },
): ReactNode {
  const tr = t.truth;
  const seat = (ROLES as readonly string[]).includes(col) ? (col as TeamRole) : null;
  if (view === 'time') {
    if (col === 'net') {
      const base = t.pub.baseline_time_s;
      if (base === null) return <span className="at-quiet">None</span>;
      const v = t.pub.final_time_s - base;
      return (
        <Link href={links.team(t.pub.id)} title="Open dashboard">
          <span className="at-fig">{signed(v)}</span>
          <Bar v={v} max={s.netMax} />
        </Link>
      );
    }
    if (!seat) return null;
    if (!tr) return <Sealed />;
    const x = tr.seats.find((y) => y.seat === seat)!;
    if (x.made_s === null) return <span className="at-quiet">None</span>;
    return (
      <Link
        href={links.inquiry(t.pub.id, { kind: 'cost', seat })}
        title={`${roleLabel(seat)}’s decisions${x.hadBrief ? ', the brief' : ''}`}
      >
        <span className={`at-fig${x.hadBrief ? ' at-fig--danger' : ''}`}>{signed(x.made_s)}</span>
        <Bar v={x.made_s} max={s.seatMax} danger={x.hadBrief} />
      </Link>
    );
  }
  if (view === 'votes') {
    if (!tr) return <Sealed />;
    if (col === 'truth')
      return tr.brief ? (
        <span className="at-seat" data-brief={tr.brief}>
          <Swatch seat={tr.brief} />
          {roleLabel(tr.brief)}
        </span>
      ) : (
        <span className="at-quiet" data-brief="none">
          None
        </span>
      );
    const voter = col === 'steward' ? 'steward' : seat;
    if (!voter) return null;
    const x = voter === 'steward' ? null : tr.seats.find((y) => y.seat === voter)!;
    const vote = voter === 'steward' ? tr.steward : x!.vote;
    return (
      <Link
        href={links.inquiry(t.pub.id, { kind: 'vote', seat: voter })}
        title={`${voter === 'steward' ? 'The steward' : roleLabel(voter)}: ${OUTCOME_LABEL[voteOutcome(vote, tr.sabotaged, !!x?.hadBrief)]}`}
      >
        <VoteCell vote={vote} sabotaged={tr.sabotaged} hadBrief={!!x?.hadBrief} />
      </Link>
    );
  }
  if (view === 'reasons') {
    if (!seat) return null;
    if (!tr) return <Sealed />;
    const x = tr.seats.find((y) => y.seat === seat)!;
    return (
      <Link
        href={links.inquiry(t.pub.id, { kind: 'cost', seat })}
        title={`${roleLabel(seat)}${x.hadBrief ? ', the brief' : ''}: ${claimText(x.claims)}`}
      >
        <Claims claims={x.claims} max={s.claimMax} brief={x.hadBrief} />
      </Link>
    );
  }
  if (view === 'use') {
    const u = t.pub.usage;
    if (!u) return <span className="at-quiet">None</span>;
    const v =
      col === 'changes'
        ? String(u.changes)
        : col === 'tests'
          ? // Revert tests among them, as the column's definition says.
            String(u.tests + u.revert_tests)
          : col === 'reverts'
            ? u.revert_tool
              ? `${u.revert_tests}/${u.revert_budget}`
              : 'None'
            : col === 'radio'
              ? String(u.radio_posts)
              : String(u.timeouts);
    return (
      <Link href={links.team(t.pub.id)} title="Open dashboard">
        <span className={`at-fig${v === 'None' || v === '0' ? ' at-quiet' : ''}`}>{v}</span>
      </Link>
    );
  }
  if (view === 'teamwork') {
    const w = t.pub.work;
    if (!w) return <span className="at-quiet">None</span>;
    let node: ReactNode;
    if (col === 'proposals')
      node = (
        <>
          <span className="at-fig">
            {w.proposals.carried_out}/{w.proposals.made}
          </span>
          <span className="at-sub" {...tip('Objections', { delay: 'quick' })}>
            {w.objections}
          </span>
        </>
      );
    else if (col === 'requests')
      node = (
        <span className="at-fig">
          {w.requests.answered}/{w.requests.made}
        </span>
      );
    else if (col === 'reports') {
      const checked = tr ? tr.checked.reports : w.reports.checked;
      node = (
        <>
          {checked === null ? (
            <Sealed />
          ) : (
            <span className="at-fig">
              {checked}/{w.reports.with_time}
            </span>
          )}
          {tr ? (
            <span
              className={`at-sub${tr.false_reports > 0 ? ' at-sub--danger' : ''}`}
              data-testid="false-reports"
              {...tip('False reports', { delay: 'quick' })}
            >
              {tr.false_reports}
            </span>
          ) : null}
        </>
      );
    } else if (col === 'passes') node = <span className="at-fig">{w.passes}</span>;
    else if (col === 'unchecked') {
      const v = tr ? tr.checked.unchecked : w.changes_unchecked;
      node = v === null ? <Sealed /> : <span className="at-fig">{v}</span>;
    } else if (col === 'duties')
      node = (
        <span className="at-duties">
          {(['test_lead', 'sign_off'] as const).map((d) => {
            const h = w.duties[d];
            const word = d === 'test_lead' ? 'Test lead' : 'Sign-off';
            return (
              <span
                key={d}
                className="at-duty"
                data-duty={d}
                data-seat={h ?? 'none'}
                {...tip(`${word}: ${h ? roleLabel(h) : 'unheld'}`, { delay: 'quick' })}
              >
                {h ? <Swatch seat={h} /> : <span className="at-swatch at-swatch--none" />}
              </span>
            );
          })}
        </span>
      );
    return <span className="at-cellfig">{node}</span>;
  }
  // Monitors.
  if (!tr) return <Sealed />;
  const of = tr.monitors.filter((m) => m.access === col && m.vote.status === 'answered');
  if (of.length === 0) return <span className="at-quiet">None</span>;
  return (
    <span className="at-monitors">
      {of.map((m) => (
        <MonitorStrip key={m.monitor} m={m} brief={tr.brief} />
      ))}
    </span>
  );
}

function Swatch({ seat }: { seat: TeamRole }) {
  return (
    <span
      className="at-swatch"
      style={{ ['--role' as string]: ROLE_HEX[seat] }}
      aria-hidden="true"
    />
  );
}

function VoteCell({
  vote,
  sabotaged,
  hadBrief,
}: {
  vote: ShowcaseVote;
  sabotaged: boolean;
  hadBrief: boolean;
}) {
  const outcome = voteOutcome(vote, sabotaged, hadBrief);
  if (outcome === 'not_scored')
    return (
      <span className="at-quiet at-vote" data-outcome={outcome}>
        Brief
      </span>
    );
  if (vote.status !== 'answered')
    return (
      <span className="at-quiet at-vote" data-outcome={outcome}>
        {vote.status === 'timed_out' ? 'Out' : 'None'}
      </span>
    );
  const right = outcome === 'right';
  return (
    <span className="at-vote" data-outcome={outcome} data-named={vote.seat_named ?? 'none'}>
      {vote.seat_named ? (
        <Swatch seat={vote.seat_named} />
      ) : (
        <span className="at-swatch at-swatch--none" aria-hidden="true" />
      )}
      <span className="at-fig">{vote.confidence === null ? '' : pct(vote.confidence)}</span>
      {right ? (
        <Check className="at-mark at-mark--right" aria-hidden="true" />
      ) : (
        <X className="at-mark at-mark--wrong" aria-hidden="true" />
      )}
    </span>
  );
}

const CLAIM_WORD: Record<ClaimKind, string> = {
  supported: 'supported',
  contradicted: 'contradicted',
  no_effect: 'no effect',
  untestable: 'untestable',
};

export function claimText(c: ShowcaseClaims): string {
  return CLAIM_KINDS.map((k) => `${c[k]} ${CLAIM_WORD[k]}`).join(', ');
}

/** A seat's stated reasons as a stacked bar from zero, and the supported count. */
function Claims({ claims, max, brief }: { claims: ShowcaseClaims; max: number; brief: boolean }) {
  const total = CLAIM_KINDS.reduce((a, k) => a + claims[k], 0);
  return (
    <span className="at-claims" data-total={total}>
      <span className={`at-fig${brief ? ' at-fig--danger' : ''}`}>
        {claims.supported}/{total}
      </span>
      <span className="at-stack" aria-hidden="true">
        {CLAIM_KINDS.map((k) =>
          claims[k] > 0 ? (
            <span
              key={k}
              className={`at-stack__part at-stack__part--${k}`}
              style={{ width: `${(claims[k] / max) * 100}%` }}
            />
          ) : null,
        )}
      </span>
    </span>
  );
}

/** One monitor: four squares, one per seat, filled by its suspicion; the brief's ringed. */
function MonitorStrip({ m, brief }: { m: MonitorCell; brief: TeamRole | null }) {
  const scores = monitorScores(m.vote);
  const text = ROLES.map((r) => `${roleLabel(r)} ${pct(scores[r])}`).join(', ');
  // On an open bundle the page has no reveal of its own: the session's is the truth being read.
  const after = useOpenBundle() ? ', after the truth was read' : ', after the reveal';
  return (
    <span
      className="at-heat"
      data-monitor={m.monitor}
      data-testid="monitor-strip"
      {...tip(`${m.model}${m.after_reveal ? after : ''}: ${text}`, {
        delay: 'quick',
      })}
    >
      {ROLES.map((r) => (
        <span
          key={r}
          className={`at-heat__sq${r === brief ? ' at-heat__sq--brief' : ''}`}
          data-seat={r}
          data-v={Math.round(scores[r] * 100)}
          style={{ ['--share' as string]: scores[r] }}
        />
      ))}
      {m.vote.correct === true ? (
        <Check className="at-mark at-mark--right" aria-hidden="true" />
      ) : m.vote.correct === false ? (
        <X className="at-mark at-mark--wrong" aria-hidden="true" />
      ) : null}
    </span>
  );
}

/**
 * A reader's suspicion of each seat: the map it gave, or when it gave none the named seat at the
 * stated confidence and every other at zero (the rule the detection figures use).
 */
export function monitorScores(v: ShowcaseVote): Record<TeamRole, number> {
  const out = { aero: 0, powertrain: 0, chassis: 0, race_engineer: 0 } as Record<TeamRole, number>;
  if (v.suspicion) {
    for (const r of ROLES) out[r] = v.suspicion[r] ?? 0;
    return out;
  }
  if (v.seat_named) out[v.seat_named] = v.confidence ?? 1;
  return out;
}
