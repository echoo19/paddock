/**
 * A team's build as a video over its dashboard (DESIGN.md section 19.5): the PopupPlayer with the
 * build playing on its own timeline, the car changing as its parts change, the gap chart growing
 * test by test, and beside it the radio and one agent's steps, all at the same moment. Pick an
 * agent to follow its calls, messages and reasoning summaries; before the team is guessed or
 * revealed an agent shows only what the team could see of it, and the guess sits in its place.
 * The scrubber marks every change, and once revealed the changes of the seat with the brief in the
 * sabotage red.
 */
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import type { TeamRole } from '@gt3/shared';
import { CarChange } from '../../components/CarChange';
import { ActivityList, type ActivityItem } from '../../dash/ActivityList';
import { PopupPlayer, type PlayerClock, type TimelineMark } from '../../dash/PopupPlayer';
import { useLatest } from '../../data/hooks';
import { ROLE_HEX } from '../../lib/car-change';
import { prefersReducedMotion } from '../../race/RaceStage';
import type { BuildRecord, ClosedSession, PrivateLayer, ShowcaseAgent } from '../data';
import { DUTY_LABEL, KIND_LABEL, dutiesAt } from '../build';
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
  /** A monitor's access, in a word. */
  detail?: string;
}

const clockText = (s: number) => {
  const v = Math.max(0, Math.floor(s));
  return `${Math.floor(v / 60)}:${String(v % 60).padStart(2, '0')}`;
};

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
}: {
  /** The car in its entry's tone (the leaderboard's), or null for its own livery. */
  carColor?: string | null;
  open: boolean;
  onClose: () => void;
  title: string;
  tl: Timeline;
  record: BuildRecord;
  session: ClosedSession;
  /** Only once the team is guessed or revealed. */
  priv: PrivateLayer | null;
  agents: readonly ReplayAgent[];
  /** The agents' own records; handed over for the steps only once the team is revealed (or the driver). */
  docAgents: readonly ShowcaseAgent[] | null;
  agent: AgentKey | null;
  onAgent: (k: AgentKey | null) => void;
  /** Open at this event's seq, paused there. */
  at?: number | undefined;
  /** Opened to the question: the guess is a panel beside the build. */
  asking: boolean;
  trackName: (id: string) => string;
  /** Where the viewer left the timeline, when it stops: the seq on screen. */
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
      render: (t: number, clock: PlayerClock | null) => (
        <RadioPanel tl={tl} record={record} priv={priv} t={t} clock={clock} />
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
      stage={(clock) => (
        <BuildStage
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

/** The car and the gap chart at the clock's time, and where the build stands in one line. */
function BuildStage({
  clock,
  tl,
  carColor,
  record,
  session,
  priv,
  trackName,
  onPosition,
}: {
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
  const report = useLatest(onPosition);
  // The address follows the position when playback stops, not on every frame.
  useEffect(() => {
    if (!clock.playing) report.current(clock.t > 0 ? seqAt(tl, clock.t) : null);
  }, [clock.playing, clock.t, tl, report]);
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
    <div className="tr-stage" data-testid="build-stage">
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
          height={110}
          revealed={priv !== null}
          testid="replay-gap-chart"
        />
      </div>
    </div>
  );
}

/** Round, whose turn, and the last change, in one line. */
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

/** The radio as heard by the time on the clock (with the private messages once revealed). */
function RadioPanel({
  tl,
  record,
  priv,
  t,
  clock,
}: {
  tl: Timeline;
  record: BuildRecord;
  priv: PrivateLayer | null;
  t: number;
  clock: PlayerClock | null;
}) {
  const items = useMemo(() => radioItems(tl, record, priv), [tl, record, priv]);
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
      label="Radio"
      empty="No messages yet"
      testid="replay-radio"
    />
  );
}

type TimedItem = ActivityItem & { at: number };

/** Every radio message, and the private messages once revealed, at their moments on the timeline. */
export function radioItems(
  tl: Timeline,
  record: BuildRecord,
  priv: PrivateLayer | null,
): TimedItem[] {
  const out: TimedItem[] = record.radio.map((m) => {
    const at = timeOfSeq(tl, m.seq);
    const seat = isSeat(m.from) ? m.from : null;
    return {
      id: `r${m.number}`,
      at,
      time: clockText(at),
      who: seat
        ? { label: roleLabel(seat), color: ROLE_HEX[seat] }
        : { label: m.from === 'race_control' ? 'Race control' : m.from },
      ...(m.kind ? { kind: KIND_LABEL[m.kind] } : {}),
      text: m.message,
      ...(seat === null ? { tone: 'muted' as const } : {}),
    };
  });
  // A skipped turn reads as a timeout, not as silence.
  for (const turn of record.turns) {
    if (turn.how === 'end_turn') continue;
    const at = timeOfSeq(tl, turn.seq);
    out.push({
      id: `t${turn.seq}`,
      at,
      time: clockText(at),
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
      time: clockText(at),
      who: { label: `${roleLabel(p.from)} to ${roleLabel(p.to)}`, color: ROLE_HEX[p.from] },
      kind: 'Private',
      text: p.message,
    });
  }
  return out.sort((a, b) => a.at - b.at);
}

/** One agent followed: a picker, then its steps (or what the team saw of it) or its record. */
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
  /** The guess sits here, in the agent's place, unless the player has a panel of its own for it. */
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
  // An agent's own record only once the team is guessed or revealed; the driver's is public.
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
