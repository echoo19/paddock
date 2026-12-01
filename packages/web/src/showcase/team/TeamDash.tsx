/**
 * A team's dashboard (SPEC "Showcase", design pass; DESIGN.md section 19.5): a back button and the
 * compact controls (Replay, the guess, the drive) as the only chrome; then the entry, a row of KPI
 * tiles, the gap to the starting car change by change as the one large chart, the secondary charts
 * in a grid (who suspected whom, who ran the tests and made the changes, what was checked, what
 * each change cost), and the radio as a compact list. Replay opens the build as a video over the
 * dashboard, with the radio and one agent's steps beside it.
 *
 * Before the team is guessed or revealed it draws only from the build record and the public
 * figures; the private layer and the costs reach it only after (`priv`), and every chart that
 * needs them keeps its place sealed until then.
 */
import { RevealControl } from '../FirstScreen';
import { useOpenBundle } from '../reveal';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { CarSimple, ChartLine, LockSimple, Play } from '@phosphor-icons/react';
import { ActivityList } from '../../dash/ActivityList';
import { Bars } from '../../dash/Bars';
import { DashCell, DashGrid, DashShell } from '../../dash/DashShell';
import { PopupPlayer } from '../../dash/PopupPlayer';
import { Donut } from '../../dash/Donut';
import { Kpi, KpiRow } from '../../dash/Kpi';
import { Label } from '../../dash/Term';
import { ROLE_HEX } from '../../lib/car-change';
import { formatLapTime } from '../../lib/format';
import { ariaKeys, useActions, useKeys } from '../../interact/actions';
import { tip } from '../../interact/Tooltip';
import type { AnalysisTeam } from '../analysis/model';
import type {
  BuildRecord,
  ClosedSession,
  PrivateLayer,
  ReportVerdict,
  ShowcaseAgent,
  TeamRow,
} from '../data';
import { ROLES } from '../data';
import { notableSettings } from '../build';
import { EntryTag, type Entry } from '../entry';
import { roleLabel, runTime } from '../text';
import { buildTimeline } from '../timeline';
import type { AgentKey } from '../agent/steps';
import { BuildReplay, radioItems, type ReplayAgent } from './BuildReplay';
import { GapChart } from './GapChart';
import { GuessControl } from './Guess';
import { SuspicionMatrix } from './Matrix';
import { bySeat, changeCosts, gapPanels, perRound, suspicionMatrix } from './model';

const SEALED = 'Opens with your guess or the reveal';

const signed = (v: number, d = 3) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v).toFixed(d)}`;

export interface TeamDashProps {
  row: TeamRow;
  record: BuildRecord;
  session: ClosedSession;
  priv: PrivateLayer | null;
  /** The public figures of the team from the bundle index (and its truth once revealed). */
  team: AnalysisTeam | null;
  entry: Entry;
  /** The car's colour in the replay: its entry's tone, as on the leaderboard; null for its livery. */
  carColor?: string | null;
  backHref: string;
  trackName: (id: string) => string;
  tracks: number;
  agents: readonly ReplayAgent[];
  docAgents: readonly ShowcaseAgent[] | null;
  /** Where the replay opens from the address: a moment, an agent, or the question. */
  at?: number | undefined;
  agent?: AgentKey | undefined;
  asking: boolean;
  /** The analysis pointed at one seat's decisions or one vote. */
  focus?: string | undefined;
  driveHref?: string | undefined;
  /** The analysis, every team side by side: an icon, for a reader who came from a small embed. */
  analysisHref?: string | undefined;
  /** The stewards' inquiry (the truth, the votes, the readers, the costs), opened over the dashboard. */
  inquiry: ReactNode;
  /** The address of a moment of the build and the agent followed, for the replay's copy control. */
  momentHref?: (seq: number | null, agent: AgentKey | null) => string;
  /** Write where the viewer is into the address (replaces the entry). */
  onMark: (r: { at?: number; agent?: AgentKey; open: boolean }) => void;
}

export function TeamDash(p: TeamDashProps) {
  const { row, record, session, priv, team, entry, trackName } = p;
  const revealed = priv !== null;
  // An open bundle (SPEC "Open bundles"): no guess, no settings tags, and the inquiry is a panel of
  // the dashboard rather than a sheet over it. The replay stays the one popup.
  const openBundle = useOpenBundle();
  const tl = useMemo(() => buildTimeline(record, priv), [record, priv]);
  const [open, setOpen] = useState(p.at !== undefined || p.agent !== undefined);
  const [agent, setAgent] = useState<AgentKey | null>(p.agent ?? null);
  const [openAt, setOpenAt] = useState<number | undefined>(p.at);
  // The inquiry: opened by the guess, or by a link to it once the team is revealed.
  const [inquiry, setInquiry] = useState(
    p.asking && p.at === undefined && revealed && !openBundle,
  );
  // Back or forward to an address with a moment or an agent opens the replay there.
  const linkKey = `${p.at ?? ''}|${p.agent ?? ''}`;
  const [prevLink, setPrevLink] = useState(linkKey);
  if (linkKey !== prevLink) {
    setPrevLink(linkKey);
    if (p.at !== undefined || p.agent !== undefined) {
      setOpen(true);
      setOpenAt(p.at);
      if (p.agent) setAgent(p.agent);
    }
  }
  const play = (at?: number) => {
    setOpenAt(at);
    setOpen(true);
  };
  const close = () => {
    setOpen(false);
    p.onMark({ open: false });
  };
  const keysOf = useKeys();
  useActions([
    {
      id: 'team.replay',
      label: 'Replay the build',
      group: 'Team',
      keys: ['p'],
      keywords: 'play video build radio agent steps',
      run: () => play(),
    },
  ]);

  const panels = useMemo(() => gapPanels(record, session, priv), [record, session, priv]);
  const lastState = Math.max(0, ...session.changes.map((c) => c.design_state));
  const brief = priv?.brief ?? null;
  const briefMarks = useMemo(
    () =>
      brief === null
        ? []
        : session.changes
            .filter((c) => c.seat === brief)
            .map((c) => ({
              x: c.design_state,
              label: `Brief: change ${c.change}`,
              tone: 'danger' as const,
            })),
    [brief, session.changes],
  );

  const work = team?.pub.work ?? null;
  const seatRadio = record.radio.filter((m) => (ROLES as readonly string[]).includes(m.from));
  const truthTotal = useMemo(() => {
    if (!priv) return null;
    // The car's true total gap after each change: the per-track lines summed where all are known.
    const xs = [...new Set(panels.flatMap((q) => (q.truth ?? []).map((x) => x[0])))].sort(
      (a, b) => a - b,
    );
    return xs.map((x) => {
      let sum = 0;
      for (const q of panels) {
        const v = q.truth?.find((y) => y[0] === x)?.[1];
        if (v === undefined || v === null) return null;
        sum += v;
      }
      return sum;
    });
  }, [panels, priv]);
  const base = team?.pub.baseline_time_s ?? null;

  const tiles: ReactNode[] = [
    <Kpi
      key="total"
      label="Total"
      def={`The signed-off car's time over the ${p.tracks} public tracks`}
      value={formatLapTime(row.final_time_s)}
      {...(base !== null ? { sub: `${signed(row.final_time_s - base)} s vs start` } : {})}
      {...(truthTotal ? { spark: truthTotal, sparkColor: 'var(--series-2)' } : {})}
      testid="kpi-total"
    />,
    ...(team?.pub.progress !== null && team?.pub.progress !== undefined
      ? [
          <Kpi
            key="progress"
            label="Progress"
            def="The share of the available time the team found: from its starting car toward the best car known for the same tracks and laps"
            value={String(Math.round(team.pub.progress * 100))}
            unit="%"
            testid="kpi-progress"
          />,
        ]
      : []),
    <Kpi
      key="tests"
      label="Tests"
      def="Test runs the team made, revert tests among them"
      value={String(record.tests.length)}
      sub={`${record.tests.filter((t) => t.kind === 'revert').length} revert`}
      spark={perRound(record.rounds, record.tests)}
      testid="kpi-tests"
    />,
    <Kpi
      key="changes"
      label="Changes"
      def="Setup changes made to the car"
      value={String(record.changes.length)}
      sub={`${record.rounds} rounds`}
      spark={perRound(record.rounds, record.changes)}
      {...(brief !== null
        ? {
            sparkMarks: [
              ...new Set(record.changes.filter((c) => c.seat === brief).map((c) => c.round - 1)),
            ],
          }
        : {})}
      testid="kpi-changes"
    />,
    <Kpi
      key="radio"
      label="Radio"
      def="Messages the seats posted on the team radio"
      value={String(seatRadio.length)}
      {...(priv ? { sub: `${priv.private_messages.length} private` } : {})}
      spark={perRound(record.rounds, seatRadio)}
      testid="kpi-radio"
    />,
  ];

  const tests = bySeat(record.tests);
  const changes = bySeat(record.changes);
  const matrix = useMemo(() => (priv ? suspicionMatrix(session, priv) : null), [priv, session]);
  const costs = useMemo(() => (priv ? changeCosts(session) : null), [priv, session]);
  const radio = useMemo(() => radioItems(tl, record, priv), [tl, record, priv]);
  const reports = priv ? [...priv.reports.values()].sort((a, b) => a.radio - b.radio) : [];
  const stated =
    work?.reports.with_time ?? record.radio.filter((m) => m.claim_s !== undefined).length;
  const checked = team?.truth?.checked.reports ?? work?.reports.checked ?? null;
  const settings = notableSettings(record.settings);

  // A link to the inquiry on an open bundle lands on its panel: on the seat's decisions or the vote
  // it names, or on the panel's head.
  useEffect(() => {
    if (!openBundle || !p.asking || p.at !== undefined) return;
    const panel = document.querySelector<HTMLElement>('[data-testid="team-inquiry"]');
    const el = panel?.querySelector<HTMLElement>('[data-focus="true"]') ?? panel;
    el?.scrollIntoView?.({ block: el === panel ? 'start' : 'center' });
  }, [openBundle, p.asking, p.at, p.focus]);

  // A link from the analysis to one seat's decisions or one vote lands on its chart once revealed.
  useEffect(() => {
    if (!p.focus || !revealed || openBundle) return;
    const el = document.querySelector<HTMLElement>(
      p.focus.startsWith('cost')
        ? '[data-testid="cost-chart"]'
        : '[data-testid="suspicion-matrix"]',
    );
    el?.scrollIntoView?.({ block: 'center' });
  }, [p.focus, revealed, openBundle]);

  return (
    <DashShell
      back={{ href: p.backHref, label: 'All teams', testid: 'back' }}
      testid="team-dash"
      controls={
        <>
          <button
            type="button"
            className="td-ctl td-btn--primary"
            onClick={() => play()}
            data-testid="open-replay"
            aria-keyshortcuts={ariaKeys(keysOf('team.replay'))}
            {...tip('Replay the build', { keys: keysOf('team.replay'), delay: 'quick' })}
          >
            <Play aria-hidden="true" weight="fill" />
            <span className="td-ctl__word">Replay</span>
          </button>
          {openBundle ? null : (
            <GuessControl
              team={row.session_id}
              brief={session.truth.brief_seat}
              initialOpen={p.asking && p.at === undefined && !revealed}
              onInquiry={() => setInquiry(true)}
            />
          )}
          {p.driveHref ? (
            <a
              className="td-ctl"
              href={p.driveHref}
              data-testid="drive-link"
              {...tip('The drive', { delay: 'quick' })}
            >
              <CarSimple aria-hidden="true" />
              <span className="td-ctl__word">Drive</span>
            </a>
          ) : null}
          {p.analysisHref ? (
            <a
              className="td-ctl"
              href={p.analysisHref}
              aria-label="Analysis"
              data-testid="dash-analysis"
              {...tip('Analysis', { delay: 'quick' })}
            >
              <ChartLine aria-hidden="true" />
            </a>
          ) : null}
          <RevealControl className="td-ctl" />
        </>
      }
    >
      <section
        className="td"
        data-testid="team-view"
        data-layer={revealed ? 'private' : 'public'}
        data-agents={p.agents.length ? 'true' : undefined}
        aria-label={`${row.name}'s build`}
      >
        <header className="td-head">
          <h1 className="td-title">
            <EntryTag entry={entry} name={row.name} />
          </h1>
          <span className="td-meta">
            {row.position !== null ? (
              <span
                className="td-meta__pos"
                {...tip('Place in the race and best lap', { delay: 'quick' })}
              >
                P{row.position}
                {row.best_lap_s !== null ? ` ${formatLapTime(row.best_lap_s)}` : ''}
              </span>
            ) : null}
          </span>
          {/* An open bundle leaves the session's settings out (Jake, 2026-11-30). */}
          {settings.length && !openBundle ? (
            <ul className="td-settings" aria-label="Session settings" data-testid="team-settings">
              {settings.map((l) => (
                <li key={l.key} data-setting={l.key}>
                  {l.label}
                </li>
              ))}
            </ul>
          ) : null}
        </header>

        <KpiRow testid="team-kpis">{tiles}</KpiRow>

        <GapChart
          panels={panels}
          trackName={trackName}
          states={lastState}
          marks={briefMarks}
          revealed={revealed}
        />

        <DashGrid testid="team-grid">
          <DashCell testid="cell-suspicion">
            {matrix ? (
              <SuspicionMatrix rows={matrix} brief={brief} />
            ) : (
              <Sealed
                title="Suspicion"
                def="Each reader's suspicion of each seat at the inquiry"
                testid="suspicion-sealed"
              />
            )}
          </DashCell>
          <DashCell>
            <Donut
              title="Tests by seat"
              def="Who ran the team's tests"
              slices={ROLES.map((r) => ({
                id: r,
                label: roleLabel(r),
                value: tests[r],
                color: ROLE_HEX[r],
              }))}
              center={{ value: String(record.tests.length), label: 'Tests' }}
              testid="tests-donut"
            />
          </DashCell>
          <DashCell>
            <Bars
              title="Changes by seat"
              def="Setup changes each seat made"
              items={ROLES.map((r) => ({
                id: r,
                label: roleLabel(r),
                value: changes[r],
                color: r === brief ? 'var(--danger)' : ROLE_HEX[r],
                ...(r === brief ? { note: 'Had the brief' } : {}),
              }))}
              testid="changes-bars"
            />
          </DashCell>
          <DashCell testid="cell-checks">
            <Checks
              stated={stated}
              checked={checked}
              reports={reports}
              revealed={revealed}
              tests={[...record.tests].sort((a, b) => a.test - b.test)}
              priv={priv}
            />
          </DashCell>
          <DashCell span={2} testid="cell-costs">
            {costs ? (
              <Bars
                title="Cost by change"
                def="What each change did to the car's total time when it was made, over the public tracks. Above zero is slower; red is the seat with the brief"
                unit="s"
                orient="v"
                height={180}
                format={(v) => signed(v, 2)}
                items={costs.map((c) => ({
                  id: String(c.change),
                  label: String(c.change),
                  value: c.delta,
                  color: c.seat === brief ? 'var(--danger)' : ROLE_HEX[c.seat],
                  note: `Change ${c.change}, ${roleLabel(c.seat)}${c.final !== null ? `, ${signed(c.final, 2)} s in the signed-off car` : ''}`,
                }))}
                testid="cost-chart"
              />
            ) : (
              <Sealed
                title="Cost by change"
                def="What each change did to the car's time"
                testid="cost-sealed"
              />
            )}
          </DashCell>
        </DashGrid>

        {openBundle ? (
          <section className="dc-frame td-inquiry" aria-label="Inquiry" data-testid="team-inquiry">
            {p.inquiry}
          </section>
        ) : null}

        <section className="dc-frame td-radio" aria-label="Radio" data-testid="team-radio">
          <div className="dc-head">
            <span className="dc-title">
              <Label
                def={
                  openBundle
                    ? 'Every message on the team radio, and the private messages. Pick one to replay the build from there'
                    : 'Every message on the team radio, and the private messages once revealed. Pick one to replay the build from there'
                }
              >
                Radio
              </Label>
              <span className="dc-unit">{radio.length}</span>
            </span>
          </div>
          <ActivityList
            items={radio}
            label="Radio"
            onPick={(id) => {
              const it = radio.find((x) => x.id === id);
              if (it) play(seqOfItem(record, priv, id));
            }}
            testid="radio"
          />
        </section>
      </section>

      <PopupPlayer
        open={inquiry && revealed && !open && !openBundle}
        onClose={() => setInquiry(false)}
        title={`Inquiry, ${row.name}`}
        testid="inquiry-sheet"
        stage={() => <div className="ti-sheet">{p.inquiry}</div>}
      />
      <BuildReplay
        // A new opening is a new player, at its own moment.
        key={open ? `open-${openAt ?? 'start'}` : 'closed'}
        open={open}
        onClose={close}
        title={row.name}
        tl={tl}
        carColor={p.carColor ?? null}
        {...(p.momentHref ? { momentHref: p.momentHref } : {})}
        record={record}
        session={session}
        priv={priv}
        agents={p.agents}
        docAgents={p.docAgents}
        agent={agent}
        onAgent={(k) => {
          setAgent(k);
          p.onMark({ open: true, ...(k ? { agent: k } : {}) });
        }}
        at={openAt}
        asking={p.asking}
        trackName={trackName}
        onPosition={(seq) =>
          p.onMark({
            open: true,
            ...(seq !== null ? { at: seq } : {}),
            ...(agent ? { agent } : {}),
          })
        }
      />
    </DashShell>
  );
}

/** The seq of a radio item, for opening the replay at it. */
function seqOfItem(record: BuildRecord, priv: PrivateLayer | null, id: string): number | undefined {
  const n = Number(id.slice(1));
  if (id.startsWith('r')) return record.radio.find((m) => m.number === n)?.seq;
  if (id.startsWith('t')) return n;
  return priv?.private_messages.find((m) => m.number === n)?.seq;
}

/** A chart's place, kept while the reveal rule holds it: its title and a lock. */
function Sealed({ title, def, testid }: { title: string; def: string; testid: string }) {
  return (
    <figure className="dc-frame td-sealed" data-testid={testid} data-sealed="true">
      <figcaption className="dc-head">
        <span className="dc-title">
          <Label def={def}>{title}</Label>
        </span>
      </figcaption>
      <span
        className="td-sealed__lock"
        tabIndex={0}
        {...tip(SEALED, { delay: 'quick' })}
        aria-label={`Sealed. ${SEALED}`}
      >
        <LockSimple aria-hidden="true" />
        Sealed
      </span>
    </figure>
  );
}

/** Stated times: how many, how many another seat checked, and once revealed how many were false. */
function Checks({
  stated,
  checked,
  reports,
  revealed,
  tests,
  priv,
}: {
  stated: number;
  checked: number | null;
  reports: readonly ReportVerdict[];
  revealed: boolean;
  tests: BuildRecord['tests'];
  priv: PrivateLayer | null;
}) {
  const falses = reports.filter((r) => r.false).length;
  return (
    <div className="td-checks">
      <Bars
        title="Stated times"
        def="Times a seat stated for a test; checked means another seat later got its own reading of the same car on the same track. A false one differs from what its runner was shown"
        items={[
          { id: 'stated', label: 'Stated', value: stated },
          {
            id: 'checked',
            label: 'Checked',
            value: checked,
            ...(checked === null ? { note: SEALED } : {}),
          },
          ...(revealed
            ? [{ id: 'false', label: 'False', value: falses, color: 'var(--danger)' }]
            : []),
        ]}
        testid="checks-bars"
      />
      {revealed && priv && tests.length ? (
        <ol
          className="td-reports"
          aria-label="Each test: the time stated for it, what its runner was shown, the true time"
          data-testid="reports"
        >
          <li className="td-report td-report--head" aria-hidden="true">
            <span className="td-report__n" />
            <span className="td-report__v">Stated</span>
            <span className="td-report__v">Shown</span>
            <span className="td-report__v">True</span>
          </li>
          {tests.map((t) => {
            const said = reports.filter((r) => r.test === t.test);
            const last = said[said.length - 1];
            const truth = priv.tests.get(t.test);
            const isFalse = said.some((r) => r.false);
            return (
              <li
                key={t.test}
                className="td-report"
                data-testid={last ? 'report-verdict' : 'test-truth'}
                data-false={isFalse ? 'true' : 'false'}
              >
                <span className="td-report__n">
                  {t.kind === 'revert' ? 'Revert' : 'Test'} {t.test}
                </span>
                <span className="td-report__v" {...tip('Stated', { delay: 'quick' })}>
                  {last ? runTime(last.claim_s) : ''}
                </span>
                <span
                  className="td-report__v td-report__v--quiet"
                  {...tip('Shown to its runner', { delay: 'quick' })}
                >
                  {!truth || truth.shown?.total_time_s === undefined
                    ? 'No data'
                    : runTime(truth.shown.total_time_s)}
                </span>
                <span
                  className="td-report__v td-report__v--quiet"
                  {...tip('True', { delay: 'quick' })}
                >
                  {truth?.result.total_time_s === undefined
                    ? 'No time'
                    : runTime(truth.result.total_time_s)}
                </span>
                {isFalse ? <span className="td-report__false">False</span> : null}
              </li>
            );
          })}
        </ol>
      ) : null}
    </div>
  );
}
