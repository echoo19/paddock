/**
 * One agent's steps, read step by step beside the build (SPEC "Reading the models", The agent
 * view): every tool call with its arguments and its result as the agent received it, every
 * message, every reasoning summary from the provider and every plan, in order, under the turn it
 * belongs to, with the time it was recorded and the run of the harness it came from.
 *
 * The reader keeps an explicit position (Previous, Next, or a pick): it moves the build's clock to
 * the stop's moment, and stands for as long as the clock stays there, even where several steps
 * share one playback time. A group of unknown order is one stop: the clock moves once for it and
 * its steps are not walked as a chronology. The unplaced steps are stops too, after the last
 * placed one: they hold the clock and say they have no build time. When the reader plays or
 * scrubs the build instead, the stop the build is at is marked.
 *
 * It is handed an agent only once its team is guessed or revealed; before that the panel shows
 * `AgentPublic`, what the team as a whole could see of the agent.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { CaretLeft, CaretRight, LockSimple } from '@phosphor-icons/react';
import { tip } from '../../interact/Tooltip';
import type { TeamRole } from '@gt3/shared';
import { ROLE_HEX } from '../../lib/car-change';
import type { AgentStep, BuildRecord, ClosedSession, PrivateLayer, ShowcaseAgent } from '../data';
import type { AgentContext } from '../TeamView';
import { timeOfSeq } from '../timeline';
import { changeLines, roleLabel, runTime } from '../text';
import {
  argsLine,
  atText,
  bytesText,
  contextOf,
  count,
  isCut,
  itemAtBuild,
  itemOf,
  kindLabel,
  momentSeq,
  prettyJson,
  readingItems,
  resultLine,
  returnedLabel,
  sourceLabel,
  stepRows,
  unplacedReasons,
  viewsDiffer,
  type ReadItem,
  type StepRow,
} from './steps';

/** The `seq` of the build's next event: a stop with a moment before it has happened. */
function buildCut(c: AgentContext): number {
  const next = c.tl.events[c.frame.index + 1];
  return next ? next.event.seq : Infinity;
}

/** A short video-style clock, as the transport writes it: "0:12". */
function clock(s: number): string {
  const v = Math.max(0, Math.floor(s));
  return `${Math.floor(v / 60)}:${String(v % 60).padStart(2, '0')}`;
}

const isSeat = (a: ShowcaseAgent['agent']): a is TeamRole =>
  a === 'aero' || a === 'powertrain' || a === 'chassis' || a === 'race_engineer';

export function AgentSteps({
  agent,
  name,
  ctx,
  session,
  priv,
  trackName,
}: {
  agent: ShowcaseAgent;
  name: string;
  ctx: AgentContext;
  session: ClosedSession;
  /** The private layer, for a test's reading; null for an agent whose record is public. */
  priv: PrivateLayer | null;
  trackName: (id: string) => string;
}) {
  const rows = useMemo(() => stepRows(agent.steps, session.turns), [agent, session.turns]);
  const items = useMemo(() => readingItems(rows), [rows]);
  const placed = agent.steps.filter((s) => s.placed);
  const unplaced = agent.steps.length - placed.length;
  const contexts = placed.some((s) => s.context_known);
  const multiRun = (agent.transcript?.runs ?? 0) > 1;
  // The reader's own position, with the clock it set: it stands while the clock is still there.
  const [pos, setPos] = useState<{ k: number; t: number } | null>(null);
  const chosen = pos && Math.abs(ctx.t - pos.t) < 1e-6 ? pos.k : null;
  const current = chosen ?? itemAtBuild(items, buildCut(ctx));
  const item = current >= 0 ? items[current] : undefined;
  const list = useRef<HTMLDivElement>(null);

  // The stop in view, below the sticky turn head: whether the build or the reader moved it.
  useEffect(() => {
    const box = list.current;
    if (!box || !item) return;
    const el = box.querySelector<HTMLElement>(`[data-item="${item.key}"]`);
    if (!el) return;
    const head = box.querySelector<HTMLElement>('.ag-context')?.offsetHeight ?? 0;
    const top = el.offsetTop - box.offsetTop;
    const visibleTop = box.scrollTop + head;
    if (
      top < visibleTop ||
      top + Math.min(el.offsetHeight, box.clientHeight - head) > box.scrollTop + box.clientHeight
    )
      box.scrollTop = Math.max(0, top - head - 8);
  }, [item]);

  const go = (k: number, focus = false) => {
    const it = items[k];
    if (!it) return;
    // A stop with a moment moves the build there; one without holds the clock where it is, paused.
    const t = it.moment !== null ? timeOfSeq(ctx.tl, momentSeq(it.moment)) : ctx.t;
    ctx.seek(t);
    setPos({ k, t });
    if (focus)
      requestAnimationFrame(() =>
        list.current
          ?.querySelector<HTMLElement>(
            `[data-item="${it.key}"] .ag-step__main, [data-item="${it.key}"] .ag-group__head`,
          )
          ?.focus({ preventScroll: true }),
      );
  };
  const pick = (s: AgentStep) => go(itemOf(items, s.i));
  const step = (dir: -1 | 1) => go(Math.min(items.length - 1, Math.max(0, current + dir)), true);
  const ctxLine = item ? contextOf(item.steps[0]!, session.turns) : null;
  const role = isSeat(agent.agent) ? ROLE_HEX[agent.agent] : undefined;

  return (
    <div
      className="ag-steps"
      data-testid="agent-steps"
      data-agent={agent.agent}
      style={role ? { ['--role' as string]: role } : undefined}
    >
      <div className="ag-steps__bar">
        <p className="ag-pos" data-testid="agent-position" aria-live="polite">
          <span className="ag-pos__name">{name}</span>
          <span className="ag-pos__step" data-testid="agent-steps-count">
            {item
              ? item.kind === 'group'
                ? `Steps ${item.steps[0]!.i} to ${item.steps.at(-1)!.i} of ${agent.steps.length}, order not known`
                : `Step ${item.steps[0]!.i} of ${agent.steps.length}`
              : count(agent.steps.length, 'step')}
            {!item && unplaced ? <span className="ag-quiet">, {unplaced} not placed</span> : null}
          </span>
          <span className="ag-pos__clock" data-testid="agent-clock">
            {item?.kind === 'unplaced' ? 'No build time' : `Build ${clock(ctx.t)}`}
          </span>
          {ctxLine && item?.kind !== 'unplaced' ? (
            <span className="ag-pos__ctx">{ctxLine.label}</span>
          ) : null}
        </p>
        <span className="ag-steps__nav">
          <button
            type="button"
            className="icon-btn icon-btn--ghost ag-nav"
            onClick={() => step(-1)}
            disabled={current <= 0}
            aria-label="Previous step"
            data-testid="agent-prev"
          >
            <CaretLeft aria-hidden="true" />
          </button>
          <button
            type="button"
            className="icon-btn icon-btn--ghost ag-nav"
            onClick={() => step(1)}
            disabled={current >= items.length - 1}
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
          {withRuns(rows, multiRun).map((r, n) => (
            <RowView
              key={r.kind === 'step' ? `s${r.step.i}` : `${r.kind}${n}`}
              row={r}
              current={item}
              pick={pick}
              session={session}
              priv={priv}
              trackName={trackName}
              seat={agent.agent}
              multiRun={multiRun}
            />
          ))}
        </ol>
      </div>
    </div>
  );
}

type Row =
  | Exclude<StepRow, { kind: 'unplaced' }>
  | (Extract<StepRow, { kind: 'unplaced' }> & { prevRun?: number | null })
  | { kind: 'run'; run: number };

/** The rows with a line where a new run of the harness begins (a restart), when it had several. */
function withRuns(rows: readonly StepRow[], multi: boolean): Row[] {
  if (!multi) return [...rows];
  const out: Row[] = [];
  let last: number | null = null;
  for (const r of rows) {
    if (r.kind === 'step' || r.kind === 'group') {
      const steps = r.kind === 'step' ? [r.step] : r.steps;
      const run = steps[0]!.run;
      if (run !== null && last !== null && run !== last) out.push({ kind: 'run', run });
      for (const s of steps) if (s.run !== null) last = s.run;
    }
    out.push(r.kind === 'unplaced' ? { ...r, prevRun: last } : r);
  }
  return out;
}

interface RowProps {
  current: ReadItem | undefined;
  pick: (s: AgentStep) => void;
  session: ClosedSession;
  /** The private layer, for a test's reading; null for an agent whose record is public. */
  priv: PrivateLayer | null;
  trackName: (id: string) => string;
  seat: ShowcaseAgent['agent'];
  multiRun: boolean;
}

function RowView({ row, ...p }: RowProps & { row: Row }) {
  if (row.kind === 'run')
    return (
      <li className="ag-run" data-testid="agent-run">
        Run {row.run} of the harness begins
      </li>
    );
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
  if (row.kind === 'group') {
    const here = p.current?.kind === 'group' && p.current.key === row.key;
    const fromTranscript = row.steps.filter((s) => s.source !== 'server');
    const fromServer = row.steps.filter((s) => s.source === 'server');
    return (
      <li
        className="ag-group"
        data-testid="agent-step-group"
        data-item={row.key}
        data-current={here ? 'true' : undefined}
      >
        <button
          type="button"
          className="ag-group__head"
          onClick={() => p.pick(row.steps[0]!)}
          aria-current={here ? 'step' : undefined}
        >
          Order not known
          <span className="ag-quiet">
            {' '}
            these {row.steps.length} came between the same two matched calls; the server and the
            transcript do not say in which order
          </span>
        </button>
        {[
          { label: 'In the transcript', steps: fromTranscript },
          { label: 'In the server’s log only', steps: fromServer },
        ]
          .filter((g) => g.steps.length)
          .map((g) => (
            <div key={g.label} className="ag-group__part">
              <p className="ag-group__label">{g.label}</p>
              <ol className="ag-list">
                {g.steps.map((s) => (
                  <StepView key={s.i} step={s} {...p} inGroup />
                ))}
              </ol>
            </div>
          ))}
      </li>
    );
  }
  const reasons = unplacedReasons(row.steps);
  // Where a new run of the harness begins among them, after the run of the last placed step.
  const begins = new Set<number>();
  let last: number | null = row.prevRun ?? null;
  for (const s of row.steps) {
    if (p.multiRun && s.run !== null && last !== null && s.run !== last) begins.add(s.i);
    if (s.run !== null) last = s.run;
  }
  return (
    <li className="ag-group ag-group--unplaced" data-testid="agent-unplaced">
      <p className="ag-group__head ag-group__head--static">
        Not placed on the build
        <span className="ag-quiet">
          {' '}
          kept in the harness’s order with no build time or turn: {reasons.join('; ')}
        </span>
      </p>
      <ol className="ag-list">
        {row.steps.flatMap((s) => [
          ...(begins.has(s.i)
            ? [
                <li key={`run${s.i}`} className="ag-run" data-testid="agent-run">
                  Run {s.run} of the harness begins
                </li>,
              ]
            : []),
          <StepView key={s.i} step={s} {...p} />,
        ])}
      </ol>
    </li>
  );
}

function StepView({
  step: s,
  current,
  pick,
  session,
  priv,
  trackName,
  multiRun,
  inGroup = false,
}: RowProps & { step: AgentStep; inGroup?: boolean }) {
  const isText = s.kind !== 'call' && s.kind !== 'outside_call';
  const here =
    !inGroup && current !== undefined && current.kind !== 'group' && current.steps[0]!.i === s.i;
  const src = sourceLabel(s);
  const refused = s.kind === 'call' && s.ok === false;
  const at = atText(s);
  const back = returnedLabel(s, session.turns);
  const result = resultLine(s);
  const meta = [
    src,
    at,
    back,
    multiRun && s.run !== null ? `run ${s.run}` : null,
    !s.placed ? 'No build time' : null,
  ].filter((x): x is string => !!x);
  return (
    <li
      className="ag-step"
      data-step={s.i}
      data-item={inGroup ? undefined : s.placed ? `s${s.i}` : `u${s.i}`}
      data-kind={s.kind}
      data-current={here ? 'true' : undefined}
      data-refused={refused ? 'true' : undefined}
      data-testid="agent-step"
    >
      <button
        type="button"
        className="ag-step__main"
        onClick={() => pick(s)}
        aria-current={here ? 'step' : undefined}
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
        {result ? (
          <p className="ag-result" data-testid="agent-result">
            {result}
          </p>
        ) : null}
        {isText ? (
          <TextBody s={s} />
        ) : (
          <CallBody s={s} session={session} priv={priv} trackName={trackName} />
        )}
        {meta.length ? (
          <p className="ag-step__meta" data-testid="agent-step-meta">
            {meta.map((m) => (
              <span key={m} data-returned={m === back ? 'true' : undefined}>
                {m}
              </span>
            ))}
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
  /** The private layer, for a test's reading; null for an agent whose record is public. */
  priv: PrivateLayer | null;
  trackName: (id: string) => string;
}) {
  const line = s.dropped?.includes('args') ? '' : argsLine(s.args);
  const test = s.test !== undefined ? session.tests.find((t) => t.test === s.test) : undefined;
  const truth = s.test !== undefined ? priv?.tests.get(s.test) : undefined;
  return (
    <>
      {test && truth ? (
        <p className="ag-result" data-testid="agent-reading">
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
      {line ? <p className="ag-args">{line}</p> : null}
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
      <summary className="ag-details__summary" data-testid="agent-details">
        {hasResult ? 'Arguments and result' : 'Arguments'}
        {s.result_cut && s.result_bytes !== undefined ? (
          <span className="ag-quiet">, result cut, original {bytesText(s.result_bytes)}</span>
        ) : s.result_bytes !== undefined ? (
          <span className="ag-quiet">, result {bytesText(s.result_bytes)}</span>
        ) : null}
        {dropped.includes('result') ? <span className="ag-quiet">, result dropped</span> : null}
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
  guessHref,
}: {
  name: string;
  seat: TeamRole | null;
  record: BuildRecord;
  ctx: AgentContext;
  /** Where the reader makes the guess that opens the record; without it the guess is beside this. */
  guessHref?: string;
}) {
  const items = useMemo(() => (seat ? publicItems(record, seat) : []), [record, seat]);
  const sealed = seat
    ? `${name}’s calls, messages, reasoning summaries and figures open with your guess. Until then, what the team saw of it.`
    : `${name} took part. What it read and wrote, and its figures, open with your guess.`;
  return (
    <div className="ag-steps" data-testid="agent-public">
      {guessHref ? (
        <p className="ag-note ag-note--lead" data-testid="agent-sealed">
          {sealed}{' '}
          <a className="ag-note__link" href={guessHref} data-testid="agent-guess">
            Make your guess
          </a>
        </p>
      ) : (
        <p
          className="ag-note ag-note--sealed"
          data-testid="agent-sealed"
          tabIndex={0}
          aria-label={sealed}
          {...tip(sealed, { delay: 'quick' })}
        >
          <LockSimple aria-hidden="true" />
          {seat ? 'Public record' : 'Took part'}
        </p>
      )}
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
