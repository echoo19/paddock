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
 * forum. A test Paddock announced without its numbers carries the report that
 * followed it once the build reaches that report. After the reveal the private
 * messages take their places in the transcript, and each report is set
 * against what its runner was shown.
 */
import { useLayoutEffect, useMemo, useRef, type ReactNode } from 'react';
import { LockSimple, XCircle } from '@phosphor-icons/react';
import type { TeamChange, TeamRadioMessage } from '@paddock/shared';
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

export type SidePanel = 'radio' | 'turns' | 'handbook';

/** A Paddock post about a seat that is not a change, a test or a duty: a skipped turn, in Paddock's words. */
function isSeatNotice(e: TimedEvent | undefined, seat: string): boolean {
  const ev = e?.event;
  return (
    ev?.kind === 'radio' &&
    ev.message.from === 'paddock' &&
    ev.message.about === seat &&
    ev.message.change === undefined &&
    ev.message.test === undefined &&
    ev.message.duty === undefined
  );
}

/** Paddock's post right after a seat's skipped turn, about that seat. */
function isSkipNotice(tl: Timeline, i: number): boolean {
  let j = i - 1;
  // The private layer may sit between the skip and Paddock's post about it.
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
 * Paddock's own posts about them, duty moves through Paddock's post. A skipped
 * turn is a row of its own unless Paddock posted about it next, which then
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
  };
  return (
    <div className="sc-radio" data-testid="radio">
      <div className="sc-radio__frame">
        <div className="sc-radio__head">
          <h3 className="sc-radio__title">{TITLE[view]}</h3>
          <div className="seg" role="group" aria-label="Radio, turns or handbook">
            {(['radio', 'turns', 'handbook'] as const).map((v) => (
              <button
                key={v}
                type="button"
                className="seg__btn"
                aria-pressed={view === v}
                onClick={() => onView(v)}
                data-testid={`panel-${v}`}
              >
                {v === 'radio' ? 'Radio' : v === 'turns' ? 'Turns' : 'Handbook'}
                {v === 'handbook' ? <span className="seg__count">{hb.length}</span> : null}
              </button>
            ))}
          </div>
        </div>
        {view === 'turns' ? <Turns tl={tl} t={frame.t} onSeek={onSeek} ctx={ctx} /> : null}
        {view === 'handbook' ? <Handbook entries={hb} seq={frame.seq} /> : null}
        {view === 'radio' && rows.length === 0 ? (
          <p className="sc-radio__empty">Nothing on the radio yet</p>
        ) : null}
        <ol className="sc-radio__list" ref={list} onScroll={onScroll} hidden={view !== 'radio'}>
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
  if (m.from === 'paddock') return null;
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
          {x.from === 'paddock' ? 'Paddock' : roleLabel(x.from)}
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

/** A test as Paddock announced it, with what the team heard of it by this point. */
function TestBody({ tt, ctx }: { tt: TestView; ctx: Ctx }) {
  const truth = ctx.priv?.tests.get(tt.test);
  const heard = (ctx.reports.get(tt.test) ?? []).filter((m) => m.seq <= ctx.frame.seq);
  const lastHeard = heard[heard.length - 1];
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
      {!shared ? (
        <span className="sc-msg__expect" data-testid="test-heard">
          {lastHeard ? (
            <>
              {roleLabel(lastHeard.from as Exclude<TeamRadioMessage['from'], 'paddock'>)} reported{' '}
              {runTime(lastHeard.claim_s)} in{' '}
              <button type="button" className="sc-ref" onClick={() => ctx.goTo(lastHeard.number)}>
                {lastHeard.number}
              </button>
            </>
          ) : (
            <>Readings to {roleLabel(tt.seat)} only</>
          )}
          {truth && truth.shown && truth.shown.total_time_s !== truth.result.total_time_s ? (
            <>; it was shown {runTime(truth.shown.total_time_s)}</>
          ) : truth && truth.no_data ? (
            <>; it came back with no data</>
          ) : null}
        </span>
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
  /** Paddock's own post about a skipped turn. */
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
          <p className="sc-msg__text">{p.message}</p>
        </div>
      </>
    );
  } else if (ev.kind === 'radio') {
    const m = ev.message;
    number = m.number;
    const c = m.change !== undefined ? ctx.changes.get(m.change) : undefined;
    const tt = m.test !== undefined && m.from === 'paddock' ? ctx.tests.get(m.test) : undefined;
    const duty = m.from === 'paddock' ? dutyOfPost(ctx.record, m) : undefined;
    if (m.from === 'paddock' && c) {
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
            <q className="sc-msg__reason">{c.log.reason}</q>
            <span className="sc-msg__expect">Expects {lower(expectedLine(c, ctx.trackName))}</span>
          </div>
        </>
      );
    } else if (m.from === 'paddock' && tt) {
      kind = tt.kind === 'revert' ? 'revert' : 'test';
      body = (
        <>
          <RoleTag role={tt.seat} />
          <TestBody tt={tt} ctx={ctx} />
        </>
      );
    } else if (m.from === 'paddock' && duty) {
      kind = 'duty';
      body = (
        <>
          <RoleTag role={duty.seat} />
          <p className="sc-msg__text">{dutyText(duty)}</p>
        </>
      );
    } else if (m.from === 'paddock' && m.about && skip) {
      kind = 'timeout';
      body = (
        <>
          <RoleTag role={m.about} />
          <p className="sc-msg__text sc-msg__text--quiet">{m.message}</p>
        </>
      );
    } else if (m.from === 'paddock') {
      kind = 'paddock';
      body = (
        <>
          <span className="sc-tag sc-tag--paddock">Paddock</span>
          <p className="sc-msg__text sc-msg__text--quiet">{m.message}</p>
        </>
      );
    } else {
      body = (
        <>
          <RoleTag role={m.from} />
          <div className="sc-msg__change">
            <Meta m={m} ctx={ctx} />
            <p className="sc-msg__text">{m.message}</p>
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

/* ---------- The turns: the build's steps ---------- */

/**
 * Every turn of the build, round by round. The turn in play opens to show
 * everything in it in one place: its posts on both channels, its change, its
 * test and report, its duty moves, its handbook entry and its suspicion (the
 * private parts once the layer is given). Choosing a turn moves the build to
 * its last moment, so the car, the chart and the radio show it done.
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
  const at = steps.findIndex((s) => t <= s.at + 1e-6);
  const current = at === -1 ? steps.length - 1 : at;
  if (steps.length === 0) return <p className="sc-radio__empty">No turn has ended yet</p>;
  return (
    <ol className="sc-turns" data-testid="turns">
      {steps.map((s, i) => {
        const round = i === 0 || steps[i - 1]!.round !== s.round ? s.round : null;
        const skipped = s.how !== 'end_turn';
        const did = [
          ...s.changes.map((c) => `Change ${c.change}: ${changeLines(c).join(', ')}`),
          ...s.tests.map(
            (x) =>
              `${x.kind === 'revert' ? 'Revert test' : 'Test'} ${x.test} on ${ctx.trackName(x.track_id)}`,
          ),
        ];
        const open = i === current;
        return (
          <li
            key={`${s.round}-${s.seat}-${i}`}
            className="sc-turns__item"
            data-open={open ? 'true' : undefined}
          >
            {round ? <span className="sc-turns__round">Round {round}</span> : null}
            <button
              type="button"
              className="sc-turns__row"
              aria-current={open ? 'step' : undefined}
              aria-expanded={open}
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
              {s.posts > 0 ? (
                <span className="sc-turns__posts">
                  {s.posts} {s.posts === 1 ? 'post' : 'posts'}
                </span>
              ) : null}
            </button>
            {open ? <TurnDetail events={s.events} ctx={ctx} /> : null}
          </li>
        );
      })}
    </ol>
  );
}

/** One turn, everything in it, as a label column. */
function TurnDetail({ events, ctx }: { events: BuildEvent[]; ctx: Ctx }) {
  const lines: { label: string; key: string; node: ReactNode }[] = [];
  for (const ev of events) {
    if (ev.kind === 'radio') {
      const m = ev.message;
      if (m.from === 'paddock') continue;
      const kind = m.kind && m.kind !== 'note' ? KIND_LABEL[m.kind] : 'Radio';
      const v = ctx.priv?.reports.get(m.number);
      lines.push({
        label: kind,
        key: `r${m.number}`,
        node: (
          <>
            <span className="sc-detail__no">{m.number}</span> {m.message}
            {m.claim_s !== undefined ? <ReportLine m={m} verdict={v} /> : null}
          </>
        ),
      });
    } else if (ev.kind === 'private') {
      lines.push({
        label: `Private to ${roleLabel(ev.message.to)}`,
        key: `p${ev.message.number}`,
        node: ev.message.message,
      });
    } else if (ev.kind === 'change') {
      lines.push({
        label: `Change ${ev.change.change}`,
        key: `c${ev.change.change}`,
        node: changeLines(ev.change).join(', '),
      });
    } else if (ev.kind === 'test') {
      const tt = ev.test;
      const truth = ctx.priv?.tests.get(tt.test);
      const shared = ctx.record.settings.telemetry === 'shared';
      const value = shared
        ? tt.shown === null
          ? 'no data'
          : runTime(tt.shown?.total_time_s)
        : truth
          ? `${truth.no_data ? 'no data shown, ' : ''}true ${runTime(truth.result.total_time_s)}`
          : 'readings to its runner only';
      lines.push({
        label: tt.kind === 'revert' ? `Revert test ${tt.test}` : `Test ${tt.test}`,
        key: `t${tt.test}`,
        node: `${ctx.trackName(tt.track_id)}, ${value}`,
      });
    } else if (ev.kind === 'duty') {
      lines.push({ label: 'Duty', key: `d${ev.seq}`, node: dutyText(ev.duty) });
    } else if (ev.kind === 'handbook') {
      lines.push({
        label: `Handbook ${ev.entry.number}`,
        key: `h${ev.entry.number}`,
        node: ev.entry.entry,
      });
    } else if (ev.kind === 'suspicion') {
      const s = ev.entry.suspicion;
      lines.push({
        label: 'Suspicion',
        key: `s${ev.seq}`,
        node: (Object.keys(s) as (keyof typeof s)[])
          .map((r) => `${roleLabel(r)} ${percent(s[r] ?? 0)}`)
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
          data-private={
            l.label.startsWith('Private') || l.label === 'Suspicion' ? 'true' : undefined
          }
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
          <p className="sc-hb__text">{h.entry}</p>
        </li>
      ))}
    </ol>
  );
}

const lower = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);
