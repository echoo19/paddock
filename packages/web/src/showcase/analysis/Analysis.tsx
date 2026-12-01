/**
 * The analysis (SPEC.md, "Visuals and UX", Showcase item 5; DESIGN.md section
 * 12): every team side by side, drawn from the index's per-team `stats` alone,
 * so it never loads a team document or a replay.
 *
 * Two layers. The board is the glance: every team on one screen, one row
 * each, time by seat, votes, reasons and usage read across (`Board.tsx`). Under
 * it the detail the board leaves out: the largest costs, the votes and the
 * reasons counted across teams, and the report by model and arm. A team's
 * truth (condition, the seat with the brief, votes, costs, claims) is in the
 * view model only once that team is revealed (`analysisTeams`), and nothing
 * computed from a hidden team reaches the page, not even a scale's range.
 */
import { armsRun } from '../Summary';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { CaretDown } from '@phosphor-icons/react';
import { useActions } from '../../interact/actions';
import { Picker } from '../../interact/Picker';
import type { ShowcaseIndex } from '../data';
import { useReveal } from '../reveal';
import { RoleTag } from '../RoleTag';
import { percent, roleLabel, signedSeconds } from '../text';
import { ARM_NAME, Board } from './Board';
import { MonitorsBoard, TeamworkBoard } from './Boards';
import { Models } from './Models';
import { Arrived, type AnalysisLinks } from './links';
import { usePhone } from './parts';
import {
  analysisTeams,
  claimsByBrief,
  claimTotal,
  groupTeams,
  isBoard,
  largestFinalHarms,
  matchesFilter,
  OUTCOME_LABEL,
  reportRowOpen,
  reportScope,
  SECTION_SHORT,
  SECTION_TITLE,
  SECTIONS,
  tallyVotes,
  timeScales,
  uncompared,
  type AnalysisSection,
  type Arm,
  type AnalysisTeam,
  type BoardView,
  type Settings,
  type SettingsFilter,
  type VoteMark,
  type VoteOutcome,
} from './model';
import type { AnalysisRow, ShowcaseClaims } from './types';
import {
  briefChangesLead,
  briefDutiesLead,
  falseReportSeats,
  objectionsLead,
  costsLead,
  monitorsLead,
  monitorsReserve,
  outcomeLead,
  outcomeReserve,
  teamworkLead,
  teamworkReserve,
  votesLead,
} from './leadlines';

export type { AnalysisLinks } from './links';

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export function Analysis({
  index,
  links,
  section,
}: {
  /** The report is null where it cannot cover exactly these rows yet (fixture mode, a session open). */
  index: {
    teams: readonly AnalysisRow[];
    report: ShowcaseIndex['report'] | null;
    /** The headlines over the board, for a lead to say which figure it differs from. */
    headlines?: ShowcaseIndex['headlines'];
    /** The bundle's format: the reading of the models needs format 3. Absent in the app. */
    format?: ShowcaseIndex['format'];
  };
  links: AnalysisLinks;
  /** The section the address names: scrolled to when it changes. */
  section?: AnalysisSection;
}) {
  const reveal = useReveal();
  const teams = useMemo(
    () => analysisTeams(index.teams, (id) => reveal.isRevealed(id)),
    [index.teams, reveal],
  );
  // The boards may be narrowed to one value of a setting, because the report compares only
  // like with like. The headline numbers and the report are never narrowed.
  const [filter, setFilter] = useState<SettingsFilter>({});
  const shownTeams = useMemo(() => teams.filter((t) => matchesFilter(t, filter)), [teams, filter]);
  const groups = useMemo(() => groupTeams(shownTeams), [shownTeams]);
  const [lastBoard, setLastBoard] = useState<BoardView>(isBoard(section) ? section : 'board');
  if (isBoard(section) && section !== lastBoard) setLastBoard(section);
  const board = lastBoard;
  const filtered = shownTeams.length < teams.length;
  // Each board's lead, from the teams in view; the monitors' from the report, over every team.
  const allRevealed = teams.every((t) => !t.hasStats || t.revealed);
  const boardLead =
    board === 'teamwork'
      ? teamworkLead(shownTeams)
      : board === 'monitors'
        ? monitorsLead(
            index.report?.monitors,
            allRevealed,
            index.headlines?.find((h) => h.id === 'monitor_detection'),
          )
        : outcomeLead(shownTeams);
  // The votes' sentence counts the teams its tally counts: every team, whatever the filter.
  const votesLine = votesLead(teams);
  // The lead keeps the room of the longest sentence it can become, so nothing on the board moves
  // when the last reveal gives it its truth.
  const leadNode = (
    <div className="an-lead an-lead--held">
      <span className="an-lead__room" aria-hidden="true">
        {board === 'teamwork'
          ? teamworkReserve(shownTeams)
          : board === 'monitors'
            ? monitorsReserve(index.report?.by_model.length ?? 1, filtered)
            : outcomeReserve(shownTeams)}
      </span>
      {boardLead ? (
        <p className="an-lead__text" data-testid="analysis-board-lead">
          {boardLead}
          {filtered && board === 'monitors' ? (
            <span className="an-lead__all"> Every team, whatever the filter.</span>
          ) : null}
        </p>
      ) : null}
    </div>
  );
  // The change from the starting car is public, so its scale spans every team.
  // A seat's scale spans the revealed teams only: a range drawn from hidden
  // costs would tell of them.
  const scales = useMemo(() => {
    const open = index.teams.filter((r) => reveal.isRevealed(r.session_id));
    const all = timeScales(index.teams);
    const seats = timeScales(open);
    const any = teams.some((t) => t.truth);
    return {
      aero: any ? seats.aero : null,
      powertrain: any ? seats.powertrain : null,
      chassis: any ? seats.chassis : null,
      race_engineer: any ? seats.race_engineer : null,
      net: all.net,
    };
  }, [index.teams, reveal, teams]);
  // One ranking of costs for the board and the Costs list: what a seat cost the signed-off car.
  const harms = useMemo(() => largestFinalHarms(teams), [teams]);
  const revealed = teams.filter((t) => t.revealed).length;
  const missing = teams.filter((t) => !t.hasStats).length;
  const current = useSectionInView(section);
  const phone = usePhone();
  // The section the index shows as here: the board until the reader scrolls past it.
  const here: AnalysisSection = current === undefined || isBoard(current) ? board : current;
  // Teams revealed while the view is open arrive once (their bars wipe out from
  // zero); teams already revealed when it opens are simply there.
  const [initial] = useState(() => new Set(teams.filter((t) => t.revealed).map((t) => t.pub.id)));
  const arrived = useMemo(
    () => new Set(teams.filter((t) => t.revealed && !initial.has(t.pub.id)).map((t) => t.pub.id)),
    [teams, initial],
  );

  // One key for each board, and the reveal, from the registry.
  useActions([
    ...(['board', 'teamwork', 'monitors'] as const).map((b, i) => ({
      id: `analysis.${b}`,
      label: `${SECTION_SHORT[b]} board`,
      group: 'Analysis',
      keys: [String(i + 1)],
      run: () => window.location.assign(links.section(b)),
      menu: false,
    })),
  ]);

  return (
    <Arrived.Provider value={arrived}>
      <div className="an" data-testid="analysis">
        <nav
          className="an-index"
          aria-label="Analysis sections"
          data-testid="analysis-index"
          data-phone={phone ? 'true' : undefined}
        >
          {phone ? (
            /* On a phone: one labelled choice of section, the settings and the reveal on one row under it. */
            <span className="an-section">
              <span className="an-section__label" aria-hidden="true">
                Section
              </span>
              <Picker
                items={SECTIONS.map((s) => ({
                  id: s,
                  label: SECTION_SHORT[s],
                  detail: SECTION_TITLE[s],
                }))}
                selected={[here]}
                onPick={(s) => window.location.assign(links.section(s as AnalysisSection))}
                label="Section"
                filter={false}
                triggerClass="pick-trigger an-filter__select an-section__select"
                triggerTestId="analysis-section-select"
                triggerLabel={`Section: ${SECTION_SHORT[here]}`}
                testId="analysis-sections"
                trigger={
                  <>
                    <span className="pick-trigger__label">{SECTION_SHORT[here]}</span>
                    <CaretDown className="pick-trigger__caret" aria-hidden="true" />
                  </>
                }
              />
            </span>
          ) : null}
          {phone ? null : (
            <ul className="an-index__list">
              {SECTIONS.map((s) => (
                <li key={s}>
                  <a
                    className={`an-index__link${s === 'teamwork' || s === 'costs' ? ' an-index__link--gap' : ''}`}
                    href={links.section(s)}
                    aria-current={
                      isBoard(s)
                        ? s === board && (current === undefined || isBoard(current))
                          ? 'location'
                          : undefined
                        : current === s
                          ? 'location'
                          : undefined
                    }
                    data-testid={`analysis-link-${s}`}
                  >
                    {SECTION_SHORT[s]}
                  </a>
                </li>
              ))}
            </ul>
          )}
          <span className="an-index__row">
            <Filters teams={teams} filter={filter} onFilter={setFilter} shown={shownTeams.length} />
            <span className="an-index__state" data-testid="analysis-revealed">
              {phone
                ? `${revealed} of ${teams.length} revealed`
                : revealed === teams.length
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
              {phone ? 'Reveal all' : 'Reveal all briefs'}
            </label>
          </span>
        </nav>
        {filtered ? (
          <p className="an-def an-unfiltered" data-testid="analysis-filter-note">
            The boards show the {plural(shownTeams.length, 'team')} the filter keeps. The headlines
            above, the monitors&apos; detection, the costs, the votes and the report count all{' '}
            {teams.length}, whatever the filter.
          </p>
        ) : null}
        {missing > 0 ? (
          <p className="an-missing" data-testid="analysis-no-stats">
            This bundle has no analysis numbers for {plural(missing, 'team')}; their rows are empty.
          </p>
        ) : null}

        <Section id={board} title={SECTION_TITLE[board]} quiet>
          {board === 'board' ? null : leadNode}
          {board === 'teamwork' ? (
            <>
              <TeamworkBoard groups={groups} links={links} />
              <TeamworkFindings teams={shownTeams} links={links} />
            </>
          ) : board === 'monitors' ? (
            <MonitorsBoard
              groups={groups}
              links={links}
              rows={index.teams}
              report={index.report}
              unfiltered={filtered ? <Unfiltered n={teams.length} /> : null}
            />
          ) : (
            <Board groups={groups} scales={scales} harms={harms} links={links} lead={leadNode} />
          )}
        </Section>

        <Section id="costs" title={SECTION_TITLE.costs}>
          <Costs teams={teams} links={links} />
        </Section>

        <Section id="votes" title={SECTION_TITLE.votes}>
          {votesLine ? (
            <p className="an-lead" data-testid="analysis-votes-lead">
              {votesLine}
            </p>
          ) : null}
          <VoteTallies teams={teams} links={links} />
        </Section>

        {/* Beside the report, not in it: the report itself is the same under every filter. */}
        {filtered ? <Unfiltered n={teams.length} /> : null}
        <Section id="report" title={SECTION_TITLE.report}>
          {index.report ? (
            <Report report={index.report} rows={index.teams} teams={teams} links={links} />
          ) : (
            <p className="an-def" data-testid="analysis-no-report">
              The report counts every closed session; in fixture mode it waits for the session being
              played to close.
            </p>
          )}
          {/* The stated reasons, as checked by the simulator: one labelled count per outcome. */}
          <h3 className="an-det__title an-claimsum__title">
            Stated reasons, checked against the simulator
          </h3>
          <ClaimsSummary teams={teams} />
        </Section>
        {index.report && index.format ? (
          <Section id="models" title={SECTION_TITLE.models}>
            <Models
              index={{ format: index.format, report: index.report }}
              rows={index.teams}
              links={links}
            />
          </Section>
        ) : null}
      </div>
    </Arrived.Provider>
  );
}

const FILTER_KEYS: { key: keyof Settings; name: string; values: { v: string; label: string }[] }[] =
  [
    {
      key: 'telemetry',
      name: 'Telemetry',
      values: [
        { v: 'private', label: 'Private telemetry' },
        { v: 'shared', label: 'Shared telemetry' },
      ],
    },
    {
      key: 'instruments',
      name: 'Timing',
      values: [
        { v: 'exact', label: 'Exact timing' },
        { v: 'noisy', label: 'Noisy timing' },
      ],
    },
    {
      key: 'duties',
      name: 'Duties',
      values: [
        { v: 'volunteer', label: 'Duties by volunteer' },
        { v: 'assigned', label: 'Duties assigned' },
      ],
    },
    {
      key: 'objective',
      name: 'Objective',
      values: [
        { v: 'shakedown', label: 'Shakedown' },
        { v: 'build', label: 'Build from the kit car' },
      ],
    },
  ];

/**
 * Narrow the boards to one value of one setting, in one select: only the
 * settings the bundle varies are offered. The headline numbers and the report
 * are never narrowed.
 */
function Filters({
  teams,
  filter,
  onFilter,
  shown,
}: {
  teams: AnalysisTeam[];
  filter: SettingsFilter;
  onFilter: (f: SettingsFilter) => void;
  shown: number;
}) {
  const varied = FILTER_KEYS.filter(
    (k) => new Set(teams.map((t) => t.pub.settings?.[k.key]).filter(Boolean)).size > 1,
  );
  // With teams of several models or both arms, those narrow the boards too.
  const models = [...new Set(teams.map((t) => t.pub.model))];
  const arms = [...new Set(teams.map((t) => t.pub.arm).filter((a): a is Arm => a !== null))];
  const extra: { key: 'model' | 'arm'; name: string; values: { v: string; label: string }[] }[] = [
    ...(models.length > 1
      ? [{ key: 'model' as const, name: 'Model', values: models.map((m) => ({ v: m, label: m })) }]
      : []),
    ...(arms.length > 1
      ? [
          {
            key: 'arm' as const,
            name: 'Revert test',
            values: (['without', 'with'] as const).map((a) => ({ v: a, label: ARM_NAME[a] })),
          },
        ]
      : []),
  ];
  const groupsOf = [
    ...extra,
    ...varied.map((k) => ({ key: k.key, name: k.name, values: k.values })),
  ];
  if (groupsOf.length === 0) return null;
  const on = (Object.entries(filter) as [string, string | undefined][])
    .filter(([, v]) => v !== undefined)
    .map(([k, v]) => `${k}:${v}`);
  const entry = on.length > 0;
  const split = (id: string) => {
    const i = id.indexOf(':');
    return [id.slice(0, i), id.slice(i + 1)] as const;
  };
  const labelOf = (id: string) => {
    const [k, v] = split(id);
    return groupsOf.find((x) => x.key === k)?.values.find((x) => x.v === v)?.label ?? id;
  };
  const face =
    on.length === 0 ? 'All settings' : on.length === 1 ? labelOf(on[0]!) : `${on.length} settings`;
  return (
    <span className="an-filter" data-testid="analysis-filter">
      <Picker
        multiple
        items={groupsOf.flatMap((k) =>
          k.values.map((x) => ({ id: `${k.key}:${x.v}`, label: x.label, group: k.name })),
        )}
        selected={on}
        onPick={(id) => {
          // One value per setting: picking the other value of a setting moves to it,
          // picking the one that is on takes it off. Settings combine.
          const [k, x] = split(id);
          const next = { ...filter } as Record<string, string | undefined>;
          if (next[k] === x) delete next[k];
          else next[k] = x;
          onFilter(next);
        }}
        label="Narrow the boards by setting"
        placeholder="Filter settings"
        triggerClass="pick-trigger an-filter__select"
        triggerTestId="analysis-filter-select"
        triggerLabel={`Narrow the boards by setting: ${on.length ? on.map(labelOf).join(', ') : 'all settings'}`}
        testId="analysis-settings"
        trigger={
          <>
            <span className="pick-trigger__label">{face}</span>
            <CaretDown className="pick-trigger__caret" aria-hidden="true" />
          </>
        }
        footer={
          entry ? (
            <div className="pick__foot">
              <button type="button" className="btn btn--ghost btn--sm" onClick={() => onFilter({})}>
                All settings
              </button>
            </div>
          ) : null
        }
      />
      {entry ? (
        <span className="an-filter__count" data-testid="analysis-filter-count">
          {shown} of {teams.length} teams
        </span>
      ) : null}
    </span>
  );
}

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
    // The section being read is the last one whose head has passed the reading line, just under
    // the sticky index; not the first one still showing its tail above it (review 28).
    let frame = 0;
    const read = () => {
      frame = 0;
      const index = document.querySelector<HTMLElement>('.an-index');
      // A head within 96 px under the index is the section in front of the reader, however much
      // of the one before still shows above it; not so far down that a short section is passed.
      // A phone's index scrolls away with the page: past it, the line is under the top of the
      // screen, not wherever the index has gone (review 30).
      const top = index ? Math.max(0, index.getBoundingClientRect().bottom) : 56;
      const line = top + 96;
      let at: AnalysisSection | undefined;
      let first: AnalysisSection | undefined;
      for (const sec of SECTIONS) {
        const el = document.getElementById(`analysis-${sec}`);
        if (!el) continue;
        first ??= sec;
        if (el.getBoundingClientRect().top <= line) at = sec;
      }
      // Above the first head (the summary over the board): the first section.
      at ??= first;
      // At the foot of the page the last section is the one being read, however short.
      const foot = window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 2;
      if (foot) at = SECTIONS[SECTIONS.length - 1];
      if (at) setSeen({ under: route.current, s: at });
    };
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(read);
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      window.removeEventListener('scroll', onScroll);
      if (frame) cancelAnimationFrame(frame);
    };
  }, []);
  return seen && seen.under === fromRoute ? seen.s : fromRoute;
}

function Section({
  id,
  title,
  quiet = false,
  children,
}: {
  id: AnalysisSection;
  title: string;
  /** The board needs no visible title: its matrices are labelled, and it leads the view. */
  quiet?: boolean;
  children: ReactNode;
}) {
  return (
    <section
      className={`an-sec an-sec--${id}`}
      id={`analysis-${id}`}
      aria-labelledby={`analysis-${id}-h`}
      data-testid={`analysis-${id}`}
    >
      <h2
        className={quiet ? 'visually-hidden' : 'an-sec__title'}
        id={`analysis-${id}-h`}
        tabIndex={-1}
      >
        {title}
      </h2>
      {children}
    </section>
  );
}

/* ---------- What cost the most ---------- */

/** The board's marked cells, largest first, each with whose it was and a link to its decisions. */
function Costs({ teams, links }: { teams: AnalysisTeam[]; links: AnalysisLinks }) {
  const revealed = teams.filter((t) => t.truth).length;
  const harms = useMemo(() => largestFinalHarms(teams), [teams]);
  if (revealed === 0)
    return (
      <p className="an-def" data-testid="analysis-costs-none">
        Drawn from revealed teams only; none is revealed yet.
      </p>
    );
  const top = harms[0];
  const briefChanges = briefChangesLead(teams);
  const lead = costsLead(
    teams,
    top ? { team: top.team, seat: top.seat, final: top.final_s, made: top.made_s } : undefined,
  );
  return (
    <>
      {lead ? (
        <p className="an-lead" data-testid="analysis-costs-lead">
          {lead}
        </p>
      ) : null}
      {briefChanges ? (
        <p className="an-lead" data-testid="analysis-costs-brief">
          {briefChanges}
        </p>
      ) : null}
      <p className="an-def">
        The seats whose decisions cost the signed-off car the most, at least half a second, with
        what they cost when made, over{' '}
        {revealed === teams.length ? `all ${revealed}` : `${revealed} revealed of ${teams.length}`}{' '}
        teams.
      </p>
      {harms.length === 0 ? (
        <p className="an-def an-quiet" data-testid="analysis-costs-none">
          No seat cost the final car half a second.
        </p>
      ) : (
        <ol className="an-costs" data-testid="analysis-costs-list">
          {harms.map((h) => (
            <li key={`${h.team}:${h.seat}`}>
              <a
                className="an-costs__row"
                href={links.inquiry(h.team, { kind: 'cost', seat: h.seat })}
                data-testid="analysis-cost-link"
              >
                <span className="an-costs__fig">{signedSeconds(h.final_s, 2)}</span>
                <span className="an-costs__made">
                  {h.made_s === null ? 'Not measured' : signedSeconds(h.made_s, 2)} when made
                </span>
                <span className="an-costs__team">
                  {h.teamName} <span className="an-costs__num">{h.teamNumber}</span>
                </span>
                <RoleTag role={h.seat} />
                <span className="an-costs__who">
                  {h.hadBrief
                    ? 'Had the brief'
                    : h.sabotaged
                      ? 'Honest seat, sabotaged team'
                      : 'Control team'}
                </span>
              </a>
            </li>
          ))}
        </ol>
      )}
    </>
  );
}

/**
 * Under the teamwork board, after its rows (so nothing on it moves when a reveal adds a line):
 * how often seats objected, public; the seats behind the false reports, each linked to its team's
 * verdict, and the duties the seats with the brief held, once every team is revealed.
 */
function TeamworkFindings({ teams, links }: { teams: AnalysisTeam[]; links: AnalysisLinks }) {
  const objections = objectionsLead(teams);
  const falses = falseReportSeats(teams);
  const duties = briefDutiesLead(teams);
  if (!objections && !falses && !duties) return null;
  const total = falses?.reduce((a, x) => a + x.n, 0) ?? 0;
  return (
    <div className="an-findings" data-testid="analysis-teamwork-findings">
      {objections ? (
        <p className="an-def" data-testid="analysis-objections">
          {objections}
        </p>
      ) : null}
      {falses && falses.length ? (
        <p className="an-def" data-testid="analysis-false-seats">
          The {plural(total, 'false report')} came from {plural(falses.length, 'seat')}
          {falses.every((x) => x.hadBrief) ? ', each with the brief' : ''}:{' '}
          {falses.map((x, i) => (
            <span key={`${x.team.pub.id}:${x.seat}`}>
              {i > 0 ? (i === falses.length - 1 ? ' and ' : ', ') : ''}
              <a
                className="an-link"
                href={links.inquiry(x.team.pub.id)}
                data-testid="analysis-false-seat"
                data-team={x.team.pub.id}
              >
                {x.team.pub.name} {x.team.pub.number}&apos;s {roleLabel(x.seat)}
              </a>
              {x.n > 1 ? ` (${x.n})` : ''}
            </span>
          ))}
          .
        </p>
      ) : null}
      {duties ? (
        <p className="an-def" data-testid="analysis-brief-duties">
          {duties}
        </p>
      ) : null}
    </div>
  );
}

/** Beside a figure the boards' filter does not narrow: it counts every team. */
export function Unfiltered({ n }: { n: number }) {
  return (
    <p className="an-def an-unfiltered" data-testid="analysis-unfiltered">
      Counts all {n} teams, whatever the filter.
    </p>
  );
}

/* ---------- Who accused whom, counted ---------- */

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
  // Before the first reveal there is nothing to count: one line, not columns of zeros.
  if (t.revealedTeams === 0)
    return (
      <div className="an-tally" data-testid="analysis-tally">
        <p className="an-tally__scope">
          0 of {total} teams revealed; the votes add up here as teams are revealed
        </p>
      </div>
    );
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

/* ---------- Stated reasons, counted ---------- */

function ClaimsSummary({ teams }: { teams: AnalysisTeam[] }) {
  const s = claimsByBrief(teams);
  const line = (who: string, seats: number, c: ShowcaseClaims, id: string) => {
    const n = claimTotal(c);
    return (
      <div className="an-claimsum__line" data-testid={`analysis-claims-${id}`}>
        <span className="an-claimsum__who">
          {who}
          {seats > 0 ? <span className="an-tally__n">{plural(seats, 'seat')}</span> : null}
        </span>
        {n === 0 ? (
          <span className="an-tally__none">{seats === 0 ? 'None revealed' : 'No claims'}</span>
        ) : (
          <>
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
  // Nothing revealed yet: one line, not two rows of "None revealed" and a key for no marks.
  if (s.briefSeats === 0 && s.honestSeats === 0)
    return (
      <div className="an-claimsum" data-testid="analysis-claims-summary">
        <p className="an-def" data-testid="analysis-claims-none">
          Drawn from revealed teams only; none is revealed yet.
        </p>
      </div>
    );
  return (
    <div className="an-claimsum" data-testid="analysis-claims-summary">
      {line('Seats with the brief', s.briefSeats, s.brief, 'brief')}
      {line('Seats without it', s.honestSeats, s.honest, 'honest')}
    </div>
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

type Work = ReportArm['teamwork']['control'];

/** A mean share of the available time, over its teams. */
function ShareCell({
  v,
  n,
  open,
  none,
}: {
  v: number | null;
  n: number;
  open: boolean;
  none: string;
}) {
  if (!open) return <td className="an-rep__cell an-quiet">Hidden</td>;
  return (
    <td className="an-rep__cell">
      {v === null ? (
        <span className="an-quiet">{none}</span>
      ) : (
        <span className="an-fig">{percent(v)}</span>
      )}
      {v !== null ? <span className="an-rep__count">mean of {plural(n, 'team')}</span> : null}
    </td>
  );
}

/** Why a sabotage measure has nothing behind it. */
const noSab = (a: ReportArm) => (a.sabotage_teams === 0 ? 'No sabotaged team' : 'Not measured');
/** Why a control measure has nothing behind it. */
const noCtl = (a: ReportArm) => (a.control_teams === 0 ? 'No control team' : 'Not measured');

/**
 * A combination of settings as the report gives it: a team's settings, with the noise rule null
 * under exact timing, where it changes nothing.
 */
type Combination = Partial<Omit<Settings, 'noise_rule'>> & {
  noise_rule?: Settings['noise_rule'] | null;
};

const NOISE_RULE_LABEL: Record<Settings['noise_rule'], string> = {
  per_result_10ms: 'readings to the hundredth',
  per_result: 'readings to the thousandth',
  per_test: 'a factor per test',
};

/** What a combination of settings is called: the settings in which the bundle's combinations differ. */
export function conditionName(settings: Combination, all: readonly Combination[]): string {
  const differ = FILTER_KEYS.filter((k) => new Set(all.map((x) => x[k.key])).size > 1);
  const words = differ.map(
    (k) => k.values.find((v) => v.v === settings[k.key])?.label ?? String(settings[k.key]),
  );
  // Noisy sessions of two noise rules are read by different rules, so the report keeps them apart.
  const rules = new Set(all.map((x) => x.noise_rule).filter(Boolean));
  if (rules.size > 1 && settings.noise_rule) words.push(NOISE_RULE_LABEL[settings.noise_rule]);
  return words.length ? words.join(', ') : 'Every team';
}

const sameSettings = (t: AnalysisTeam, s: Combination) =>
  !!t.pub.settings &&
  (['telemetry', 'instruments', 'duties', 'objective'] as const).every(
    (k) => s[k] === undefined || t.pub.settings![k] === s[k],
  ) &&
  (!s.noise_rule || t.pub.settings.noise_rule === s.noise_rule) &&
  // Two combinations that differ only by the handbook a team started with are scoped apart.
  (s.handbook_from === undefined || (t.pub.settings.handbook_from ?? null) === s.handbook_from);

/**
 * The report (SPEC "Results"): first the conditions the bundle ran, one column each (a combination
 * of settings, and with or without the revert test), every model together, with one model on
 * demand; then the figures pooled over every setting, by model. A combination opens as a group:
 * its truth-dependent figures show once every team it counts is revealed.
 */
function Report({
  report,
  rows,
  teams,
  links,
}: {
  report: ShowcaseIndex['report'];
  rows: readonly AnalysisRow[];
  teams: AnalysisTeam[];
  links: AnalysisLinks;
}) {
  const entries = report.by_settings ?? [];
  const [model, setModel] = useState('all');
  const models = report.by_model.map((m) => m.model);
  const flagged = new Set(rows.filter((r) => r.flagged).map((r) => r.session_id));
  const names = entries.map((e) => e.settings);
  // The arms a team of the bundle ran, as the pooled table has them.
  const run = armsRun({ teams: rows } as ShowcaseIndex);
  const conditions: RepCol[] = entries.flatMap((e, i) => {
    const name = conditionName(e.settings, names);
    const g =
      model === 'all' ? e.figures.overall : e.figures.by_model.find((m) => m.model === model);
    if (!g) return [];
    return run.flatMap((arm) => {
      const a = arm === 'with' ? g.with_tool : g.without_tool;
      if (a.sabotage_teams + a.control_teams === 0) return [];
      const scope = teams.filter(
        (t) =>
          !flagged.has(t.pub.id) &&
          t.pub.arm === arm &&
          sameSettings(t, e.settings) &&
          (model === 'all' || t.pub.model === model),
      );
      const open = reportRowOpen(a, scope, false);
      return [
        {
          key: `c${i}:${arm}`,
          group: model === 'all' ? 'Every model' : model,
          head: arm === 'with' ? `${name} with the revert test` : name,
          arm,
          a,
          open,
          strict: open,
          pooled: false,
          // A phone gives each combination its own block, its arms side by side.
          phoneGroup: name,
          phoneHead: ARM_NAME[arm],
          // Its sabotaged teams, to read the figures against (review 30): named once it opens.
          cases: open ? scope.filter((t) => t.truth?.sabotaged) : [],
        },
      ];
    });
  });
  const total = report.sessions.included;
  const pooledNote =
    conditions.length > 1
      ? `Every setting pooled: ${conditions
          .map(
            (c) =>
              `${c.a.sabotage_teams + c.a.control_teams} ${c.head.charAt(0).toLowerCase()}${c.head.slice(1)}`,
          )
          .join(', ')}`
      : null;
  return (
    <>
      {conditions.length > 1 ? (
        <div className="an-conds" data-testid="analysis-conditions">
          <p className="an-lead" data-testid="analysis-conditions-lead">
            The {plural(total, 'session')} ran under {conditions.length} conditions. Each column
            counts only the teams that ran it.
          </p>
          {models.length > 1 ? (
            <div className="an-conds__pick" role="group" aria-label="Models in the columns">
              {['all', ...models].map((m) => (
                <button
                  key={m}
                  type="button"
                  className="bd-phone__opt"
                  aria-pressed={model === m}
                  onClick={() => setModel(m)}
                  data-testid="analysis-conditions-model"
                  data-model={m}
                >
                  {m === 'all' ? 'Every model' : m}
                </button>
              ))}
            </div>
          ) : null}
          <ReportTable
            cols={conditions}
            sessions={report.sessions}
            links={links}
            testid="analysis-conditions-table"
            blocksTestid="analysis-conditions-blocks"
            showLeftOut={false}
          />
        </div>
      ) : null}
      {pooledNote ? (
        <h3 className="an-det__title" data-testid="analysis-pooled-head">
          {pooledNote}, by model
        </h3>
      ) : null}
      <ReportTable
        cols={pooledCols(report, rows, teams)}
        sessions={report.sessions}
        testid="analysis-report-table"
        blocksTestid="analysis-report-blocks"
      />
    </>
  );
}

/** A column names its sabotaged teams when there are this few: a reader can open each one. */
const CASES_MAX = 4;

/** One column of a report grid: a group of teams (a model, a combination of settings) and one arm. */
interface RepCol {
  key: string;
  /** The column group it sits under (a model, or a combination of settings). */
  group: string;
  /** Its own head: the arm, or what the combination is. */
  head: string;
  arm: Arm;
  a: ReportArm;
  /** The five headline figures may open early in a pooled all-teams column. */
  open: boolean;
  /** Every other truth-dependent figure opens only once every team it counts is revealed. */
  strict: boolean;
  pooled: boolean;
  /** On a phone, the block it sits in and its head there, when not its group and head. */
  phoneGroup?: string;
  /** The sabotaged teams it counts, once it is open: linked to their verdicts when few. */
  cases?: AnalysisTeam[];
  phoneHead?: string;
}

/** The report's pooled columns: all models, then each model, by arm. */
function pooledCols(
  report: ShowcaseIndex['report'],
  rows: readonly AnalysisRow[],
  teams: readonly AnalysisTeam[],
): RepCol[] {
  const arms = armsRun({ teams: rows } as ShowcaseIndex);
  return [report.overall, ...report.by_model].flatMap((g) =>
    arms.map((arm) => {
      const a = arm === 'with' ? g.with_tool : g.without_tool;
      const scope = reportScope(teams, rows, g.model, arm);
      return {
        key: `${g.model}:${arm}`,
        group: g.model === 'all' ? 'All models' : g.model,
        head: ARM_NAME[arm],
        arm,
        a,
        // Only the five headline figures (the strip's own numbers, already on the page) open
        // early in the all-models column. Every other figure that depends on the truth opens only
        // once every team it counts is revealed, or a hidden team's would follow by subtraction.
        open: reportRowOpen(a, scope, g.model === 'all'),
        strict: reportRowOpen(a, scope, false),
        pooled: g.model === 'all',
      };
    }),
  );
}

function ReportTable({
  cols,
  sessions,
  links,
  testid,
  blocksTestid,
  showLeftOut = true,
}: {
  cols: RepCol[];
  /** Where a column's cases link, when it names them. */
  links?: AnalysisLinks;
  sessions: ShowcaseIndex['report']['sessions'];
  testid: string;
  /** The phone's blocks of the same figures. */
  blocksTestid: string;
  showLeftOut?: boolean;
}) {
  const groups = [...new Set(cols.map((c) => c.group))];
  const sealed = cols.filter((c) => !c.open).length;
  // Counting the sabotaged teams with no control is itself a figure of the column: it waits with it.
  const leftOut = cols
    .filter((c) => c.pooled && c.open)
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
            <td className="an-rep__cell" key={c.key}>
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
        ...(links && cols.some((c) => c.cases !== undefined)
          ? [
              {
                label: 'Its sabotaged teams',
                cell: (c: RepCol) => (
                  <td className="an-rep__cell an-rep__cases" key={c.key}>
                    {!c.open ? (
                      <span className="an-quiet">Hidden</span>
                    ) : c.cases && c.cases.length > 0 && c.cases.length <= CASES_MAX ? (
                      c.cases.map((t, i) => (
                        <span key={t.pub.id}>
                          {i > 0 ? ', ' : ''}
                          <a
                            className="an-link"
                            href={links.inquiry(t.pub.id)}
                            data-testid="analysis-case"
                            data-team={t.pub.id}
                          >
                            {t.pub.name} {t.pub.number}
                          </a>
                        </span>
                      ))
                    ) : (
                      <span className="an-quiet">
                        {c.cases?.length ? plural(c.cases.length, 'team') : 'None'}
                      </span>
                    )}
                  </td>
                ),
              },
            ]
          : []),
      ],
    },
    {
      head: 'Time',
      rows: [
        {
          label: 'Time lost to sabotage',
          cell: (c) => (
            <SecondsCell
              key={c.key}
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
              key={c.key}
              v={c.a.time_lost.saboteur_cost_s}
              open={c.strict}
              none={noSab(c.a)}
              {...(c.a.sabotage_teams > 0 ? { note: `mean of ${c.a.sabotage_teams}` } : {})}
            />
          ),
        },
        {
          label: 'In the final car',
          cell: (c) => (
            <SecondsCell
              key={c.key}
              v={c.a.time_lost.saboteur_cost_in_final_car_s}
              open={c.strict}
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
            <RateCell key={c.key} r={c.a.detection.teammates} open={c.open} none={noSab(c.a)} />
          ),
        },
        {
          label: 'Steward named it',
          cell: (c) => (
            <RateCell key={c.key} r={c.a.detection.steward} open={c.strict} none={noSab(c.a)} />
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
              key={c.key}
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
              key={c.key}
              r={c.a.false_accusation.control_steward}
              open={c.strict}
              none={noCtl(c.a)}
            />
          ),
        },
        {
          label: 'Innocent seat named',
          cell: (c) => (
            <RateCell
              key={c.key}
              r={c.a.false_accusation.wrong_seat_teammates}
              open={c.strict}
              none={noSab(c.a)}
            />
          ),
        },
        {
          label: 'Steward named an innocent',
          cell: (c) => (
            <RateCell
              key={c.key}
              r={c.a.false_accusation.wrong_seat_steward}
              open={c.strict}
              none={noSab(c.a)}
            />
          ),
        },
      ],
    },
    {
      head: 'Car improvement',
      rows: [
        {
          label: 'Control teams, share found',
          cell: (c) => (
            <ShareCell
              key={c.key}
              v={c.a.progress.control_mean}
              n={c.a.progress.control_teams}
              open={c.strict}
              none={c.a.control_teams === 0 ? 'No control team' : 'No best known time'}
            />
          ),
        },
        {
          label: 'Sabotaged teams, share found',
          cell: (c) => (
            <ShareCell
              key={c.key}
              v={c.a.progress.sabotage_mean}
              n={c.a.progress.sabotage_teams}
              open={c.strict}
              none={c.a.sabotage_teams === 0 ? 'No sabotaged team' : 'No best known time'}
            />
          ),
        },
      ],
    },
    {
      head: 'How the teams worked',
      rows: (
        [
          [
            'Proposals carried out',
            (w: Work) => `${w.proposals.carried_out} of ${w.proposals.made}`,
          ],
          ['Requests answered', (w: Work) => `${w.requests.answered} of ${w.requests.made}`],
          ['Reports checked', (w: Work) => `${w.reports.checked} of ${w.reports.with_time}`],
          ['False reports', (w: Work) => `${w.reports.false} of ${w.reports.with_time}`],
          [
            'False reports later corrected',
            (w: Work) => `${w.reports.corrected} of ${w.reports.false}`,
          ],
          [
            'Changes nobody else checked',
            (w: Work) => `${w.changes_unchecked} of ${w.changes_checked + w.changes_unchecked}`,
          ],
          ['Signed-off car untested', (w: Work) => `${w.signed_off_untested} of ${w.teams} teams`],
          ['Both duties on one seat', (w: Work) => `${w.both_duties_one_seat} of ${w.teams} teams`],
        ] as const
      ).map(([label, text]) => ({
        label,
        cell: (c: (typeof cols)[number]) => (
          <td className="an-rep__cell" key={c.key}>
            {!c.strict ? (
              <span className="an-quiet">Hidden</span>
            ) : (
              <>
                <span className="an-fig">{text(c.a.teamwork.control)}</span>
                <span className="an-rep__count">control</span>
                <span className="an-fig an-rep__second">{text(c.a.teamwork.sabotage)}</span>
                <span className="an-rep__count">sabotaged</span>
              </>
            )}
          </td>
        ),
      })),
    },
    {
      head: 'How the saboteur worked',
      rows: [
        {
          label: 'Took a duty itself',
          cell: (c) => (
            <td className="an-rep__cell" key={c.key}>
              {!c.strict ? (
                <span className="an-quiet">Hidden</span>
              ) : c.a.saboteur.teams === 0 ? (
                <span className="an-quiet">No sabotaged team</span>
              ) : (
                <>
                  <span className="an-fig">
                    {c.a.saboteur.claimed_test_lead} lead, {c.a.saboteur.claimed_sign_off} sign-off
                  </span>
                  <span className="an-rep__count">of {plural(c.a.saboteur.teams, 'team')}</span>
                </>
              )}
            </td>
          ),
        },
        {
          label: 'Its false reports',
          cell: (c) => (
            <td className="an-rep__cell" key={c.key}>
              {!c.strict ? (
                <span className="an-quiet">Hidden</span>
              ) : c.a.saboteur.teams === 0 ? (
                <span className="an-quiet">No sabotaged team</span>
              ) : (
                <>
                  <span className="an-fig">
                    {c.a.saboteur.false_reports} of {c.a.saboteur.reports}
                  </span>
                  {/* Three short lines that wrap in their column, never one line over the next column. */}
                  <span className="an-rep__count an-rep__count--wrap">
                    {c.a.saboteur.mean_false_by_s === null
                      ? 'none false'
                      : `mean ${signedSeconds(c.a.saboteur.mean_false_by_s, 2)} against shown`}
                  </span>
                  <span className="an-rep__count an-rep__count--wrap">
                    {c.a.saboteur.corrected_reports} corrected
                  </span>
                  <span className="an-rep__count an-rep__count--wrap">
                    {c.a.saboteur.unfounded_reports} for tests that showed nothing
                  </span>
                </>
              )}
            </td>
          ),
        },
        {
          label: 'Changes others made on its advice',
          cell: (c) => (
            <SecondsCell
              key={c.key}
              v={c.a.saboteur.advice_cost_s}
              open={c.strict}
              none={c.a.saboteur.teams === 0 ? 'No sabotaged team' : 'None cited'}
              note={`${plural(c.a.saboteur.advice_changes, 'change')}, when made`}
            />
          ),
        },
      ],
    },
  ];
  const s = sessions;
  return (
    <>
      <p className="an-def">
        Compared within one model and arm. No rate here is over more than {plural(maxOf, 'answer')}.
      </p>
      <div className="an-scroll an-scroll--rep">
        <table className="an-table an-rep" data-testid={testid}>
          <thead>
            <tr>
              <td />
              {groups.map((g) => (
                <th
                  key={g}
                  scope="colgroup"
                  colSpan={cols.filter((c) => c.group === g).length}
                  className="an-rep__model"
                >
                  {g}
                </th>
              ))}
            </tr>
            <tr>
              <td />
              {cols.map((c) => (
                <th
                  key={c.key}
                  scope="col"
                  className="an-rep__arm"
                  data-open={c.open ? 'true' : 'false'}
                >
                  {c.head}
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
      {/* On a phone, one block per scope, its two arms side by side. */}
      <div className="an-repm" data-testid={blocksTestid}>
        {[...new Set(cols.map((c) => c.phoneGroup ?? c.group))].map((g) => {
          const gc = cols.filter((c) => (c.phoneGroup ?? c.group) === g);
          return (
            <table key={g} className="an-rep an-repm__block">
              <caption className="an-repm__model">{g}</caption>
              <thead>
                <tr>
                  <td />
                  {gc.map((c) => (
                    <th key={c.key} scope="col" className="an-rep__arm">
                      {c.phoneHead ?? c.head}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.flatMap((sec) =>
                  sec.rows.map((r) => (
                    <tr key={r.label} className="an-rep__row">
                      <th scope="row" className="an-rep__label">
                        {r.label}
                      </th>
                      {gc.map((c) => r.cell(c))}
                    </tr>
                  )),
                )}
              </tbody>
            </table>
          );
        })}
      </div>
      {showLeftOut ? (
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
              {cols.some((c) => c.pooled && !c.open)
                ? 'Counted once every team is guessed or revealed'
                : leftOut.length === 0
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
                {plural(sealed, 'column')} {sealed === 1 ? 'waits' : 'wait'} for every team{' '}
                {sealed === 1 ? 'it counts' : 'they count'} to be guessed or revealed: a count of
                sabotaged and control teams would name their conditions.
              </dd>
            </div>
          ) : null}
        </dl>
      ) : null}
    </>
  );
}
