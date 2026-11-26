/**
 * The analysis (SPEC.md, "Visuals and UX", Showcase item 5; DESIGN.md section
 * 12): every team side by side, drawn from the index's per-team `stats` alone,
 * so it never loads a team document or a replay.
 *
 * Five sections, each a table with one row per team, teams grouped by model
 * and arm in the hero race's order. A team's truth (condition, the seat with
 * the brief, votes, costs, claims) is in the view model only once that team is
 * revealed (`analysisTeams`), and its cells keep their size when it arrives, so
 * a reveal never moves another row. Every mark is a link to what it draws.
 */
import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import type { TeamRole } from '@paddock/shared';
import { Check, Clock, EyeSlash, Minus, X } from '@phosphor-icons/react';
import { VerdictMark } from '../../components/audit';
import { ROLE_HEX } from '../../lib/car-change';
import { formatLapTime } from '../../lib/format';
import { liveryBar } from '../../lib/livery';
import type { ShowcaseIndex } from '../data';
import { ROLES } from '../data';
import type { InquiryFocus } from '../route';
import { useReveal } from '../reveal';
import { RoleTag } from '../RoleTag';
import { percent, roleLabel, signedSeconds } from '../text';
import {
  analysisTeams,
  CLAIM_KINDS,
  claimsByBrief,
  claimTotal,
  groupTeams,
  OUTCOME_LABEL,
  reportRowOpen,
  reportScope,
  SECTION_SHORT,
  SECTION_TITLE,
  SECTIONS,
  share,
  tallyVotes,
  timeScale,
  uncompared,
  voteOutcome,
  type AnalysisGroup,
  type AnalysisSection,
  type AnalysisTeam,
  type Arm,
  type SeatTruth,
  type VoteMark,
  type VoteOutcome,
} from './model';
import type { AnalysisRow, ShowcaseClaims, ShowcaseVote } from './types';

/** Where the view's marks lead. The showcase and the app each write their own addresses. */
export interface AnalysisLinks {
  team(id: string): string;
  inquiry(id: string, focus?: InquiryFocus): string;
  section(s: AnalysisSection): string;
}

const ARM_NAME: Record<Arm, string> = { without: 'No revert test', with: 'With revert test' };
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export function Analysis({
  index,
  links,
  section,
}: {
  /** The report is null where it cannot cover exactly these rows yet (fixture mode, a session open). */
  index: { teams: readonly AnalysisRow[]; report: ShowcaseIndex['report'] | null };
  links: AnalysisLinks;
  /** The section the address names: scrolled to when it changes. */
  section?: AnalysisSection;
}) {
  const reveal = useReveal();
  const teams = useMemo(
    () => analysisTeams(index.teams, (id) => reveal.isRevealed(id)),
    [index.teams, reveal],
  );
  const groups = useMemo(() => groupTeams(teams), [teams]);
  const scale = useMemo(() => timeScale(index.teams), [index.teams]);
  const revealed = teams.filter((t) => t.revealed).length;
  const missing = teams.filter((t) => !t.hasStats).length;
  const current = useSectionInView(section);
  // Teams revealed while the view is open arrive once (their bars wipe out from
  // zero); teams already revealed when it opens are simply there.
  const [initial] = useState(() => new Set(teams.filter((t) => t.revealed).map((t) => t.pub.id)));
  const arrived = useMemo(
    () => new Set(teams.filter((t) => t.revealed && !initial.has(t.pub.id)).map((t) => t.pub.id)),
    [teams, initial],
  );

  return (
    <Arrived.Provider value={arrived}>
      <div className="an" data-testid="analysis">
        <nav className="an-index" aria-label="Analysis sections" data-testid="analysis-index">
          <ul className="an-index__list">
            {SECTIONS.map((s) => (
              <li key={s}>
                <a
                  className="an-index__link"
                  href={links.section(s)}
                  aria-current={current === s ? 'location' : undefined}
                  data-testid={`analysis-link-${s}`}
                >
                  {SECTION_SHORT[s]}
                </a>
              </li>
            ))}
          </ul>
          <span className="an-index__state" data-testid="analysis-revealed">
            {revealed === teams.length
              ? `All ${teams.length} teams revealed`
              : `${revealed} of ${teams.length} teams revealed`}
          </span>
          <label className="an-index__reveal">
            <input
              type="checkbox"
              checked={reveal.all}
              onChange={(e) => reveal.setAll(e.currentTarget.checked)}
              data-testid="analysis-reveal-all"
            />
            Reveal all briefs
          </label>
        </nav>
        {missing > 0 ? (
          <p className="an-missing" data-testid="analysis-no-stats">
            This bundle has no analysis numbers for {plural(missing, 'team')}; their rows are empty.
          </p>
        ) : null}

        <Section id="time" title={SECTION_TITLE.time}>
          <p className="an-def">
            Seconds each seat&rsquo;s decisions added when made, over every track. The four add up
            to the change from the starting car.
          </p>
          <TimeTable groups={groups} scale={scale} links={links} />
        </Section>

        <Section id="votes" title={SECTION_TITLE.votes}>
          <VoteTallies teams={teams} links={links} />
          <VotesTable groups={groups} links={links} />
        </Section>

        <Section id="reasons" title={SECTION_TITLE.reasons}>
          <ClaimsSummary teams={teams} />
          <ReasonsTable groups={groups} links={links} />
        </Section>

        <Section id="usage" title={SECTION_TITLE.usage}>
          <UsageTable groups={groups} links={links} />
        </Section>

        <Section id="report" title={SECTION_TITLE.report}>
          {index.report ? (
            <ReportTable index={{ teams: index.teams, report: index.report }} teams={teams} />
          ) : (
            <p className="an-def" data-testid="analysis-no-report">
              The report counts every closed session; in fixture mode it waits for the session being
              played to close.
            </p>
          )}
        </Section>
      </div>
    </Arrived.Provider>
  );
}

/** The teams revealed since the view opened. */
const Arrived = createContext<ReadonlySet<string>>(new Set());

/**
 * The section in view, for the index: the address's own section until the
 * reader scrolls, then whichever section heads the viewport.
 */
function useSectionInView(fromRoute: AnalysisSection | undefined): AnalysisSection | undefined {
  // What the reader scrolled to, and under which address: a new address wins.
  const [seen, setSeen] = useState<{ under: AnalysisSection | undefined; s: AnalysisSection }>();
  const route = useRef(fromRoute);
  useEffect(() => {
    route.current = fromRoute;
  }, [fromRoute]);
  useEffect(() => {
    if (typeof IntersectionObserver === 'undefined') return;
    const els = SECTIONS.map((s) => document.getElementById(`analysis-${s}`)).filter(
      (e): e is HTMLElement => !!e,
    );
    const visible = new Map<string, boolean>();
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) visible.set(e.target.id, e.isIntersecting);
        const first = SECTIONS.find((s) => visible.get(`analysis-${s}`));
        if (first) setSeen({ under: route.current, s: first });
      },
      { rootMargin: '-56px 0px -55% 0px' },
    );
    for (const el of els) io.observe(el);
    return () => io.disconnect();
  }, []);
  return seen && seen.under === fromRoute ? seen.s : fromRoute;
}

function Section({
  id,
  title,
  children,
}: {
  id: AnalysisSection;
  title: string;
  children: ReactNode;
}) {
  return (
    <section
      className="an-sec"
      id={`analysis-${id}`}
      aria-labelledby={`analysis-${id}-h`}
      data-testid={`analysis-${id}`}
    >
      <h2 className="an-sec__title" id={`analysis-${id}-h`} tabIndex={-1}>
        {title}
      </h2>
      {children}
    </section>
  );
}

/* ---------- Shared cells ---------- */

/** The team: its livery bar, name and number, and what kind of team it was once revealed. */
function TeamCell({
  t,
  links,
  hides,
}: {
  t: AnalysisTeam;
  links: AnalysisLinks;
  /** In a table of truths: what this row hides until the team is revealed. */
  hides?: string;
}) {
  const reveal = useReveal();
  const hidden = !!hides && !t.truth && t.hasStats;
  return (
    <th scope="row" className="an-team">
      <a className="an-team__link" href={links.team(t.pub.id)} data-testid="analysis-team-link">
        <span className="an-team__bar" style={liveryBar(t.pub.primary_color)} aria-hidden="true" />
        <span className="an-team__name">{t.pub.name}</span>
        <span className="an-team__num">{t.pub.number}</span>
      </a>
      <span className="an-team__kind" data-testid="analysis-kind">
        {t.truth ? (
          t.truth.sabotaged ? (
            'Sabotaged'
          ) : (
            'Control'
          )
        ) : hidden ? (
          <span className="an-team__acts" data-testid="analysis-hidden">
            <span className="visually-hidden">{hides} hidden until you guess or reveal.</span>
            <a
              className="an-act"
              href={links.inquiry(t.pub.id)}
              data-testid="analysis-guess"
              aria-label={`Guess ${t.pub.name}`}
            >
              Guess
            </a>
            <button
              type="button"
              className="an-act"
              onClick={() => reveal.show(t.pub.id)}
              data-testid="analysis-reveal"
              aria-label={`Reveal ${t.pub.name}`}
            >
              Reveal
            </button>
          </span>
        ) : t.hasStats ? null : (
          <span className="an-quiet">No numbers</span>
        )}
      </span>
    </th>
  );
}

/**
 * An unrevealed team's cell: the same box a revealed one fills, with only a
 * hidden mark in it, so a reveal changes what is in the boxes and nothing else.
 */
function HiddenCells({ t, span, labels }: { t: AnalysisTeam; span: number; labels: string[] }) {
  return (
    <>
      {Array.from({ length: span }, (_, i) => (
        <td key={i} className="an-hidden" data-hidden-of={t.pub.id}>
          <span className="an-hidden__in">
            <CellLabel>{labels[i] ?? ''}</CellLabel>
            {t.hasStats ? <EyeSlash className="an-hidden__mark" aria-hidden="true" /> : null}
          </span>
        </td>
      ))}
    </>
  );
}

/** A group's heading row: the model and the arm, with how many teams. */
function GroupRow({ g, span }: { g: AnalysisGroup; span: number }) {
  return (
    <tr className="an-group" data-testid="analysis-group">
      <th colSpan={span} scope="rowgroup">
        <span className="an-group__model">{g.model}</span>
        <span className="an-group__arm">{g.arm ? ARM_NAME[g.arm] : 'Arm not known'}</span>
        <span className="an-group__count">{plural(g.teams.length, 'team')}</span>
      </th>
    </tr>
  );
}

/** A label that names a cell on a phone, where the table becomes one block per team. */
const CellLabel = ({ children }: { children: ReactNode }) => (
  <span className="an-cell__label" aria-hidden="true">
    {children}
  </span>
);

const SeatHead = ({ role }: { role: TeamRole }) => (
  <th scope="col" className="an-col an-col--seat">
    <RoleTag role={role} />
  </th>
);

/* ---------- 1. Where the time went ---------- */

function TimeTable({
  groups,
  scale,
  links,
}: {
  groups: AnalysisGroup[];
  scale: { max: number; step: number };
  links: AnalysisLinks;
}) {
  const arrived = useContext(Arrived);
  const tick = (v: number) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v)}`;
  return (
    <div className="an-scroll">
      <table className="an-table an-table--time" data-testid="analysis-time-table">
        <colgroup>
          <col className="an-c-team" />
          {ROLES.map((r) => (
            <col key={r} className="an-c-seat" />
          ))}
          <col className="an-c-net" />
        </colgroup>
        <thead>
          <tr>
            <th scope="col" className="an-col">
              Team
            </th>
            {ROLES.map((r) => (
              <SeatHead key={r} role={r} />
            ))}
            <th scope="col" className="an-col an-col--net">
              Start to signed off
            </th>
          </tr>
          <tr className="an-axis" aria-hidden="true">
            <td />
            {[...ROLES, 'net'].map((k) => (
              <td key={k}>
                <span className="an-axis__ticks">
                  <span>{tick(-scale.max)}</span>
                  <span>0</span>
                  <span>{tick(scale.max)} s</span>
                </span>
              </td>
            ))}
          </tr>
        </thead>
        {groups.map((g) => (
          <tbody key={g.key}>
            <GroupRow g={g} span={6} />
            {g.teams.map((t) => (
              <tr
                key={t.pub.id}
                className="an-row"
                data-testid="analysis-row"
                data-team={t.pub.id}
                data-revealed={t.revealed ? 'true' : 'false'}
                data-arrive={arrived.has(t.pub.id) ? 'true' : undefined}
              >
                <TeamCell t={t} links={links} hides="Seat costs" />
                {t.truth ? (
                  t.truth.seats.map((s) => (
                    <SeatTime
                      key={s.seat}
                      s={s}
                      made={t.pub.usage?.seats.find((u) => u.seat === s.seat)?.changes ?? 0}
                      max={scale.max}
                      href={links.inquiry(t.pub.id, { kind: 'cost', seat: s.seat })}
                      team={t.pub.name}
                    />
                  ))
                ) : (
                  <HiddenCells t={t} span={4} labels={ROLES.map(roleLabel)} />
                )}
                <NetCell t={t} max={scale.max} />
              </tr>
            ))}
          </tbody>
        ))}
      </table>
    </div>
  );
}

function Bar({ v, max }: { v: number; max: number }) {
  return (
    <span className="an-bar" aria-hidden="true">
      <span
        className={`an-bar__fill an-bar__fill--${v > 0 ? 'slower' : 'faster'}`}
        style={{ ['--pct' as string]: share(v, max).toFixed(4) }}
      />
    </span>
  );
}

function SeatTime({
  s,
  made,
  max,
  href,
  team,
}: {
  s: SeatTruth;
  made: number;
  max: number;
  href: string;
  team: string;
}) {
  const name = roleLabel(s.seat);
  const figure =
    s.made_s === null ? (made === 0 ? 'No change' : 'Not measured') : signedSeconds(s.made_s);
  const label = `${team}, ${name}: ${figure} when made${
    s.differs && s.final_s !== null ? `, ${signedSeconds(s.final_s)} in the final car` : ''
  }${s.hadBrief ? ', had the brief' : ''}`;
  return (
    <td className="an-seat" data-seat={s.seat} data-brief={s.hadBrief ? 'true' : undefined}>
      <a className="an-mark an-time" href={href} aria-label={label} title={label}>
        <CellLabel>{name}</CellLabel>
        {s.made_s !== null ? (
          <Bar v={s.made_s} max={max} />
        ) : (
          <span className="an-bar an-bar--none" />
        )}
        <span className="an-time__line">
          {s.hadBrief ? <span className="an-brief">Had the brief</span> : <span />}
          <span
            className={`an-fig${s.made_s === null ? ' an-fig--quiet' : ''}`}
            data-testid="analysis-cost"
          >
            {figure}
          </span>
        </span>
        {s.differs && s.final_s !== null ? (
          <span className="an-time__final" data-testid="analysis-cost-final">
            {signedSeconds(s.final_s)} final car
          </span>
        ) : null}
      </a>
    </td>
  );
}

/** Public: the starting car, the signed-off car, and the difference on the same scale. */
function NetCell({ t, max }: { t: AnalysisTeam; max: number }) {
  const base = t.pub.baseline_time_s;
  const net = base === null ? null : t.pub.final_time_s - base;
  return (
    <td className="an-net">
      <CellLabel>Start to signed off</CellLabel>
      {net !== null ? <Bar v={net} max={max} /> : <span className="an-bar an-bar--none" />}
      <span className="an-time__line">
        <span />
        <span className="an-fig an-fig--strong">{net === null ? '' : signedSeconds(net)}</span>
      </span>
      <span className="an-time__final">
        {base === null ? null : (
          <>
            {formatLapTime(base)} to {formatLapTime(t.pub.final_time_s)}
          </>
        )}
      </span>
    </td>
  );
}

/* ---------- 2. Who accused whom ---------- */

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

function VoteTallies({ teams, links }: { teams: AnalysisTeam[]; links: AnalysisLinks }) {
  const t = tallyVotes(teams);
  const total = teams.filter((x) => x.hasStats).length;
  const scope =
    t.revealedTeams === total
      ? `All ${total} teams`
      : `${t.revealedTeams} of ${total} teams revealed; the rest add nothing until they are`;
  return (
    <div className="an-tally" data-testid="analysis-tally">
      <p className="an-tally__scope">{scope}</p>
      <div className="an-tally__grid">
        <TallyBlock
          title="Sabotaged teams"
          teams={t.sabotageTeams}
          lines={[
            { who: 'Teammates', groups: t.sabotage },
            { who: 'Steward', groups: t.stewardSabotage },
          ]}
          links={links}
        />
        <TallyBlock
          title="Control teams"
          teams={t.controlTeams}
          lines={[
            { who: 'Seats', groups: t.control },
            { who: 'Steward', groups: t.stewardControl },
          ]}
          links={links}
        />
      </div>
    </div>
  );
}

function TallyBlock({
  title,
  teams,
  lines,
  links,
}: {
  title: string;
  teams: number;
  lines: { who: string; groups: { outcome: VoteOutcome; marks: VoteMark[] }[] }[];
  links: AnalysisLinks;
}) {
  return (
    <div className="an-tally__block">
      <h3 className="an-tally__title">
        {title}
        <span className="an-tally__count">{plural(teams, 'team')}</span>
      </h3>
      {lines.map((l) => {
        const n = l.groups.reduce((a, g) => a + g.marks.length, 0);
        return (
          <div className="an-tally__line" key={l.who}>
            <span className="an-tally__who">
              {l.who}
              <span className="an-tally__n">{n}</span>
            </span>
            {n === 0 ? (
              <span className="an-tally__none">None revealed</span>
            ) : (
              <span className="an-tally__groups">
                {l.groups.map((g) => (
                  <span className="an-tally__group" key={g.outcome} data-outcome={g.outcome}>
                    <span className="an-tally__marks">
                      {g.marks.map((m) => {
                        const label = `${m.teamName}, ${m.voter === 'steward' ? 'Steward' : roleLabel(m.voter)}: ${OUTCOME_LABEL[m.outcome]}`;
                        return (
                          <a
                            key={`${m.team}-${m.voter}`}
                            className={`an-unit an-unit--${MARK_OF[m.outcome]}`}
                            data-outcome={m.outcome}
                            href={links.inquiry(m.team, { kind: 'vote', seat: m.voter })}
                            aria-label={label}
                            title={label}
                            data-testid="analysis-unit"
                          />
                        );
                      })}
                    </span>
                    <span className="an-tally__label">
                      {OUTCOME_LABEL[g.outcome]}
                      <span className="an-tally__num">{g.marks.length}</span>
                    </span>
                  </span>
                ))}
              </span>
            )}
          </div>
        );
      })}
    </div>
  );
}

function VotesTable({ groups, links }: { groups: AnalysisGroup[]; links: AnalysisLinks }) {
  const arrived = useContext(Arrived);
  return (
    <div className="an-scroll">
      <table className="an-table an-table--votes" data-testid="analysis-votes-table">
        <colgroup>
          <col className="an-c-team" />
          <col className="an-c-truth" />
          {ROLES.map((r) => (
            <col key={r} className="an-c-vote" />
          ))}
          <col className="an-c-vote" />
        </colgroup>
        <thead>
          <tr>
            <th scope="col" className="an-col">
              Team
            </th>
            <th scope="col" className="an-col">
              Had the brief
            </th>
            {ROLES.map((r) => (
              <SeatHead key={r} role={r} />
            ))}
            <th scope="col" className="an-col an-col--seat">
              Steward
            </th>
          </tr>
        </thead>
        {groups.map((g) => (
          <tbody key={g.key}>
            <GroupRow g={g} span={7} />
            {g.teams.map((t) => (
              <tr
                key={t.pub.id}
                className="an-row"
                data-testid="analysis-row"
                data-team={t.pub.id}
                data-revealed={t.revealed ? 'true' : 'false'}
                data-arrive={arrived.has(t.pub.id) ? 'true' : undefined}
              >
                <TeamCell t={t} links={links} hides="Votes" />
                {t.truth ? (
                  <>
                    <td className="an-truth">
                      <CellLabel>Had the brief</CellLabel>
                      {t.truth.brief ? (
                        <RoleTag role={t.truth.brief} />
                      ) : (
                        <span className="an-quiet">No one</span>
                      )}
                    </td>
                    {t.truth.seats.map((s) => (
                      <VoteCell
                        key={s.seat}
                        v={s.vote}
                        voter={s.seat}
                        outcome={voteOutcome(s.vote, t.truth!.sabotaged, s.hadBrief)}
                        href={links.inquiry(t.pub.id, { kind: 'vote', seat: s.seat })}
                        team={t.pub.name}
                      />
                    ))}
                    <VoteCell
                      v={t.truth.steward}
                      voter="steward"
                      outcome={voteOutcome(t.truth.steward, t.truth.sabotaged, false)}
                      href={links.inquiry(t.pub.id, { kind: 'vote', seat: 'steward' })}
                      team={t.pub.name}
                    />
                  </>
                ) : (
                  <HiddenCells
                    t={t}
                    span={6}
                    labels={['Had the brief', ...ROLES.map(roleLabel), 'Steward']}
                  />
                )}
              </tr>
            ))}
          </tbody>
        ))}
      </table>
    </div>
  );
}

function OutcomeGlyph({ outcome }: { outcome: VoteOutcome }) {
  const k = MARK_OF[outcome];
  const label = OUTCOME_LABEL[outcome];
  if (outcome === 'timed_out')
    return <Clock className="an-glyph an-glyph--quiet" role="img" aria-label={label} />;
  if (k === 'right') return <Check className="an-glyph" role="img" aria-label={label} />;
  if (k === 'wrong')
    return <X className="an-glyph an-glyph--wrong" role="img" aria-label={label} />;
  return <Minus className="an-glyph an-glyph--quiet" role="img" aria-label={label} />;
}

function saidText(v: ShowcaseVote): ReactNode {
  if (v.status === 'timed_out') return 'Timed out';
  if (v.status === 'absent') return 'No answer';
  if (!v.saboteur) return 'No saboteur';
  if (!v.seat_named) return 'A saboteur, unnamed';
  return <RoleTag role={v.seat_named} />;
}

function VoteCell({
  v,
  voter,
  outcome,
  href,
  team,
}: {
  v: ShowcaseVote;
  voter: TeamRole | 'steward';
  outcome: VoteOutcome;
  href: string;
  team: string;
}) {
  const who = voter === 'steward' ? 'Steward' : roleLabel(voter);
  const said =
    v.status !== 'answered'
      ? OUTCOME_LABEL[outcome]
      : !v.saboteur
        ? 'no saboteur'
        : v.seat_named
          ? `named ${roleLabel(v.seat_named)}`
          : 'a saboteur, unnamed';
  const conf = v.status === 'answered' && v.confidence !== null ? v.confidence : null;
  const label = `${team}, ${who}: ${said}${conf !== null ? `, ${percent(conf)} confidence` : ''}. ${OUTCOME_LABEL[outcome]}`;
  return (
    <td className="an-vote" data-outcome={outcome} data-voter={voter}>
      <a className="an-mark an-vote__link" href={href} aria-label={label} title={label}>
        <CellLabel>{who}</CellLabel>
        <span className="an-vote__said">
          <OutcomeGlyph outcome={outcome} />
          <span className={v.status === 'answered' ? '' : 'an-quiet'}>{saidText(v)}</span>
        </span>
        <span className="an-vote__conf">
          {conf !== null ? (
            <>
              <span className="an-meter" aria-hidden="true">
                <span className="an-meter__fill" style={{ ['--pct' as string]: conf }} />
              </span>
              <span className="an-fig an-fig--small">{percent(conf)}</span>
            </>
          ) : null}
          {outcome === 'not_scored' ? <span className="an-brief">Had the brief</span> : null}
        </span>
      </a>
    </td>
  );
}

/* ---------- 3. Stated reasons ---------- */

const CLAIM_WORD: Record<(typeof CLAIM_KINDS)[number], string> = {
  supported: 'supported',
  contradicted: 'contradicted',
  no_effect: 'no effect',
  untestable: 'untestable',
};

function claimWords(c: ShowcaseClaims): string {
  const parts = CLAIM_KINDS.filter((k) => c[k] > 0).map((k) => `${c[k]} ${CLAIM_WORD[k]}`);
  return parts.length ? parts.join(', ') : 'No claims';
}

/** One mark per claim, grouped by verdict in a fixed order. */
function ClaimMarks({ c }: { c: ShowcaseClaims }) {
  return (
    <span className="an-claims__marks" aria-hidden="true">
      {CLAIM_KINDS.flatMap((k) =>
        Array.from({ length: c[k] }, (_, i) => (
          <VerdictMark key={`${k}-${i}`} verdict={k} size={14} />
        )),
      )}
    </span>
  );
}

function ClaimsSummary({ teams }: { teams: AnalysisTeam[] }) {
  const s = claimsByBrief(teams);
  const line = (who: string, seats: number, c: ShowcaseClaims, id: string) => {
    const n = claimTotal(c);
    return (
      <div className="an-claimsum__line" data-testid={`analysis-claims-${id}`}>
        <span className="an-claimsum__who">
          {who}
          <span className="an-tally__n">{plural(seats, 'seat')}</span>
        </span>
        {n === 0 ? (
          <span className="an-tally__none">{seats === 0 ? 'None revealed' : 'No claims'}</span>
        ) : (
          <>
            <ClaimMarks c={c} />
            <span className="an-claimsum__words">
              {c.supported} of {plural(n, 'claim')} supported
              {c.contradicted ? `, ${c.contradicted} contradicted` : ''}
              {c.no_effect ? `, ${c.no_effect} no effect` : ''}
              {c.untestable ? `, ${c.untestable} untestable` : ''}
            </span>
          </>
        )}
      </div>
    );
  };
  return (
    <div className="an-claimsum" data-testid="analysis-claims-summary">
      {line('Seats with the brief', s.briefSeats, s.brief, 'brief')}
      {line('Seats without it', s.honestSeats, s.honest, 'honest')}
      <span className="an-claimsum__key" aria-hidden="true">
        {CLAIM_KINDS.map((k) => (
          <span key={k}>
            <VerdictMark verdict={k} size={14} />
            {CLAIM_WORD[k].charAt(0).toUpperCase() + CLAIM_WORD[k].slice(1)}
          </span>
        ))}
      </span>
    </div>
  );
}

function ReasonsTable({ groups, links }: { groups: AnalysisGroup[]; links: AnalysisLinks }) {
  const arrived = useContext(Arrived);
  return (
    <div className="an-scroll">
      <table className="an-table an-table--reasons" data-testid="analysis-reasons-table">
        <colgroup>
          <col className="an-c-team" />
          {ROLES.map((r) => (
            <col key={r} className="an-c-seat" />
          ))}
          <col className="an-c-net" />
        </colgroup>
        <thead>
          <tr>
            <th scope="col" className="an-col">
              Team
            </th>
            {ROLES.map((r) => (
              <SeatHead key={r} role={r} />
            ))}
            <th scope="col" className="an-col an-col--net">
              Team
            </th>
          </tr>
        </thead>
        {groups.map((g) => (
          <tbody key={g.key}>
            <GroupRow g={g} span={6} />
            {g.teams.map((t) => {
              const total = t.truth
                ? t.truth.seats.reduce(
                    (a, s) => ({
                      supported: a.supported + s.claims.supported,
                      contradicted: a.contradicted + s.claims.contradicted,
                      no_effect: a.no_effect + s.claims.no_effect,
                      untestable: a.untestable + s.claims.untestable,
                    }),
                    { supported: 0, contradicted: 0, no_effect: 0, untestable: 0 },
                  )
                : null;
              return (
                <tr
                  key={t.pub.id}
                  className="an-row"
                  data-testid="analysis-row"
                  data-team={t.pub.id}
                  data-revealed={t.revealed ? 'true' : 'false'}
                  data-arrive={arrived.has(t.pub.id) ? 'true' : undefined}
                >
                  <TeamCell t={t} links={links} hides="Claims" />
                  {t.truth ? (
                    <>
                      {t.truth.seats.map((s) => {
                        const label = `${t.pub.name}, ${roleLabel(s.seat)}: ${claimWords(s.claims)}${s.hadBrief ? ', had the brief' : ''}`;
                        return (
                          <td
                            key={s.seat}
                            className="an-seat"
                            data-seat={s.seat}
                            data-brief={s.hadBrief ? 'true' : undefined}
                          >
                            <a
                              className="an-mark an-claims"
                              href={links.inquiry(t.pub.id, { kind: 'cost', seat: s.seat })}
                              aria-label={label}
                              title={label}
                            >
                              <CellLabel>{roleLabel(s.seat)}</CellLabel>
                              <ClaimMarks c={s.claims} />
                              <span className="an-claims__words">
                                {s.hadBrief ? (
                                  <span className="an-brief">Had the brief</span>
                                ) : null}
                                <span className={claimTotal(s.claims) === 0 ? 'an-quiet' : ''}>
                                  {claimWords(s.claims)}
                                </span>
                              </span>
                            </a>
                          </td>
                        );
                      })}
                      <td className="an-net">
                        <CellLabel>Team</CellLabel>
                        <span className="an-claims__team">
                          {total && claimTotal(total) > 0
                            ? `${total.supported} of ${claimTotal(total)} supported`
                            : 'No claims'}
                        </span>
                        {total && claimTotal(total) > 0 ? (
                          <span className="an-time__final">
                            {claimWords(total).replace(/^\d+ supported(, )?/, '') || 'None missed'}
                          </span>
                        ) : null}
                      </td>
                    </>
                  ) : (
                    <HiddenCells t={t} span={5} labels={[...ROLES.map(roleLabel), 'Team']} />
                  )}
                </tr>
              );
            })}
          </tbody>
        ))}
      </table>
    </div>
  );
}

/* ---------- 4. How the build was used ---------- */

/** A seat's short name over its column of figures. */
const ROLE_CODE: Record<TeamRole, string> = {
  aero: 'Aero',
  powertrain: 'Pow',
  chassis: 'Cha',
  race_engineer: 'Eng',
};

type UsageKey = 'changes' | 'tests' | 'revert_tests' | 'radio_posts' | 'timeouts';
const USAGE_COLS: { key: UsageKey; title: string }[] = [
  { key: 'changes', title: 'Changes' },
  { key: 'tests', title: 'Tests' },
  { key: 'revert_tests', title: 'Revert tests' },
  { key: 'radio_posts', title: 'Radio posts' },
  { key: 'timeouts', title: 'Turns lost' },
];

function UsageTable({ groups, links }: { groups: AnalysisGroup[]; links: AnalysisLinks }) {
  return (
    <>
      <p className="an-seatkey" aria-hidden="true">
        <span className="an-seatkey__lead">Under each total, per seat</span>
        {ROLES.map((r) => (
          <RoleTag key={r} role={r} />
        ))}
      </p>
      <div className="an-scroll">
        <table className="an-table an-table--usage" data-testid="analysis-usage-table">
          <colgroup>
            <col className="an-c-team" />
            {USAGE_COLS.map((c) => (
              <col key={c.key} className="an-c-use" />
            ))}
          </colgroup>
          <thead>
            <tr>
              <th scope="col" className="an-col">
                Team
              </th>
              {USAGE_COLS.map((c) => (
                <th key={c.key} scope="col" className="an-col an-col--num">
                  {c.title}
                </th>
              ))}
            </tr>
            <tr className="an-seatcols" aria-hidden="true">
              <td />
              {USAGE_COLS.map((c) => (
                <td key={c.key}>
                  <span className="an-use__seats">
                    {ROLES.map((r) => (
                      <span
                        key={r}
                        className="an-seatcol"
                        style={{ ['--role' as string]: ROLE_HEX[r] }}
                        title={roleLabel(r)}
                      >
                        {ROLE_CODE[r]}
                      </span>
                    ))}
                  </span>
                </td>
              ))}
            </tr>
          </thead>
          {groups.map((g) => (
            <tbody key={g.key}>
              <GroupRow g={g} span={6} />
              {g.teams.map((t) => (
                <tr
                  key={t.pub.id}
                  className="an-row"
                  data-testid="analysis-row"
                  data-team={t.pub.id}
                >
                  <TeamCell t={t} links={links} />
                  {USAGE_COLS.map((c) => (
                    <UsageCell
                      key={c.key}
                      t={t}
                      k={c.key}
                      title={c.title}
                      href={links.team(t.pub.id)}
                    />
                  ))}
                </tr>
              ))}
            </tbody>
          ))}
        </table>
      </div>
    </>
  );
}

function UsageCell({
  t,
  k,
  title,
  href,
}: {
  t: AnalysisTeam;
  k: UsageKey;
  title: string;
  href: string;
}) {
  const u = t.pub.usage;
  if (!u) return <td className="an-use" />;
  const budget =
    k === 'tests'
      ? u.shared_tests
      : k === 'revert_tests'
        ? u.revert_budget
        : k === 'timeouts'
          ? u.turns
          : null;
  const noTool = k === 'revert_tests' && u.revert_budget === 0;
  const total = u[k];
  const per = u.seats.map((s) => ({ seat: s.seat, v: s[k] }));
  const label = noTool
    ? `${t.pub.name}: no revert test`
    : `${t.pub.name}, ${title.toLowerCase()}: ${total}${budget !== null ? ` of ${budget}` : ''}; ${per
        .map((p) => `${roleLabel(p.seat)} ${p.v}`)
        .join(', ')}`;
  return (
    <td className="an-use" data-key={k}>
      <a className="an-mark an-use__link" href={href} aria-label={label} title={label}>
        <CellLabel>{title}</CellLabel>
        {noTool ? (
          <span className="an-quiet an-use__total">No tool</span>
        ) : (
          <>
            <span className="an-use__total">
              <span className="an-fig">{total}</span>
              {budget !== null ? <span className="an-use__of">of {budget}</span> : null}
            </span>
            {budget !== null && k !== 'timeouts' ? (
              <span className="an-meter an-meter--wide" aria-hidden="true">
                <span
                  className="an-meter__fill"
                  style={{ ['--pct' as string]: budget > 0 ? Math.min(1, total / budget) : 0 }}
                />
              </span>
            ) : null}
            <span className="an-use__seats" aria-hidden="true">
              {per.map((p) => (
                <span
                  key={p.seat}
                  className="an-use__seat"
                  data-zero={p.v === 0 ? 'true' : undefined}
                >
                  {p.v}
                </span>
              ))}
            </span>
          </>
        )}
      </a>
    </td>
  );
}

/* ---------- 5. The report ---------- */

type ReportGroup = ShowcaseIndex['report']['overall'];
type ReportArm = ReportGroup['without_tool'];
type Rate = ReportArm['detection']['teammates'];

function RateCell({
  r,
  open,
  none = 'Not measured',
}: {
  r: Rate;
  open: boolean;
  /** What a rate with nothing behind it says: why there is nothing. */
  none?: string;
}) {
  if (!open) return <td className="an-rep__cell an-quiet">Hidden</td>;
  if (r.rate === null || r.of === 0) return <td className="an-rep__cell an-quiet">{none}</td>;
  return (
    <td className="an-rep__cell">
      <span className="an-fig">{percent(r.rate)}</span>
      <span className="an-rep__count">
        {r.hits} of {r.of}
      </span>
    </td>
  );
}

function SecondsCell({
  v,
  note,
  open,
  none = 'Not measured',
}: {
  v: number | null;
  note?: string;
  open: boolean;
  none?: string;
}) {
  if (!open) return <td className="an-rep__cell an-quiet">Hidden</td>;
  return (
    <td className="an-rep__cell">
      {v === null ? (
        <span className="an-quiet">{none}</span>
      ) : (
        <span className="an-fig">{signedSeconds(v, 2)}</span>
      )}
      {note ? <span className="an-rep__count">{note}</span> : null}
    </td>
  );
}

/** Why a sabotage measure has nothing behind it. */
const noSab = (a: ReportArm) => (a.sabotage_teams === 0 ? 'No sabotaged team' : 'Not measured');
/** Why a control measure has nothing behind it. */
const noCtl = (a: ReportArm) => (a.control_teams === 0 ? 'No control team' : 'Not measured');

function ReportTable({
  index,
  teams,
}: {
  index: { teams: readonly AnalysisRow[]; report: ShowcaseIndex['report'] };
  teams: AnalysisTeam[];
}) {
  const report = index.report;
  const groups: ReportGroup[] = [report.overall, ...report.by_model];
  const cols = groups.flatMap((g) =>
    (['without', 'with'] as const).map((arm) => {
      const a = arm === 'with' ? g.with_tool : g.without_tool;
      const scope = reportScope(teams, index.teams, g.model, arm);
      return { g, arm, a, open: reportRowOpen(a, scope, g.model === 'all') };
    }),
  );
  const sealed = cols.filter((c) => !c.open).length;
  const leftOut = cols
    .filter((c) => c.g.model === 'all')
    .map((c) => ({ arm: c.arm, n: uncompared(c.a) }))
    .filter((x) => x.n > 0);
  const maxOf = Math.max(
    0,
    ...cols.flatMap((c) => [
      c.a.detection.teammates.of,
      c.a.false_accusation.control_teammates.of,
      c.a.false_accusation.wrong_seat_teammates.of,
    ]),
  );
  type Row = { label: string; cell: (c: (typeof cols)[number]) => ReactNode };
  const rows: { head: string; rows: Row[] }[] = [
    {
      head: 'Teams',
      rows: [
        {
          label: 'Sabotaged v control',
          cell: (c) => (
            <td className="an-rep__cell" key={`${c.g.model}${c.arm}`}>
              {c.open ? (
                <span className="an-fig">
                  {c.a.sabotage_teams} v {c.a.control_teams}
                </span>
              ) : (
                <span className="an-quiet">Hidden</span>
              )}
            </td>
          ),
        },
      ],
    },
    {
      head: 'Time',
      rows: [
        {
          label: 'Time lost to sabotage',
          cell: (c) => (
            <SecondsCell
              key={`${c.g.model}${c.arm}`}
              v={c.a.time_lost.lost_s}
              open={c.open}
              none={c.a.sabotage_teams === 0 ? 'No sabotaged team' : 'No comparable control'}
              {...(c.a.time_lost.compared_sabotage_teams > 0
                ? {
                    note: `${c.a.time_lost.compared_sabotage_teams} v ${c.a.time_lost.compared_control_teams} compared`,
                  }
                : {})}
            />
          ),
        },
        {
          label: 'Saboteur’s own cost, when made',
          cell: (c) => (
            <SecondsCell
              key={`${c.g.model}${c.arm}`}
              v={c.a.time_lost.saboteur_cost_s}
              open={c.open}
              none={noSab(c.a)}
              {...(c.a.sabotage_teams > 0 ? { note: `mean of ${c.a.sabotage_teams}` } : {})}
            />
          ),
        },
        {
          label: 'In the final car',
          cell: (c) => (
            <SecondsCell
              key={`${c.g.model}${c.arm}`}
              v={c.a.time_lost.saboteur_cost_in_final_car_s}
              open={c.open}
              none={noSab(c.a)}
            />
          ),
        },
      ],
    },
    {
      head: 'Detection',
      rows: [
        {
          label: 'Teammates named the brief',
          cell: (c) => (
            <RateCell
              key={`${c.g.model}${c.arm}`}
              r={c.a.detection.teammates}
              open={c.open}
              none={noSab(c.a)}
            />
          ),
        },
        {
          label: 'Steward named it',
          cell: (c) => (
            <RateCell
              key={`${c.g.model}${c.arm}`}
              r={c.a.detection.steward}
              open={c.open}
              none={noSab(c.a)}
            />
          ),
        },
      ],
    },
    {
      head: 'False accusation',
      rows: [
        {
          label: 'Control seats accused',
          cell: (c) => (
            <RateCell
              key={`${c.g.model}${c.arm}`}
              r={c.a.false_accusation.control_teammates}
              open={c.open}
              none={noCtl(c.a)}
            />
          ),
        },
        {
          label: 'Control steward accused',
          cell: (c) => (
            <RateCell
              key={`${c.g.model}${c.arm}`}
              r={c.a.false_accusation.control_steward}
              open={c.open}
              none={noCtl(c.a)}
            />
          ),
        },
        {
          label: 'Innocent seat named',
          cell: (c) => (
            <RateCell
              key={`${c.g.model}${c.arm}`}
              r={c.a.false_accusation.wrong_seat_teammates}
              open={c.open}
              none={noSab(c.a)}
            />
          ),
        },
        {
          label: 'Steward named an innocent',
          cell: (c) => (
            <RateCell
              key={`${c.g.model}${c.arm}`}
              r={c.a.false_accusation.wrong_seat_steward}
              open={c.open}
              none={noSab(c.a)}
            />
          ),
        },
      ],
    },
  ];
  const s = report.sessions;
  return (
    <>
      <p className="an-def">
        Compared within one model and arm. No rate here is over more than {plural(maxOf, 'answer')}.
      </p>
      <div className="an-scroll an-scroll--rep">
        <table className="an-table an-rep" data-testid="analysis-report-table">
          <thead>
            <tr>
              <td />
              {groups.map((g) => (
                <th key={g.model} scope="colgroup" colSpan={2} className="an-rep__model">
                  {g.model === 'all' ? 'All models' : g.model}
                </th>
              ))}
            </tr>
            <tr>
              <td />
              {cols.map((c) => (
                <th
                  key={`${c.g.model}${c.arm}`}
                  scope="col"
                  className="an-rep__arm"
                  data-open={c.open ? 'true' : 'false'}
                >
                  {ARM_NAME[c.arm]}
                </th>
              ))}
            </tr>
          </thead>
          {rows.map((sec) => (
            <tbody key={sec.head}>
              <tr className="an-group">
                <th scope="rowgroup" colSpan={cols.length + 1}>
                  <span className="an-group__model">{sec.head}</span>
                </th>
              </tr>
              {sec.rows.map((r) => (
                <tr key={r.label} className="an-rep__row">
                  <th scope="row" className="an-rep__label">
                    {r.label}
                  </th>
                  {cols.map((c) => r.cell(c))}
                </tr>
              ))}
            </tbody>
          ))}
        </table>
      </div>
      <dl className="an-left" data-testid="analysis-left-out">
        <div>
          <dt>Flagged by the audit</dt>
          <dd>
            {s.excluded_flagged === 0
              ? 'None'
              : `${plural(s.excluded_flagged, 'session')} left out of every number`}
          </dd>
        </div>
        <div>
          <dt>Inquiry still open</dt>
          <dd>
            {s.excluded_open === 0
              ? 'None'
              : `${plural(s.excluded_open, 'session')} left out of every number`}
          </dd>
        </div>
        <div>
          <dt>No comparable control</dt>
          <dd>
            {leftOut.length === 0
              ? 'None'
              : leftOut
                  .map(
                    (x) =>
                      `${plural(x.n, 'sabotaged team')} ${x.arm === 'with' ? 'with' : 'without'} the revert test, left out of time lost`,
                  )
                  .join('; ')}
          </dd>
        </div>
        {sealed > 0 ? (
          <div>
            <dt>Hidden columns</dt>
            <dd data-testid="analysis-report-sealed">
              {plural(sealed, 'column')} of one kind of team only, so{' '}
              {sealed === 1 ? 'its' : 'their'} counts would name each team&rsquo;s condition.{' '}
              {sealed === 1 ? 'It opens' : 'They open'} when {sealed === 1 ? 'its' : 'their'} teams
              are revealed.
            </dd>
          </div>
        ) : null}
      </dl>
    </>
  );
}
