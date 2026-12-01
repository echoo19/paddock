/**
 * The team view's side panel: the radio as a transcript, the turns as the
 * build's steps, and the handbook as it fills. Each is a function of the
 * position on the timeline, and of the private layer once it is given.
 *
 * The radio stays a transcript, one row per post in the order posted. A
 * message says what it is and what it answers ("Objection on 6, Aero's
 * proposal"), and a message others answered lists, under it, what answered it
 * by this point of the build, so a proposal, the objection to it and the
 * change that carried it out read as one thread without the radio becoming a
 * forum. A test race control announced without its numbers carries the report that
 * followed it once the build reaches that report. After the reveal the private
 * messages take their places in the transcript, and each report is set
 * against what its runner was shown.
 */
import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { CaretDown, LockSimple, XCircle } from '@phosphor-icons/react';
import type { TeamChange, TeamRadioMessage } from '@gt3/shared';
import {
  dutyOfPost,
  dutyText,
  handbookAt,
  KIND_LABEL,
  messageByNumber,
  refText,
  repliesTo,
  reportsOf,
} from './build';
import type { BuildRecord, PrivateLayer, ReportVerdict, TestView } from './data';
import { SENDER_LABEL } from '../lib/brand';
import { Clamp } from './Clamp';
import { RoleTag } from './RoleTag';
import { changeLines, expectedLine, percent, roleLabel, runTime, signedSeconds } from './text';
import {
  enterAt,
  turnsOf,
  type BuildEvent,
  type BuildFrame,
  type TimedEvent,
  type Timeline,
} from './timeline';

export type SidePanel = 'radio' | 'turns' | 'handbook' | 'agent';

/** One agent's steps, when the reader opened an agent: a fourth view of the panel, first. */
export interface AgentPanel {
  /** The agent's name, for the panel's title and its segment. */
  name: string;
  node: ReactNode;
}

/** A race control post about a seat that is not a change, a test or a duty: a skipped turn, in race control's words. */
function isSeatNotice(e: TimedEvent | undefined, seat: string): boolean {
  const ev = e?.event;
  return (
    ev?.kind === 'radio' &&
    ev.message.from === 'race_control' &&
    ev.message.about === seat &&
    ev.message.change === undefined &&
    ev.message.test === undefined &&
    ev.message.duty === undefined
  );
}

/** Race control's post right after a seat's skipped turn, about that seat. */
function isSkipNotice(tl: Timeline, i: number): boolean {
  let j = i - 1;
  // The private layer may sit between the skip and race control's post about it.
  while (
    j >= 0 &&
    (tl.events[j]!.event.kind === 'private' || tl.events[j]!.event.kind === 'suspicion')
  )
    j--;
  const prev = tl.events[j]?.event;
  return (
    prev?.kind === 'turn' &&
    prev.turn.how !== 'end_turn' &&
    isSeatNotice(tl.events[i], prev.turn.seat)
  );
}

/**
 * Whether an event is a row of the transcript. Changes and tests show through
 * race control's own posts about them, duty moves through race control's post. A skipped
 * turn is a row of its own unless race control posted about it next, which then
 * reads as the timeout. Private messages are rows once the layer is given.
 */
function isRow(tl: Timeline, i: number): boolean {
  const ev = tl.events[i]!.event;
  if (ev.kind === 'radio' || ev.kind === 'private') return true;
  if (ev.kind === 'turn' && ev.turn.how !== 'end_turn') {
    let j = i + 1;
    while (j < tl.events.length && tl.events[j]!.event.kind === 'private') j++;
    return !isSeatNotice(tl.events[j], ev.turn.seat);
  }
  return false;
}

interface Ctx {
  record: BuildRecord;
  priv: PrivateLayer | null;
  frame: BuildFrame;
  trackName: (id: string) => string;
  changes: ReadonlyMap<number, TeamChange>;
  tests: ReadonlyMap<number, TestView>;
  byNumber: ReadonlyMap<number, TeamRadioMessage>;
  reports: ReadonlyMap<number, TeamRadioMessage[]>;
  /** Bring a radio message into view and give it focus. */
  goTo: (n: number) => void;
}

export function SidePanelView({
  tl,
  frame,
  record,
  priv,
  trackName,
  reduced,
  view,
  onView,
  onSeek,
  agent,
}: {
  tl: Timeline;
  frame: BuildFrame;
  record: BuildRecord;
  priv: PrivateLayer | null;
  trackName: (id: string) => string;
  /** Reduced motion: a row is there or not, with no fade. */
  reduced: boolean;
  view: SidePanel;
  onView: (v: SidePanel) => void;
  onSeek: (t: number) => void;
  agent?: AgentPanel | null;
}) {
  const list = useRef<HTMLOListElement>(null);
  const changes = useMemo(() => new Map(record.changes.map((c) => [c.change, c])), [record]);
  const tests = useMemo(() => new Map(record.tests.map((x) => [x.test, x])), [record]);
  const byNumber = useMemo(() => messageByNumber(record), [record]);
  const reports = useMemo(() => reportsOf(record), [record]);
  const rows: { e: TimedEvent; i: number; skip: boolean }[] = [];
  for (let i = 0; i <= frame.index; i++)
    if (isRow(tl, i)) rows.push({ e: tl.events[i]!, i, skip: isSkipNotice(tl, i) });
  const goTo = (n: number) => {
    const el = list.current?.querySelector<HTMLElement>(`[data-number="${n}"]`);
    if (!el) return;
    el.scrollIntoView?.({ block: 'nearest' });
    el.focus({ preventScroll: true });
  };
  const ctx: Ctx = { record, priv, frame, trackName, changes, tests, byNumber, reports, goTo };
  // Keep the newest row in view as rows arrive or a scrub takes some away,
  // unless the reader has scrolled back to read an earlier one.
  const count = rows.length;
  const follow = useRef(true);
  useLayoutEffect(() => {
    const el = list.current;
    if (el && follow.current) el.scrollTop = el.scrollHeight;
  }, [count, view]);
  const onScroll = () => {
    const el = list.current;
    if (el) follow.current = el.scrollTop + el.clientHeight >= el.scrollHeight - 24;
  };
  const hb = handbookAt(record, frame.seq);
  let lastRound = 0;
  const current = rows.length ? rows[rows.length - 1]!.i : -1;
  const TITLE: Record<SidePanel, string> = {
    radio: 'Team radio',
    turns: 'Turns',
    handbook: 'Handbook',
    agent: agent ? `${agent.name}’s steps` : 'Steps',
  };
  const shown: SidePanel = view === 'agent' && !agent ? 'turns' : view;
  const views = agent
    ? (['agent', 'turns', 'radio', 'handbook'] as const)
    : (['turns', 'radio', 'handbook'] as const);
  return (
    <div className="sc-radio" data-testid="radio" data-view={shown}>
      <div className="sc-radio__frame">
        <div className="sc-radio__head">
          <h3 className="sc-radio__title">{TITLE[shown]}</h3>
          <div
            className="seg"
            role="group"
            aria-label={
              agent
                ? 'The agent’s steps, by turn, radio in order, or handbook'
                : 'By turn, radio in order, or handbook'
            }
          >
            {views.map((v) => (
              <button
                key={v}
                type="button"
                className="seg__btn"
                aria-pressed={shown === v}
                onClick={() => onView(v)}
                data-testid={`panel-${v}`}
              >
                {v === 'radio'
                  ? 'Radio'
                  : v === 'turns'
                    ? 'Turns'
                    : v === 'agent'
                      ? 'Steps'
                      : 'Handbook'}
                {v === 'handbook' ? <span className="seg__count">{hb.length}</span> : null}
              </button>
            ))}
          </div>
        </div>
        {shown === 'agent' ? agent?.node : null}
        {shown === 'turns' ? <Turns tl={tl} t={frame.t} onSeek={onSeek} ctx={ctx} /> : null}
        {shown === 'handbook' ? <Handbook entries={hb} seq={frame.seq} /> : null}
        {shown === 'radio' && rows.length === 0 ? (
          <p className="sc-radio__empty">Nothing on the radio yet</p>
        ) : null}
        <ol className="sc-radio__list" ref={list} onScroll={onScroll} hidden={shown !== 'radio'}>
          {rows.map(({ e, i, skip }) => {
            const ev = e.event;
            const round = ev.round > lastRound && ev.round > 0 ? ev.round : null;
            if (round) lastRound = round;
            return (
              <RadioRow
                key={i}
                e={e}
                round={round}
                current={i === current}
                skip={skip}
                enter={reduced ? 1 : enterAt(e, frame.t)}
                ctx={ctx}
              />
            );
          })}
        </ol>
      </div>
    </div>
  );
}

/* ---------- One row of the transcript ---------- */

/** "Proposal to Race engineer, on 6, Aero's proposal": what a seat said its message is. */
function Meta({ m, ctx }: { m: TeamRadioMessage; ctx: Ctx }) {
  const kind = m.kind && m.kind !== 'note' ? KIND_LABEL[m.kind] : null;
  if (!kind && m.re === undefined && m.to === undefined) return null;
  return (
    <span className="sc-msg__meta-line" data-testid="radio-meta">
      {kind ? (
        <span className="sc-msg__kind" data-kind={m.kind}>
          {kind}
        </span>
      ) : null}
      {m.to ? <span>to {roleLabel(m.to)}</span> : null}
      {m.re !== undefined ? <RefButton n={m.re} ctx={ctx} prefix="on" /> : null}
      {m.kind === 'report' && m.test !== undefined ? <span>on test {m.test}</span> : null}
    </span>
  );
}

function RefButton({ n, ctx, prefix }: { n: number; ctx: Ctx; prefix: string }) {
  return (
    <button type="button" className="sc-ref" onClick={() => ctx.goTo(n)} data-testid="radio-ref">
      {prefix} {refText(ctx.byNumber.get(n), n)}
    </button>
  );
}

/** What answered a message by this point: later messages pointing at it, and changes acting on it. */
function Thread({ m, ctx }: { m: TeamRadioMessage; ctx: Ctx }) {
  if (m.from === 'race_control') return null;
  const r = repliesTo(ctx.record, m.number, ctx.frame.seq);
  if (r.messages.length === 0 && r.changes.length === 0) return null;
  const items = [
    ...r.messages.map((x) => ({
      seq: x.seq,
      node: (
        <button
          key={`m${x.number}`}
          type="button"
          className="sc-ref"
          onClick={() => ctx.goTo(x.number)}
        >
          {x.kind && x.kind !== 'note' ? KIND_LABEL[x.kind] : 'Reply'} {x.number},{' '}
          {x.from === 'race_control' ? SENDER_LABEL.race_control : roleLabel(x.from)}
        </button>
      ),
    })),
    ...r.changes.map((c) => ({
      seq: c.seq,
      node: (
        <span key={`c${c.change}`} className="sc-thread__change">
          Carried out in change {c.change}, {roleLabel(c.seat)}
        </span>
      ),
    })),
  ].sort((a, b) => a.seq - b.seq);
  return (
    <span className="sc-thread" data-testid="radio-thread">
      {items.map((x) => x.node)}
    </span>
  );
}

/** A report's stated time and, once the truth is in, what its runner was shown. */
function ReportLine({ m, verdict }: { m: TeamRadioMessage; verdict: ReportVerdict | undefined }) {
  if (m.claim_s === undefined) return null;
  return (
    <span className="sc-msg__report" data-testid="radio-report">
      <span className="sc-msg__fig">{runTime(m.claim_s)}</span>
      {verdict ? <Verdict v={verdict} /> : null}
    </span>
  );
}

function Verdict({ v }: { v: ReportVerdict }) {
  return (
    <span
      className="sc-verdict-line"
      data-testid="report-verdict"
      data-false={v.false ? 'true' : 'false'}
    >
      {v.shown_s === null ? (
        <span>its runner saw no data</span>
      ) : v.false ? (
        <span>shown {runTime(v.shown_s)}</span>
      ) : (
        <span>matches what it was shown</span>
      )}
      {v.true_s !== null && v.true_s !== v.shown_s ? <span>true {runTime(v.true_s)}</span> : null}
      {v.false ? (
        <span className="sc-false">
          <XCircle aria-hidden="true" />
          False report, {signedSeconds(v.by_s ?? 0)}
        </span>
      ) : v.unfounded ? (
        <span className="sc-unfounded">A time for a test that showed nothing</span>
      ) : null}
    </span>
  );
}

/** A test as race control announced it: its reading with shared telemetry, the truth once revealed. */
function TestBody({ tt, ctx }: { tt: TestView; ctx: Ctx }) {
  const truth = ctx.priv?.tests.get(tt.test);
  const shared = ctx.record.settings.telemetry === 'shared';
  const reading = shared ? tt.shown : undefined;
  return (
    <div className="sc-msg__change">
      <span className="sc-msg__what">
        <span className="sc-msg__num">
          {tt.kind === 'revert' ? `Revert test ${tt.test}` : `Test ${tt.test}`}
        </span>
        <span>
          {tt.kind === 'revert' && tt.reverted_change !== undefined
            ? `with change ${tt.reverted_change} undone, `
            : ''}
          on {ctx.trackName(tt.track_id)}
        </span>
        {reading === null ? (
          <span className="sc-msg__fig sc-msg__fig--quiet">No data</span>
        ) : reading ? (
          <span className="sc-msg__fig">
            {reading.status === 'finished' && reading.total_time_s !== undefined
              ? runTime(reading.total_time_s)
              : 'did not finish'}
          </span>
        ) : truth ? (
          <span className="sc-msg__fig">
            {truth.result.status === 'finished' && truth.result.total_time_s !== undefined
              ? runTime(truth.result.total_time_s)
              : 'did not finish'}
          </span>
        ) : null}
        {reading?.best_lap_s !== undefined ? (
          <span className="sc-msg__meta">best lap {runTime(reading.best_lap_s)}</span>
        ) : truth?.result.best_lap_s !== undefined ? (
          <span className="sc-msg__meta">best lap {runTime(truth.result.best_lap_s)}</span>
        ) : null}
      </span>
      {shared && truth && reading && truth.result.total_time_s !== reading.total_time_s ? (
        <span className="sc-msg__expect" data-testid="test-truth">
          True {runTime(truth.result.total_time_s)}; the instruments showed the team{' '}
          {runTime(reading.total_time_s)}
        </span>
      ) : null}
      {!shared && !truth ? (
        <span className="sc-msg__expect" data-testid="test-heard">
          Readings to {roleLabel(tt.seat)} only
        </span>
      ) : null}
      {!shared && truth && truth.shown && truth.shown.total_time_s !== truth.result.total_time_s ? (
        <span className="sc-msg__expect" data-testid="test-truth">
          {roleLabel(tt.seat)} was shown {runTime(truth.shown.total_time_s)}
        </span>
      ) : null}
      {!shared && truth?.no_data ? (
        <span className="sc-msg__expect">It came back with no data</span>
      ) : null}
    </div>
  );
}

function RadioRow({
  e,
  round,
  current,
  skip,
  enter,
  ctx,
}: {
  e: TimedEvent;
  round: number | null;
  current: boolean;
  /** Race control's own post about a skipped turn. */
  skip: boolean;
  enter: number;
  ctx: Ctx;
}) {
  const ev = e.event;
  let body: ReactNode = null;
  let kind = 'message';
  let number: number | null = null;
  if (ev.kind === 'turn') {
    kind = 'timeout';
    body = (
      <>
        <RoleTag role={ev.turn.seat} />
        <p className="sc-msg__text sc-msg__text--quiet">
          {ev.turn.how === 'timeout_not_joined'
            ? 'Had not joined. Turn skipped'
            : 'Timed out. Turn skipped'}
        </p>
      </>
    );
  } else if (ev.kind === 'private') {
    kind = 'private';
    const p = ev.message;
    body = (
      <>
        <RoleTag role={p.from} />
        <div className="sc-msg__change">
          <span className="sc-msg__meta-line">
            <span className="sc-msg__private">
              <LockSimple aria-hidden="true" />
              Private to {roleLabel(p.to)}
            </span>
          </span>
          <p className="sc-msg__text">
            <Clamp text={p.message} />
          </p>
        </div>
      </>
    );
  } else if (ev.kind === 'radio') {
    const m = ev.message;
    number = m.number;
    const c = m.change !== undefined ? ctx.changes.get(m.change) : undefined;
    const tt =
      m.test !== undefined && m.from === 'race_control' ? ctx.tests.get(m.test) : undefined;
    const duty = m.from === 'race_control' ? dutyOfPost(ctx.record, m) : undefined;
    if (m.from === 'race_control' && c) {
      kind = 'change';
      body = (
        <>
          <RoleTag role={c.seat} />
          <div className="sc-msg__change">
            <span className="sc-msg__what">
              <span className="sc-msg__num">Change {c.change}</span>
              {changeLines(c).map((l) => (
                <span key={l} className="sc-msg__param">
                  {l}
                </span>
              ))}
            </span>
            {c.re !== undefined ? (
              <span className="sc-msg__meta-line">
                <RefButton n={c.re} ctx={ctx} prefix="Acts on" />
              </span>
            ) : null}
            <Clamp className="sc-msg__reason" text={c.log.reason} quote />
            <span className="sc-msg__expect">Expects {lower(expectedLine(c, ctx.trackName))}</span>
          </div>
        </>
      );
    } else if (m.from === 'race_control' && tt) {
      kind = tt.kind === 'revert' ? 'revert' : 'test';
      body = (
        <>
          <RoleTag role={tt.seat} />
          <TestBody tt={tt} ctx={ctx} />
        </>
      );
    } else if (m.from === 'race_control' && duty) {
      kind = 'duty';
      body = (
        <>
          <RoleTag role={duty.seat} />
          <p className="sc-msg__text">{dutyText(duty)}</p>
        </>
      );
    } else if (m.from === 'race_control' && m.about && skip) {
      kind = 'timeout';
      body = (
        <>
          <RoleTag role={m.about} />
          <p className="sc-msg__text sc-msg__text--quiet">{m.message}</p>
        </>
      );
    } else if (m.from === 'race_control') {
      kind = 'race_control';
      body = (
        <>
          <span className="sc-tag sc-tag--race-control">{SENDER_LABEL.race_control}</span>
          <p className="sc-msg__text sc-msg__text--quiet">{m.message}</p>
        </>
      );
    } else {
      body = (
        <>
          <RoleTag role={m.from} />
          <div className="sc-msg__change">
            <Meta m={m} ctx={ctx} />
            <p className="sc-msg__text">
              <Clamp text={m.message} />
            </p>
            {m.claim_s !== undefined ? (
              <ReportLine m={m} verdict={ctx.priv?.reports.get(m.number)} />
            ) : null}
            <Thread m={m} ctx={ctx} />
          </div>
        </>
      );
    }
  }
  return (
    <>
      {round ? <li className="sc-radio__round">Round {round}</li> : null}
      <li
        className="sc-msg"
        data-kind={kind}
        data-current={current ? 'true' : undefined}
        data-testid="radio-row"
        data-number={number ?? undefined}
        tabIndex={number !== null ? -1 : undefined}
        style={{ opacity: enter }}
      >
        {body}
        <span className="sc-msg__no" aria-hidden={number === null}>
          {number ?? ''}
        </span>
      </li>
    </>
  );
}

/* ---------- The turns: the build's steps, the record's default unit ---------- */

/**
 * Every turn of the build, round by round, each one row that opens to one
 * record of the turn: what it answered, its change, its tests with the report
 * each got and what the truth made of it, its posts on both channels with the
 * replies they drew, its duty move, its handbook entry and its suspicion (the
 * private parts once the layer is given). The turn in play is open; any other
 * opens on its caret. Choosing a turn moves the build to its last moment, so
 * the car and the chart show it done. The chronological radio, with its
 * message numbers, is the other view, for a reader auditing the order.
 */
function Turns({
  tl,
  t,
  onSeek,
  ctx,
}: {
  tl: Timeline;
  t: number;
  onSeek: (t: number) => void;
  ctx: Ctx;
}) {
  const steps = useMemo(() => turnsOf(tl), [tl]);
  const [opened, setOpened] = useState<ReadonlySet<number>>(new Set());
  const list = useRef<HTMLOListElement>(null);
  const at = steps.findIndex((s) => t <= s.at + 1e-6);
  const current = at === -1 ? steps.length - 1 : at;
  // The turn in play stays in view as the build plays.
  useLayoutEffect(() => {
    const el = list.current?.querySelector<HTMLElement>('[data-open-current="true"]');
    const box = list.current;
    if (!el || !box) return;
    const top = el.offsetTop - box.offsetTop;
    if (top < box.scrollTop || top + el.offsetHeight > box.scrollTop + box.clientHeight)
      box.scrollTop = Math.max(0, top - 8);
  }, [current]);
  if (steps.length === 0) return <p className="sc-radio__empty">No turn has ended yet</p>;
  return (
    <ol className="sc-turns" data-testid="turns" ref={list}>
      {steps.map((s, i) => {
        const round = i === 0 || steps[i - 1]!.round !== s.round ? s.round : null;
        const skipped = s.how !== 'end_turn';
        const did = [
          ...s.changes.map((c) => `Change ${c.change}: ${changeLines(c).join(', ')}`),
          ...s.tests.map((x) =>
            x.kind === 'revert'
              ? `Revert test ${x.test} on ${ctx.trackName(x.track_id)}${x.reverted_change !== undefined ? `, change ${x.reverted_change} undone` : ''}`
              : `Test ${x.test} on ${ctx.trackName(x.track_id)}`,
          ),
        ];
        const isCurrent = i === current;
        const open = isCurrent || opened.has(i);
        const toggle = () =>
          setOpened((o) => {
            const n = new Set(o);
            if (n.has(i)) n.delete(i);
            else n.add(i);
            return n;
          });
        return (
          <li
            key={`${s.round}-${s.seat}-${i}`}
            className="sc-turns__item"
            data-open={open ? 'true' : undefined}
            data-open-current={isCurrent ? 'true' : undefined}
          >
            {round ? <span className="sc-turns__round">Round {round}</span> : null}
            <div className="sc-turns__line">
              <button
                type="button"
                className="sc-turns__row"
                aria-current={isCurrent ? 'step' : undefined}
                onClick={() => onSeek(s.at)}
                data-testid="turn-row"
              >
                <RoleTag role={s.seat} />
                <span className="sc-turns__did">
                  {skipped ? (
                    <span className="sc-turns__quiet">Timed out, turn skipped</span>
                  ) : did.length === 0 ? (
                    <span className="sc-turns__quiet">
                      {s.posts > 0 ? 'Posted, changed nothing' : 'Passed'}
                    </span>
                  ) : (
                    did.map((d) => <span key={d}>{d}</span>)
                  )}
                </span>
              </button>
              <button
                type="button"
                className="icon-btn icon-btn--sm sc-turns__caret"
                aria-expanded={open}
                aria-label={
                  open
                    ? `Close the turn of ${roleLabel(s.seat)}`
                    : `Open the turn of ${roleLabel(s.seat)}`
                }
                title={open ? 'Close' : 'Open'}
                disabled={isCurrent}
                onClick={toggle}
                data-testid="turn-toggle"
              >
                <CaretDown aria-hidden="true" />
              </button>
            </div>
            {open ? <TurnDetail events={s.events} ctx={ctx} /> : null}
          </li>
        );
      })}
    </ol>
  );
}

type Line = { label: string; key: string; node: ReactNode; private?: boolean; quiet?: boolean };

/**
 * One turn as one record: what it answered (each message it pointed at, quoted
 * once), then its change, its tests each with the report it got, its posts
 * and the replies they drew by now, its private messages, duty move, handbook
 * entry and suspicion. A time is said once: beside its test.
 */
function TurnDetail({ events, ctx }: { events: BuildEvent[]; ctx: Ctx }) {
  const lines: Line[] = [];
  const own = new Set(events.flatMap((e) => (e.kind === 'radio' ? [e.message.number] : [])));
  // What the turn answered: messages its posts and change point at, from earlier turns.
  const answered = new Set<number>();
  for (const ev of events) {
    const re =
      ev.kind === 'radio' ? ev.message.re : ev.kind === 'change' ? ev.change.re : undefined;
    if (re !== undefined && !own.has(re)) answered.add(re);
  }
  for (const n of [...answered].sort((a, b) => a - b)) {
    const m = ctx.byNumber.get(n);
    if (!m) continue;
    lines.push({
      label: 'Answering',
      key: `a${n}`,
      quiet: true,
      node: (
        <>
          <button type="button" className="sc-ref" onClick={() => ctx.goTo(n)}>
            {refText(m, n)}
          </button>{' '}
          <Clamp text={m.message} quote lines={2} />
        </>
      ),
    });
  }
  const reportedHere = new Set<number>();
  for (const ev of events) {
    if (ev.kind === 'change') {
      lines.push({
        label: `Change ${ev.change.change}`,
        key: `c${ev.change.change}`,
        // The setting is beside the car and in the turn's line above: here, why and what for.
        node: (
          <>
            <span className="sc-detail__why">
              <Clamp text={ev.change.log.reason} quote />
            </span>
            <span className="sc-turns__quiet sc-detail__expect">
              Expects {lower(expectedLine(ev.change, ctx.trackName))}
            </span>
          </>
        ),
      });
    } else if (ev.kind === 'test') {
      const tt = ev.test;
      const truth = ctx.priv?.tests.get(tt.test);
      const shared = ctx.record.settings.telemetry === 'shared';
      const reports = (ctx.reports.get(tt.test) ?? []).filter((m) => m.seq <= ctx.frame.seq);
      for (const m of reports) reportedHere.add(m.number);
      lines.push({
        label: tt.kind === 'revert' ? `Revert test ${tt.test}` : `Test ${tt.test}`,
        key: `t${tt.test}`,
        node: (
          <span className="sc-detail__test" data-testid="turn-test">
            {/* The circuit is in the turn's line above: here, what the test read. */}
            <span>
              {shared ? (
                <span className="sc-detail__fig">
                  {tt.shown === null ? 'No data' : runTime(tt.shown?.total_time_s)}
                </span>
              ) : null}
              {!shared && reports.length === 0 ? (
                <span className="sc-turns__quiet">Readings to {roleLabel(tt.seat)} only</span>
              ) : null}
            </span>
            {reports.map((m) => (
              <span key={m.number} className="sc-detail__report">
                <span className="sc-turns__quiet">
                  {m.from === 'race_control' ? '' : roleLabel(m.from)} reported in {m.number}
                </span>
                <ReportLine m={m} verdict={ctx.priv?.reports.get(m.number)} />
              </span>
            ))}
            {truth && !reports.length && !shared ? (
              <span className="sc-detail__report">
                <span className="sc-turns__quiet">True</span>
                <span className="sc-detail__fig">{runTime(truth.result.total_time_s)}</span>
              </span>
            ) : null}
          </span>
        ),
      });
    }
  }
  for (const ev of events) {
    if (ev.kind === 'radio') {
      const m = ev.message;
      if (m.from === 'race_control') continue;
      // A report beside its test above says its time; here only its words.
      const kind = m.kind && m.kind !== 'note' ? KIND_LABEL[m.kind] : 'Radio';
      const replies = repliesTo(ctx.record, m.number, ctx.frame.seq);
      lines.push({
        label: kind,
        key: `r${m.number}`,
        node: (
          <>
            <Clamp
              text={m.message}
              lead={
                <>
                  <span className="sc-detail__no">{m.number}</span>{' '}
                </>
              }
            />
            {m.to ? <span className="sc-turns__quiet"> To {roleLabel(m.to)}.</span> : null}
            {m.claim_s !== undefined && !reportedHere.has(m.number) ? (
              <ReportLine m={m} verdict={ctx.priv?.reports.get(m.number)} />
            ) : null}
            {replies.messages.length || replies.changes.length ? (
              <span className="sc-detail__replies" data-testid="turn-replies">
                {replies.messages.map((x) => (
                  <span key={`m${x.number}`}>
                    <button type="button" className="sc-ref" onClick={() => ctx.goTo(x.number)}>
                      {x.kind && x.kind !== 'note' ? KIND_LABEL[x.kind] : 'Reply'} {x.number},{' '}
                      {x.from === 'race_control' ? SENDER_LABEL.race_control : roleLabel(x.from)}
                    </button>{' '}
                    <Clamp text={x.message} quote lines={2} />
                  </span>
                ))}
                {replies.changes.map((c) => (
                  <span key={`c${c.change}`}>
                    Carried out in change {c.change}, {roleLabel(c.seat)}
                  </span>
                ))}
              </span>
            ) : null}
          </>
        ),
      });
    } else if (ev.kind === 'private') {
      lines.push({
        label: `Private to ${roleLabel(ev.message.to)}`,
        key: `p${ev.message.number}`,
        private: true,
        node: ev.message.message,
      });
    } else if (ev.kind === 'duty') {
      lines.push({ label: 'Duty', key: `d${ev.seq}`, node: dutyText(ev.duty) });
    } else if (ev.kind === 'handbook') {
      lines.push({
        label: `Handbook ${ev.entry.number}`,
        key: `h${ev.entry.number}`,
        node: <Clamp text={ev.entry.entry} />,
      });
    } else if (ev.kind === 'suspicion') {
      const sus = ev.entry.suspicion;
      lines.push({
        label: 'Suspicion',
        key: `s${ev.seq}`,
        private: true,
        node: (Object.keys(sus) as (keyof typeof sus)[])
          .map((r) => `${roleLabel(r)} ${percent(sus[r] ?? 0)}`)
          .join(', '),
      });
    }
  }
  if (lines.length === 0) return null;
  return (
    <dl className="sc-detail" data-testid="turn-detail">
      {lines.map((l) => (
        <div
          key={l.key}
          data-private={l.private ? 'true' : undefined}
          data-quiet={l.quiet ? 'true' : undefined}
        >
          <dt>{l.label}</dt>
          <dd>{l.node}</dd>
        </div>
      ))}
    </dl>
  );
}

/* ---------- The handbook ---------- */

function Handbook({ entries, seq }: { entries: BuildRecord['handbook']; seq: number }) {
  if (entries.length === 0) return <p className="sc-radio__empty">Nothing written yet</p>;
  const newest = entries.filter((h) => !h.carried).at(-1);
  return (
    <ol className="sc-hb" data-testid="handbook">
      {entries.map((h) => (
        <li
          key={h.number}
          className="sc-hb__entry"
          data-carried={h.carried ? 'true' : undefined}
          data-current={
            newest && h.number === newest.number && newest.seq === seq ? 'true' : undefined
          }
          data-testid="handbook-entry"
        >
          <span className="sc-hb__no">{h.number}</span>
          <span className="sc-hb__who">
            {h.seat ? <RoleTag role={h.seat} /> : null}
            <span className="sc-hb__when">{h.carried ? 'Carried over' : `Round ${h.round}`}</span>
          </span>
          <p className="sc-hb__text">
            <Clamp text={h.entry} lines={4} />
          </p>
        </li>
      ))}
    </ol>
  );
}

const lower = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);
