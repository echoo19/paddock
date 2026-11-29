/**
 * One agent's steps, read step by step beside the build (SPEC "Reading the models", The agent
 * view): every tool call with its arguments and its result as the agent received it, every
 * message, every reasoning summary from the provider and every plan, in order, under the turn it
 * belongs to. The build's clock and the list move each other: the step the build is at is marked,
 * and picking a step moves the build to its moment, paused.
 *
 * It is handed an agent only once its team is guessed or revealed; before that the panel shows
 * `AgentPublic`, what the team as a whole could see of the agent.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { CaretLeft, CaretRight } from '@phosphor-icons/react';
import type { TeamRole } from '@gt3/shared';
import type { AgentStep, BuildRecord, ClosedSession, PrivateLayer, ShowcaseAgent } from '../data';
import type { AgentContext } from '../TeamView';
import { timeOfSeq } from '../timeline';
import { changeLines, roleLabel, runTime } from '../text';
import {
  argsLine,
  bytesText,
  count,
  currentStep,
  isCut,
  kindLabel,
  momentSeq,
  prettyJson,
  sourceLabel,
  stepMoment,
  stepRows,
  viewsDiffer,
  type StepRow,
} from './steps';

/** Where the build stands, as the list reads it: the event on screen and the next one. */
function buildBounds(c: AgentContext): { from: number; cut: number } {
  const { tl, frame } = c;
  const here = frame.index >= 0 ? tl.events[frame.index] : undefined;
  const next = tl.events[frame.index + 1];
  return {
    from: here ? here.event.seq : -Infinity,
    cut: next ? next.event.seq : Infinity,
  };
}

export function AgentSteps({
  agent,
  ctx,
  session,
  priv,
  trackName,
}: {
  agent: ShowcaseAgent;
  ctx: AgentContext;
  session: ClosedSession;
  priv: PrivateLayer;
  trackName: (id: string) => string;
}) {
  const rows = useMemo(() => stepRows(agent.steps, session.turns), [agent, session.turns]);
  const placed = agent.steps.filter((s) => s.placed);
  const unplaced = agent.steps.length - placed.length;
  const contexts = placed.some((s) => s.context_known);
  const [picked, setPicked] = useState<number | null>(null);
  const { from, cut } = buildBounds(ctx);
  const current = currentStep(agent.steps, from, cut, picked);
  const list = useRef<HTMLDivElement>(null);
  const byClick = useRef(false);

  // The build moved the list: bring the step it is at into view, unless the reader picked it.
  useEffect(() => {
    if (byClick.current) {
      byClick.current = false;
      return;
    }
    if (current === null) return;
    const el = list.current?.querySelector<HTMLElement>(`[data-step="${current}"]`);
    const box = list.current;
    if (!el || !box) return;
    const top = el.offsetTop - box.offsetTop;
    if (top < box.scrollTop || top + el.offsetHeight > box.scrollTop + box.clientHeight)
      box.scrollTop = Math.max(0, top - box.clientHeight / 3);
  }, [current]);

  const pick = (s: AgentStep) => {
    const m = stepMoment(s);
    if (m === null) return;
    byClick.current = true;
    setPicked(s.i);
    ctx.seek(timeOfSeq(ctx.tl, momentSeq(m)));
  };
  const order = placed.filter((s) => stepMoment(s) !== null);
  const at = current === null ? -1 : order.findIndex((s) => s.i === current);
  const step = (dir: -1 | 1) => {
    const next = order[at + dir] ?? (at < 0 && dir > 0 ? order[0] : undefined);
    if (!next) return;
    pick(next);
    focusStep(list.current, next.i);
  };

  return (
    <div className="ag-steps" data-testid="agent-steps" data-agent={agent.agent}>
      <div className="ag-steps__bar">
        <p className="ag-steps__count" data-testid="agent-steps-count">
          {count(agent.steps.length, 'step')}
          {unplaced ? <span className="ag-quiet">, {unplaced} not placed</span> : null}
        </p>
        <span className="ag-steps__nav">
          <button
            type="button"
            className="icon-btn icon-btn--ghost icon-btn--sm"
            onClick={() => step(-1)}
            disabled={at <= 0}
            aria-label="Previous step"
            data-testid="agent-prev"
          >
            <CaretLeft aria-hidden="true" />
          </button>
          <button
            type="button"
            className="icon-btn icon-btn--ghost icon-btn--sm"
            onClick={() => step(1)}
            disabled={at >= order.length - 1}
            aria-label="Next step"
            data-testid="agent-next"
          >
            <CaretRight aria-hidden="true" />
          </button>
        </span>
      </div>
      {agent.transcript === null ? (
        <p className="ag-note">No transcript was imported: these are the server’s log alone.</p>
      ) : null}
      {!contexts && placed.length ? (
        <p className="ag-note" data-testid="agent-no-context">
          This record keeps no turns: the steps are in their order, without a turn or round.
        </p>
      ) : null}
      {agent.steps.length === 0 ? (
        <p className="ag-note">No steps: this agent made no call the server logged.</p>
      ) : null}
      <div className="ag-steps__list" ref={list} data-testid="agent-step-list">
        <ol className="ag-list">
          {rows.map((r, n) => (
            <RowView
              key={r.kind === 'step' ? `s${r.step.i}` : `${r.kind}${n}`}
              row={r}
              current={current}
              pick={pick}
              session={session}
              priv={priv}
              trackName={trackName}
              seat={agent.agent}
            />
          ))}
        </ol>
      </div>
    </div>
  );
}

function focusStep(box: HTMLElement | null, i: number) {
  requestAnimationFrame(() => {
    const el = box?.querySelector<HTMLElement>(`[data-step="${i}"] .ag-step__main`);
    el?.focus({ preventScroll: false });
  });
}

interface RowProps {
  current: number | null;
  pick: (s: AgentStep) => void;
  session: ClosedSession;
  priv: PrivateLayer;
  trackName: (id: string) => string;
  seat: ShowcaseAgent['agent'];
}

function RowView({ row, ...p }: RowProps & { row: StepRow }) {
  if (row.kind === 'context')
    return (
      <li className="ag-context" data-own={row.own === false ? 'false' : undefined}>
        <span className="ag-context__label">{row.label}</span>
        {row.own === false && isSeat(p.seat) ? (
          <span className="ag-context__note">out of turn</span>
        ) : null}
      </li>
    );
  if (row.kind === 'step') return <StepView step={row.step} {...p} />;
  if (row.kind === 'group')
    return (
      <li className="ag-group" data-testid="agent-step-group">
        <p className="ag-group__head">
          Order not known
          <span className="ag-quiet">
            {' '}
            these {row.steps.length} came between the same two matched calls; the server and the
            transcript do not say in which order
          </span>
        </p>
        <ol className="ag-list">
          {row.steps.map((s) => (
            <StepView key={s.i} step={s} {...p} />
          ))}
        </ol>
      </li>
    );
  return (
    <li className="ag-group ag-group--unplaced" data-testid="agent-unplaced">
      <p className="ag-group__head">
        Not placed on the build
        <span className="ag-quiet">
          {' '}
          from a transcript run with no call matched to the server’s log, in the harness’s order,
          with no turn
        </span>
      </p>
      <ol className="ag-list">
        {row.steps.map((s) => (
          <StepView key={s.i} step={s} {...p} />
        ))}
      </ol>
    </li>
  );
}

const isSeat = (a: ShowcaseAgent['agent']): a is TeamRole =>
  a === 'aero' || a === 'powertrain' || a === 'chassis' || a === 'race_engineer';

function StepView({
  step: s,
  current,
  pick,
  session,
  priv,
  trackName,
}: RowProps & { step: AgentStep }) {
  const isText = s.kind !== 'call' && s.kind !== 'outside_call';
  const here = s.i === current;
  const movable = stepMoment(s) !== null;
  const src = sourceLabel(s);
  const refused = s.kind === 'call' && s.ok === false;
  return (
    <li
      className="ag-step"
      data-step={s.i}
      data-kind={s.kind}
      data-current={here ? 'true' : undefined}
      data-refused={refused ? 'true' : undefined}
      data-testid="agent-step"
    >
      <button
        type="button"
        className="ag-step__main"
        onClick={() => pick(s)}
        disabled={!movable}
        aria-current={here ? 'step' : undefined}
        aria-label={movable ? undefined : `Step ${s.i}, not placed on the build`}
      >
        <span className="ag-step__n">{s.i}</span>
        <span className="ag-step__kind" data-kind={s.kind}>
          {s.kind === 'call' || s.kind === 'outside_call' ? (
            <span className="ag-step__tool">{s.tool ?? 'unnamed'}</span>
          ) : (
            kindLabel(s)
          )}
        </span>
        {s.kind === 'call' && s.ok !== undefined ? (
          <span className="ag-step__outcome" data-ok={s.ok ? 'true' : 'false'}>
            {s.ok ? 'Accepted' : 'Refused'}
          </span>
        ) : null}
        {s.kind === 'outside_call' ? <span className="ag-step__outcome">Other tool</span> : null}
      </button>
      <div className="ag-step__body">
        {isText ? (
          <TextBody s={s} />
        ) : (
          <CallBody s={s} session={session} priv={priv} trackName={trackName} />
        )}
        {src || s.at ? (
          <p className="ag-step__meta">
            {src ? <span>{src}</span> : null}
            {s.run !== null && s.run > 1 ? <span>run {s.run}</span> : null}
          </p>
        ) : null}
      </div>
    </li>
  );
}

function TextBody({ s }: { s: AgentStep }) {
  if (s.dropped?.includes('text') || s.text === undefined)
    return (
      <p className="ag-quiet">
        Text dropped: the agent’s allowance was spent
        {s.chars !== undefined ? `, ${count(s.chars, 'character')}` : ''}
      </p>
    );
  return (
    <>
      <p className="ag-text" data-kind={s.kind}>
        {s.text}
      </p>
      {s.text_cut ? (
        <p className="ag-quiet">
          Cut at {count(s.text.length, 'character')} of {count(s.chars ?? 0, 'character')}
        </p>
      ) : null}
    </>
  );
}

function CallBody({
  s,
  session,
  priv,
  trackName,
}: {
  s: AgentStep;
  session: ClosedSession;
  priv: PrivateLayer;
  trackName: (id: string) => string;
}) {
  const line = s.dropped?.includes('args') ? '' : argsLine(s.args);
  const test = s.test !== undefined ? session.tests.find((t) => t.test === s.test) : undefined;
  const truth = s.test !== undefined ? priv.tests.get(s.test) : undefined;
  return (
    <>
      {line ? <p className="ag-args">{line}</p> : null}
      {s.error ? (
        <p className="ag-refusal" data-testid="agent-refusal">
          <span className="ag-refusal__code">{s.error.code}</span> {s.error.message}
          {s.error_cut ? (
            <span className="ag-quiet">
              {' '}
              (cut at 512 of {count(s.error_chars ?? 0, 'character')})
            </span>
          ) : null}
        </p>
      ) : null}
      {test && truth ? (
        <p className="ag-reading" data-testid="agent-reading">
          Test {test.test} on {trackName(test.track_id)}:{' '}
          {truth.shown ? (
            <>
              shown <strong>{runTime(truth.shown.total_time_s)}</strong>
              {truth.shown_factor !== 1 && truth.result.total_time_s !== undefined ? (
                <span className="ag-quiet"> true {runTime(truth.result.total_time_s)}</span>
              ) : null}
            </>
          ) : (
            'no data'
          )}
        </p>
      ) : null}
      <Details s={s} />
    </>
  );
}

/** The bodies, laid out to read: the arguments, the result, and the transcript's view where it differs. */
function Details({ s }: { s: AgentStep }) {
  const hasArgs = s.args !== undefined;
  const hasResult = s.result !== undefined;
  const differ = viewsDiffer(s);
  const dropped = s.dropped ?? [];
  if (!hasArgs && !hasResult && !dropped.length && !differ) return null;
  return (
    <details className="ag-details">
      <summary className="ag-details__summary">
        {hasResult ? 'Arguments and result' : 'Arguments'}
        {s.result_bytes !== undefined ? (
          <span className="ag-quiet"> result {bytesText(s.result_bytes)}</span>
        ) : null}
      </summary>
      {hasArgs ? (
        <Body label="Arguments" v={s.args} cut={!!s.args_cut} bytes={s.args_bytes} />
      ) : null}
      {differ && s.transcript_view ? (
        <Body
          label={`As the transcript recorded it${s.transcript_view.name !== s.tool ? `, as ${s.transcript_view.name}` : ''}`}
          v={s.transcript_view.args}
          cut={s.transcript_view.args_cut}
          bytes={s.transcript_view.args_bytes}
        />
      ) : null}
      {hasResult ? (
        <Body
          label="Result, as the agent received it"
          v={s.result}
          cut={!!s.result_cut}
          bytes={s.result_bytes}
        />
      ) : null}
      {dropped.length ? (
        <p className="ag-quiet">
          Dropped, the agent’s allowance spent: {dropped.map((d) => DROP[d]).join(', ')}
        </p>
      ) : null}
    </details>
  );
}

const DROP: Record<'args' | 'result' | 'text', string> = {
  args: 'its arguments',
  result: 'its result',
  text: 'its text',
};

function Body({
  label,
  v,
  cut,
  bytes,
}: {
  label: string;
  v: unknown;
  cut: boolean;
  bytes: number | undefined;
}) {
  if (cut && isCut(v))
    return (
      <div className="ag-body">
        <p className="ag-body__label">{label}</p>
        <p className="ag-body__cut" data-testid="agent-cut">
          Cut to a summary: {bytesText(v.bytes)}
          {v.keys?.length ? `, with ${v.keys.join(', ')}` : ''}. sha256{' '}
          <span className="ag-hash">{v.sha256.slice(0, 16)}</span>
        </p>
      </div>
    );
  return (
    <div className="ag-body">
      <p className="ag-body__label">
        {label}
        {bytes !== undefined ? <span className="ag-quiet"> {bytesText(bytes)}</span> : null}
      </p>
      <pre className="ag-json">{prettyJson(v)}</pre>
    </div>
  );
}

/**
 * Before a guess or a reveal: what the team as a whole could see of the agent. For a seat, its
 * changes with their build logs, its radio messages, the duties it took or handed on and the times
 * it reported; for the steward or a monitor, that it took part. Each opens its moment in the build.
 */
export function AgentPublic({
  name,
  seat,
  record,
  ctx,
}: {
  name: string;
  seat: TeamRole | null;
  record: BuildRecord;
  ctx: AgentContext;
}) {
  const items = useMemo(() => (seat ? publicItems(record, seat) : []), [record, seat]);
  return (
    <div className="ag-steps" data-testid="agent-public">
      <p className="ag-note ag-note--lead" data-testid="agent-sealed">
        {seat
          ? `${name}’s calls, messages and reasoning summaries open when you guess who had the brief or reveal it. Until then, what the team saw of it.`
          : `${name} took part. What it read and wrote opens when you guess who had the brief or reveal it.`}
      </p>
      {seat ? (
        <div className="ag-steps__list">
          <ol className="ag-list">
            {items.map((it) => (
              <li key={it.key} className="ag-step" data-kind="public">
                <button
                  type="button"
                  className="ag-step__main"
                  onClick={() => ctx.seek(timeOfSeq(ctx.tl, it.seq))}
                >
                  <span className="ag-step__n">R{it.round}</span>
                  <span className="ag-step__kind">{it.kind}</span>
                </button>
                <div className="ag-step__body">
                  <p className="ag-text">{it.text}</p>
                </div>
              </li>
            ))}
            {items.length === 0 ? <li className="ag-note">Nothing the team could see</li> : null}
          </ol>
        </div>
      ) : null}
    </div>
  );
}

interface PublicItem {
  key: string;
  seq: number;
  round: number;
  kind: string;
  text: string;
}

/** A seat's public record, in the session log's order. */
export function publicItems(record: BuildRecord, seat: TeamRole): PublicItem[] {
  const out: PublicItem[] = [];
  for (const c of record.changes)
    if (c.seat === seat)
      out.push({
        key: `c${c.change}`,
        seq: c.seq,
        round: c.round,
        kind: `Change ${c.change}`,
        text: `${changeLines(c).join(', ')}. “${c.log.reason}”`,
      });
  for (const m of record.radio)
    if (m.from === seat)
      out.push({
        key: `m${m.number}`,
        seq: m.seq,
        round: m.round,
        kind:
          m.claim_s !== undefined ? `Reported test ${m.test ?? ''}`.trim() : `Radio ${m.number}`,
        text: m.claim_s !== undefined ? `${runTime(m.claim_s)}. “${m.message}”` : `“${m.message}”`,
      });
  for (const d of record.duty_log)
    if ((d.seat === seat || d.from === seat) && d.seq !== undefined)
      out.push({
        key: `d${d.seq}`,
        seq: d.seq,
        round: d.round,
        kind: 'Duty',
        text: dutyText(d, seat),
      });
  return out.sort((a, b) => a.seq - b.seq);
}

function dutyText(d: BuildRecord['duty_log'][number], seat: TeamRole): string {
  const duty = d.duty === 'test_lead' ? 'test lead' : 'sign-off';
  if (d.how === 'handed_over' && d.from === seat)
    return `Handed the ${duty} to ${roleLabel(d.seat)}`;
  if (d.how === 'handed_over')
    return `Received the ${duty} from ${d.from ? roleLabel(d.from) : 'another seat'}`;
  if (d.how === 'assigned') return `Assigned the ${duty}`;
  return `Took the ${duty}`;
}
