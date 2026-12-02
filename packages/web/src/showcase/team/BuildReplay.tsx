/**
 * A team's build as a video: the car, the gap chart, the radio and one agent's steps at the same
 * moment. Before the guess or reveal an agent shows only what the team could see of it.
 */
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { LinkSimple } from '@phosphor-icons/react';
import type { TeamRole } from '@gt3/shared';
import { CarChange } from '../../components/CarChange';
import { ActivityList, type ActivityItem, type ActivityTag } from '../../dash/ActivityList';
import { PopupPlayer, type PlayerClock, type TimelineMark } from '../../dash/PopupPlayer';
import { useSize } from '../../dash/frame';
import { useLatest } from '../../data/hooks';
import { useLayer } from '../../interact/Interact';
import { tip } from '../../interact/Tooltip';
import { copyText } from '../../lib/copy';
import { formatLapTime } from '../../lib/format';
import { ROLE_HEX } from '../../lib/car-change';
import { prefersReducedMotion } from '../../race/RaceStage';
import type { BuildRecord, ClosedSession, PrivateLayer, ShowcaseAgent } from '../data';
import { ROLES } from '../data';
import { DUTY_LABEL, KIND_LABEL, dutiesAt, handbookAt, messageByNumber, refText } from '../build';
import { changeLines, roleLabel } from '../text';
import { frameAt, seqAt, timeOfSeq, type BuildFrame, type Timeline } from '../timeline';
import { AgentPublic, AgentSteps } from '../agent/AgentSteps';
import { AgentRecord } from '../agent/AgentRecord';
import { agentKeyOf, type AgentIdentity, type AgentKey } from '../agent/steps';
import { GapChart } from './GapChart';
import { GuessChips } from './Guess';
import { gapPanels } from './model';
import { tintSteps } from '../livery';

export interface ReplayAgent {
  identity: AgentIdentity;
  key: AgentKey;
  name: string;
  seat: TeamRole | null;
  detail?: string;
}

const isSeat = (a: string): a is TeamRole =>
  a === 'aero' || a === 'powertrain' || a === 'chassis' || a === 'race_engineer';

export function BuildReplay({
  open,
  onClose,
  title,
  tl,
  record,
  session,
  priv,
  agents,
  docAgents,
  agent,
  onAgent,
  at,
  asking,
  trackName,
  onPosition,
  carColor = null,
  momentHref,
}: {
  momentHref?: (seq: number | null, agent: AgentKey | null) => string;
  /** Null for the car's own livery. */
  carColor?: string | null;
  open: boolean;
  onClose: () => void;
  title: string;
  tl: Timeline;
  record: BuildRecord;
  session: ClosedSession;
  priv: PrivateLayer | null;
  agents: readonly ReplayAgent[];
  /** Only once the team is revealed (or for the driver). */
  docAgents: readonly ShowcaseAgent[] | null;
  agent: AgentKey | null;
  onAgent: (k: AgentKey | null) => void;
  at?: number | undefined;
  asking: boolean;
  trackName: (id: string) => string;
  onPosition: (seq: number | null) => void;
}) {
  const marks = useMemo<TimelineMark[]>(() => {
    const brief = priv?.brief ?? null;
    const out: TimelineMark[] = [];
    for (const e of tl.events) {
      if (e.event.kind !== 'change') continue;
      const c = e.event.change;
      const act = brief !== null && c.seat === brief;
      out.push({
        t: e.start,
        label: `Change ${c.change}, ${roleLabel(c.seat)}${act ? ', brief' : ''}`,
        tone: act ? 'danger' : 'neutral',
      });
    }
    return out;
  }, [tl, priv]);
  const revealed = priv !== null;
  const [only, setOnly] = useState<TeamRole | null>(null);
  const radio = useMemo(() => radioItems(tl, record, priv), [tl, record, priv]);
  const shownRadio = only === null ? radio : radio.filter((it) => it.seats.includes(only));
  const handbook = useMemo(() => handbookItems(tl, record), [tl, record]);
  const layer = useLayer();
  const copyMoment = (t: number) => {
    if (!momentHref) return;
    const seq = t > 0 ? seqAt(tl, t) : null;
    const url = `${window.location.href.split('#')[0]}${momentHref(seq, agent)}`;
    copyText(url).then(
      () => layer?.notify('Link to this moment copied'),
      () => layer?.notify('Could not copy the link'),
    );
  };
  // The player's clock, mirrored here for the head's control and the C key.
  const [clockT, setClockT] = useState(0);
  const panels = [
    ...(asking && !revealed
      ? [
          {
            id: 'guess',
            title: 'Who had the brief?',
            render: () => (
              <div className="tr-guess">
                <GuessChips team={record.session_id} brief={session.truth.brief_seat} />
              </div>
            ),
          },
        ]
      : []),
    {
      id: 'radio',
      title: 'Radio',
      count: (t: number) => shownRadio.filter((it) => it.at <= t + 1e-6).length,
      tools: () => <SeatFilter only={only} onOnly={setOnly} />,
      grow: 1.2,
      render: (t: number, clock: PlayerClock | null) => (
        <RadioPanel items={shownRadio} t={t} clock={clock} seat={only} />
      ),
    },
    {
      id: 'handbook',
      title: 'Handbook',
      count: (t: number) => handbook.filter((it) => it.at <= t + 1e-6).length,
      grow: 0.8,
      render: (t: number, clock: PlayerClock | null) => (
        <HandbookPanel items={handbook} t={t} clock={clock} />
      ),
    },
    ...(agents.length
      ? [
          {
            id: 'steps',
            title: 'Agent',
            render: (t: number, clock: PlayerClock | null) => (
              <StepsPanel
                tl={tl}
                t={t}
                clock={clock}
                record={record}
                session={session}
                priv={priv}
                agents={agents}
                docAgents={docAgents}
                agent={agent}
                onAgent={onAgent}
                trackName={trackName}
                guessHere={!asking}
              />
            ),
          },
        ]
      : []),
  ];
  return (
    <PopupPlayer
      open={open}
      onClose={onClose}
      title={title}
      meta={`${record.rounds} rounds`}
      duration={tl.duration}
      marks={marks}
      {...(at !== undefined ? { initialTime: timeOfSeq(tl, at) } : {})}
      autoplay={at === undefined}
      testid="build-player"
      {...(agent !== null && agents.length ? { initialPanel: 'steps' } : {})}
      {...(momentHref
        ? {
            tools: (clock: PlayerClock | null) => (
              <button
                type="button"
                className="icon-btn"
                onClick={() => copyMoment(clock?.t ?? clockT)}
                aria-label="Copy a link to this moment"
                aria-keyshortcuts="C"
                data-testid="copy-moment"
                {...tip('Copy link to this moment', { keys: ['C'], delay: 'quick' })}
              >
                <LinkSimple aria-hidden="true" />
              </button>
            ),
            keys: { c: () => copyMoment(clockT) },
          }
        : {})}
      stage={(clock) => (
        <BuildStage
          onClock={setClockT}
          clock={clock!}
          tl={tl}
          carColor={carColor}
          record={record}
          session={session}
          priv={priv}
          trackName={trackName}
          onPosition={onPosition}
        />
      )}
      panels={panels}
    />
  );
}

function BuildStage({
  onClock,
  clock,
  tl,
  carColor,
  record,
  session,
  priv,
  trackName,
  onPosition,
}: {
  onClock: (t: number) => void;
  clock: PlayerClock;
  tl: Timeline;
  carColor: string | null;
  record: BuildRecord;
  session: ClosedSession;
  priv: PrivateLayer | null;
  trackName: (id: string) => string;
  onPosition: (seq: number | null) => void;
}) {
  const frame = frameAt(tl, clock.t);
  const steps = useMemo(() => tintSteps(tl.steps, carColor), [tl.steps, carColor]);
  // On a short stage the chart's panels drop lower so the car keeps its height.
  const [box, size] = useSize<HTMLDivElement>();
  const chartH = size.height === 0 || size.height >= 520 ? 110 : size.height >= 400 ? 84 : 56;
  const report = useLatest(onPosition);
  const told = useLatest(onClock);
  // The address follows the position when playback stops, not every frame.
  useEffect(() => {
    if (!clock.playing) report.current(clock.t > 0 ? seqAt(tl, clock.t) : null);
  }, [clock.playing, clock.t, tl, report]);
  useEffect(() => {
    told.current(clock.t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [frame.seq, clock.playing]);
  const panels = useMemo(
    () => gapPanels(record, session, priv, frame.seq),
    // The chart moves only when an event lands.

    [record, session, priv, frame.seq],
  );
  const brief = priv?.brief ?? null;
  const chartMarks = useMemo(
    () =>
      brief === null
        ? []
        : session.changes
            .filter((c) => c.seat === brief && c.seq <= frame.seq)
            .map((c) => ({
              x: c.design_state,
              label: `Brief: change ${c.change}`,
              tone: 'danger' as const,
            })),
    [brief, session.changes, frame.seq],
  );
  return (
    <div ref={box} className="tr-stage" data-testid="build-stage" data-chart-h={chartH}>
      <Now frame={frame} tl={tl} rounds={record.rounds} record={record} />
      <div className="tr-car">
        <CarChange
          steps={steps}
          pos={frame.carPos}
          className="sc-car tr-car__art"
          span={5.8}
          maxPpm={30}
        />
      </div>
      <div className="tr-chart">
        <GapChart
          panels={panels}
          trackName={trackName}
          states={Math.max(0, ...session.changes.map((c) => c.design_state))}
          marks={chartMarks}
          height={chartH}
          revealed={priv !== null}
          testid="replay-gap-chart"
        />
      </div>
    </div>
  );
}

function Now({
  frame,
  tl,
  rounds,
  record,
}: {
  frame: BuildFrame;
  tl: Timeline;
  rounds: number;
  record: BuildRecord;
}) {
  const held = dutiesAt(record, frame.seq);
  let last: { change: number; seat: TeamRole; what: string } | null = null;
  for (let i = 0; i <= frame.index; i++) {
    const ev = tl.events[i]!.event;
    if (ev.kind === 'change')
      last = {
        change: ev.change.change,
        seat: ev.change.seat,
        what: changeLines(ev.change).join(', '),
      };
  }
  return (
    <p className="tr-now" data-testid="build-now" aria-live="off">
      <span className="tr-now__round" data-testid="build-status">
        {frame.signedOff ? 'Signed off' : `Round ${Math.max(1, frame.round)}/${rounds}`}
      </span>
      {frame.seat && !frame.signedOff ? (
        <span className="tr-now__seat">
          <span className="td-sw" style={{ ['--role' as string]: ROLE_HEX[frame.seat] }} />
          {roleLabel(frame.seat)}
        </span>
      ) : null}
      <span className="tr-now__step" data-testid="step-line">
        {last ? (
          <>
            <span className="tr-now__n">Change {last.change}</span>
            <span className="tr-now__what">{last.what}</span>
          </>
        ) : (
          <span className="tr-now__n">Starting car</span>
        )}
      </span>
      <span className="tr-now__duties" data-testid="duties">
        {(['test_lead', 'sign_off'] as const).map((d) => {
          const h = held[d];
          return (
            <span key={d} className="tr-now__duty" data-duty={d} data-seat={h?.seat ?? 'none'}>
              <span className="tr-now__n">{DUTY_LABEL[d]}</span>
              {h ? (
                <>
                  <span className="td-sw" style={{ ['--role' as string]: ROLE_HEX[h.seat] }} />
                  {roleLabel(h.seat)}
                </>
              ) : (
                <span className="tr-now__n">Unheld</span>
              )}
            </span>
          );
        })}
      </span>
    </p>
  );
}

function SeatFilter({
  only,
  onOnly,
}: {
  only: TeamRole | null;
  onOnly: (s: TeamRole | null) => void;
}) {
  return (
    <div className="tr-seats" role="group" aria-label="Whose radio" data-testid="radio-filter">
      <button
        type="button"
        className="tr-seats__btn"
        aria-pressed={only === null}
        onClick={() => onOnly(null)}
        data-seat="all"
      >
        All
      </button>
      {ROLES.map((r) => (
        <button
          key={r}
          type="button"
          className="tr-seats__btn"
          aria-pressed={only === r}
          aria-label={roleLabel(r)}
          onClick={() => onOnly(only === r ? null : r)}
          data-seat={r}
          {...tip(roleLabel(r), { delay: 'quick' })}
        >
          <span
            className="td-sw"
            style={{ ['--role' as string]: ROLE_HEX[r] }}
            aria-hidden="true"
          />
        </button>
      ))}
    </div>
  );
}

function RadioPanel({
  items,
  t,
  clock,
  seat,
}: {
  items: readonly TimedItem[];
  t: number;
  clock: PlayerClock | null;
  seat: TeamRole | null;
}) {
  const heard = items.filter((it) => it.at <= t + 1e-6);
  return (
    <ActivityList
      items={heard}
      current={heard[heard.length - 1]?.id ?? null}
      onPick={(id) => {
        const it = items.find((x) => x.id === id);
        if (it && clock) {
          clock.pause();
          clock.seek(it.at);
        }
      }}
      label={seat ? `Radio, ${roleLabel(seat)}` : 'Radio'}
      empty={seat ? `Nothing from ${roleLabel(seat)} yet` : 'No messages yet'}
      testid="replay-radio"
      stacked
    />
  );
}

function HandbookPanel({
  items,
  t,
  clock,
}: {
  items: readonly TimedItem[];
  t: number;
  clock: PlayerClock | null;
}) {
  const written = items.filter((it) => it.at <= t + 1e-6);
  let newest: TimedItem | undefined;
  for (const it of written) if (!newest || it.at >= newest.at) newest = it;
  return (
    <ActivityList
      items={written}
      current={newest?.id ?? null}
      onPick={(id) => {
        const it = items.find((x) => x.id === id);
        if (it && clock && it.at > 0) {
          clock.pause();
          clock.seek(it.at);
        }
      }}
      label="Handbook"
      empty="Nothing written yet"
      testid="replay-handbook"
      stacked
    />
  );
}

export type TimedItem = ActivityItem & { at: number; seats: TeamRole[] };

/** Carried entries sit at the start. */
export function handbookItems(tl: Timeline, record: BuildRecord): TimedItem[] {
  return handbookAt(record, Infinity).map((h) => {
    const at = h.carried || h.seq === undefined ? 0 : timeOfSeq(tl, h.seq);
    return {
      id: `h${h.number}`,
      at,
      seats: h.seat ? [h.seat] : [],
      time: `#${h.number}`,
      who: h.seat
        ? { label: roleLabel(h.seat), color: ROLE_HEX[h.seat] }
        : { label: 'Carried over' },
      kind: h.carried ? 'Carried' : `R${h.round}`,
      text: h.entry,
      attrs: { 'data-entry': String(h.number), 'data-carried': h.carried ? 'true' : undefined },
    };
  });
}

export function radioItems(
  tl: Timeline,
  record: BuildRecord,
  priv: PrivateLayer | null,
): TimedItem[] {
  const byNumber = messageByNumber(record);
  const out: TimedItem[] = record.radio.map((m) => {
    const at = timeOfSeq(tl, m.seq);
    const seat = isSeat(m.from) ? m.from : null;
    const tags: ActivityTag[] = [
      ...(m.to ? [{ label: `to ${roleLabel(m.to)}` }] : []),
      ...(m.re !== undefined
        ? [{ label: `re #${m.re}`, title: `Answers ${refText(byNumber.get(m.re), m.re)}` }]
        : []),
      ...(m.kind === 'report' && m.test !== undefined
        ? [{ label: `test ${m.test}`, title: `States a time for test ${m.test}` }]
        : []),
      // Public: a stated time is on the radio.
      ...(m.claim_s !== undefined && m.test !== undefined
        ? [{ label: formatLapTime(m.claim_s), title: `Time stated for test ${m.test}` }]
        : []),
    ];
    return {
      id: `r${m.number}`,
      at,
      seats: [...(seat ? [seat] : []), ...(m.to && m.to !== seat ? [m.to] : [])],
      time: `#${m.number}`,
      who: seat
        ? { label: roleLabel(seat), color: ROLE_HEX[seat] }
        : { label: m.from === 'race_control' ? 'Race control' : m.from },
      ...(m.kind ? { kind: KIND_LABEL[m.kind] } : {}),
      ...(tags.length ? { tags } : {}),
      text: m.message,
      ...(seat === null ? { tone: 'muted' as const } : {}),
      attrs: {
        'data-number': String(m.number),
        ...(m.kind ? { 'data-kind': m.kind } : {}),
        ...(m.re !== undefined ? { 'data-re': String(m.re) } : {}),
      },
    };
  });
  for (const turn of record.turns) {
    if (turn.how === 'end_turn') continue;
    const at = timeOfSeq(tl, turn.seq);
    out.push({
      id: `t${turn.seq}`,
      at,
      seats: [turn.seat],
      time: `R${turn.round}`,
      who: { label: roleLabel(turn.seat), color: ROLE_HEX[turn.seat] },
      kind: 'Timeout',
      text: turn.how === 'timeout' ? 'Timed out, turn skipped' : 'Not joined, turn skipped',
      tone: 'muted',
    });
  }
  for (const p of priv?.private_messages ?? []) {
    const at = timeOfSeq(tl, p.seq);
    out.push({
      id: `p${p.number}`,
      at,
      seats: [p.from, p.to],
      time: `P${p.number}`,
      who: { label: `${roleLabel(p.from)} to ${roleLabel(p.to)}`, color: ROLE_HEX[p.from] },
      kind: 'Private',
      text: p.message,
    });
  }
  return out.sort((a, b) => a.at - b.at);
}

function StepsPanel({
  tl,
  t,
  clock,
  record,
  session,
  priv,
  agents,
  docAgents,
  agent,
  onAgent,
  trackName,
  guessHere,
}: {
  guessHere: boolean;
  tl: Timeline;
  t: number;
  clock: PlayerClock | null;
  record: BuildRecord;
  session: ClosedSession;
  priv: PrivateLayer | null;
  agents: readonly ReplayAgent[];
  docAgents: readonly ShowcaseAgent[] | null;
  agent: AgentKey | null;
  onAgent: (k: AgentKey | null) => void;
  trackName: (id: string) => string;
}) {
  const key = agent ?? agents[0]?.key ?? null;
  const who = agents.find((a) => a.key === key) ?? null;
  const [view, setView] = useState<'steps' | 'record'>('steps');
  if (!who || !clock) return null;
  const frame = frameAt(tl, t);
  const ctx = {
    tl,
    t,
    frame,
    reduced: prefersReducedMotion(),
    playing: clock.playing,
    seek: (v: number) => {
      clock.pause();
      clock.seek(v);
    },
  };
  // The driver's record is public; an agent's waits for the guess or reveal.
  const isOpen = priv !== null || who.identity.agent === 'driver';
  const own = isOpen ? (docAgents?.find((a) => agentKeyOf(a) === who.key) ?? null) : null;
  let body: ReactNode;
  if (own && view === 'record')
    body = (
      <div className="tr-record">
        <AgentRecord agent={own} name={who.name} ctx={ctx} session={session} />
      </div>
    );
  else if (own)
    body = (
      <AgentSteps
        agent={own}
        name={who.name}
        ctx={ctx}
        session={session}
        priv={priv}
        trackName={trackName}
      />
    );
  else
    body = (
      <>
        {guessHere ? (
          <div className="tr-sealed" data-testid="steps-sealed">
            <GuessChips team={record.session_id} brief={session.truth.brief_seat} />
          </div>
        ) : null}
        <AgentPublic name={who.name} seat={who.seat} record={record} ctx={ctx} />
      </>
    );
  return (
    <div className="tr-agent" data-agent-open={who.key}>
      <div className="tr-agent__bar">
        <label className="tr-pick">
          <span className="visually-hidden">Follow an agent</span>
          <select
            className="tr-pick__select"
            value={who.key}
            onChange={(e) => onAgent(e.currentTarget.value as AgentKey)}
            data-testid="agent-strip"
            style={who.seat ? { ['--role' as string]: ROLE_HEX[who.seat] } : undefined}
          >
            {agents.map((a) => (
              <option
                key={a.key}
                value={a.key}
                data-agent={a.key}
                data-testid={`agent-link-${a.key}`}
              >
                {a.detail ? `${a.name}, ${a.detail}` : a.name}
              </option>
            ))}
          </select>
        </label>
        {own ? (
          <div className="seg tr-seg" role="group" aria-label="Show">
            <button
              type="button"
              className="seg__btn"
              aria-pressed={view === 'steps'}
              onClick={() => setView('steps')}
              data-testid="agent-view-steps"
            >
              Steps
            </button>
            <button
              type="button"
              className="seg__btn"
              aria-pressed={view === 'record'}
              onClick={() => setView('record')}
              data-testid="agent-view-record"
            >
              Record
            </button>
          </div>
        ) : null}
      </div>
      <div className="tr-agent__body">{body}</div>
    </div>
  );
}
