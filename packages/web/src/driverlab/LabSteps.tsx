/**
 * A lab agent's steps (SPEC "The driver lab", The record) in the popup player over its dashboard,
 * as the showcase opens a build's replay: the session's timeline big on the left (the laps charged,
 * the jobs, the practices, the submission) with the current step under it in full, and every step
 * as the activity list beside it, all on one clock that runs from the join to the close. Picking a
 * step moves the clock there; Left and Right step back and on, and the hash keeps the step
 * (`?step=`). Every call is there with its arguments and its result as the agent received it, and
 * the reasoning summary, message or plan before it.
 */
import { useEffect, useMemo, useRef, type ReactNode } from 'react';
import { useSize } from '../dash/frame';
import { useLatest } from '../data/hooks';
import { ChatText, Lightbulb, ListChecks, Warning } from '@phosphor-icons/react';
import type { Icon } from '@phosphor-icons/react';
import { ActivityList, type ActivityItem } from '../dash/ActivityList';
import { PopupPlayer, type PlayerClock, type TimelineMark } from '../dash/PopupPlayer';
import { argsLine, bytesText, prettyJson } from '../showcase/agent/steps';
import type { LabJob, ShowcaseAgentStep, ShowcaseLabEntry } from './data';
import { secondsAt, Session, sessionClock, sessionSpan } from './Session';
import { clockUtc, int } from './text';

type Lab = NonNullable<ShowcaseLabEntry['lab']>;

const KIND: Record<ShowcaseAgentStep['kind'], string> = {
  call: 'Call',
  outside_call: 'Other tool',
  message: 'Message',
  reasoning: 'Reasoning',
  plan: 'Plan',
  harness_error: 'Harness error',
  merged_text: 'Text',
};

const GLYPH: Partial<Record<ShowcaseAgentStep['kind'], Icon>> = {
  message: ChatText,
  reasoning: Lightbulb,
  plan: ListChecks,
  harness_error: Warning,
};

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj | null =>
  typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Obj) : null;
const jobWord = (id: unknown) => (typeof id === 'string' ? id.replace('job_', 'job ') : 'a job');
const cap = (s: string) => `${s[0]!.toUpperCase()}${s.slice(1)}`;

/** A lab call's result in a line, where the tool's result says something a reader wants at a glance. */
export function labResultLine(s: ShowcaseAgentStep): string | null {
  if (s.kind !== 'call' || s.ok === false || s.result_cut) return null;
  const r = obj(s.result);
  if (!r) return null;
  const budget = obj(r.budget);
  switch (s.tool) {
    case 'join_lab':
      return budget && typeof budget.laps === 'number'
        ? `Joined: ${int(budget.laps)} training laps`
        : 'Joined';
    case 'train':
      return typeof r.job_id === 'string'
        ? `Started ${jobWord(r.job_id)}${typeof r.laps_charged === 'number' ? `, ${int(r.laps_charged)} laps charged` : ''}${budget && typeof budget.left === 'number' ? `; ${int(budget.left)} left` : ''}`
        : null;
    case 'job_status': {
      const job = obj(r.job);
      if (!job || typeof job.state !== 'string') return null;
      const done = typeof job.iterations_done === 'number' ? job.iterations_done : null;
      const of = typeof job.of === 'number' ? job.of : null;
      return `${cap(jobWord(job.job_id))} ${job.state}${done !== null && of !== null ? `, iteration ${done} of ${of}` : ''}`;
    }
    case 'practice': {
      const n = obj(r.network);
      const st = obj(r.standard);
      if (!n || !st) return null;
      const t = (x: Obj) =>
        x.status === 'finished' && typeof x.total_time_s === 'number'
          ? `${x.total_time_s.toFixed(2)} s`
          : 'retired';
      return `${typeof r.kind === 'string' ? cap(r.kind) : 'Practice'}: network ${t(n)}, standard driver ${t(st)}`;
    }
    case 'submit':
      return r.submitted === true ? `Submitted ${jobWord(r.job_id)}; the lab closed` : null;
    default:
      return null;
  }
}

/**
 * Each step's moment on the session's clock, in seconds from the join: its own time where it has
 * one, else the step before's; always a little after the step before, so every step has a moment
 * of its own to stand at.
 */
export function stepTimes(lab: Lab, steps: readonly ShowcaseAgentStep[]): number[] {
  const out: number[] = [];
  let prev = 0;
  for (const s of steps) {
    const at = s.at ? secondsAt(lab, s.at) : NaN;
    const t = Math.max(Number.isFinite(at) ? at : prev, out.length ? prev + 1e-3 : 0);
    out.push(Math.max(0, t));
    prev = out[out.length - 1]!;
  }
  return out;
}

/** The index of the step the clock is at: the last at or before it; -1 before the first. */
export function stepAt(times: readonly number[], t: number): number {
  let i = -1;
  for (let k = 0; k < times.length; k++) if (times[k]! <= t + 1e-6) i = k;
  return i;
}

function itemOf(s: ShowcaseAgentStep, t: number, clk: (s: number) => string): ActivityItem {
  const isCall = s.kind === 'call' || s.kind === 'outside_call';
  const refused = s.kind === 'call' && s.ok === false;
  const line = isCall
    ? (labResultLine(s) ??
      (refused && s.error ? `Refused: ${s.error.code}` : argsLine(s.args) || (s.tool ?? '')))
    : (s.text ?? '');
  const glyph = GLYPH[s.kind];
  return {
    id: String(s.i),
    time: clk(t),
    who: { label: isCall ? (s.tool ?? KIND[s.kind]) : KIND[s.kind] },
    ...(glyph ? { icon: glyph } : {}),
    text: line,
    ...(refused || s.kind === 'harness_error' ? { tone: 'danger' as const } : {}),
    attrs: {
      'data-testid': 'lab-step',
      'data-step': String(s.i),
      'data-kind': s.kind,
      'data-refused': refused ? 'true' : undefined,
    },
  };
}

/** The current step in full, under the timeline. */
function StepCard({
  s,
  t,
  clk,
}: {
  s: ShowcaseAgentStep | null;
  t: number | null;
  clk: (s: number) => string;
}) {
  if (!s) return <div className="lsp-card lsp-card--none" aria-hidden="true" />;
  const isCall = s.kind === 'call' || s.kind === 'outside_call';
  const result = labResultLine(s);
  return (
    <article className="lsp-card" data-testid="lab-step-card" data-step={s.i} aria-live="polite">
      <header className="lsp-card__head">
        <span className="lsp-card__n">{s.i}</span>
        <span className="lsp-card__kind">{isCall ? (s.tool ?? KIND[s.kind]) : KIND[s.kind]}</span>
        {s.kind === 'call' && s.ok !== undefined ? (
          <span className="lsp-card__ok" data-ok={s.ok ? 'true' : 'false'}>
            {s.ok ? 'Accepted' : 'Refused'}
          </span>
        ) : null}
        <span className="lsp-card__t">
          {t !== null ? clk(t) : ''}
          {s.at ? <span className="lsp-card__utc">{clockUtc(s.at)}</span> : null}
        </span>
      </header>
      {result ? <p className="lsp-card__result">{result}</p> : null}
      {s.error ? (
        <p className="lsp-card__refusal" data-testid="lab-step-refusal">
          <span className="lsp-card__code">{s.error.code}</span> {s.error.message}
        </p>
      ) : null}
      {!isCall && s.text ? (
        <p className="lsp-card__text" data-kind={s.kind}>
          {s.text}
        </p>
      ) : null}
      {isCall && (s.args !== undefined || s.result !== undefined) ? (
        <div className="lsp-card__json">
          {s.args !== undefined ? (
            <div className="lsp-json">
              <span className="lsp-json__k">Arguments</span>
              <pre>{prettyJson(s.args)}</pre>
            </div>
          ) : null}
          {s.result !== undefined ? (
            <div className="lsp-json">
              <span className="lsp-json__k">
                {s.result_cut ? 'Result, summary' : 'Result'}
                {s.result_bytes !== undefined ? (
                  <span className="lsp-json__b">{bytesText(s.result_bytes)}</span>
                ) : null}
              </span>
              <pre>{prettyJson(s.result)}</pre>
            </div>
          ) : null}
        </div>
      ) : null}
    </article>
  );
}

/** The player's stage: the timeline at a share of what the stage has, the step under it. */
function StepsStage({
  lab,
  jobs,
  submitted,
  tone,
  t,
  card,
}: {
  lab: Lab;
  jobs: readonly LabJob[];
  submitted: string | null;
  tone: string;
  t: number;
  card: ReactNode;
}) {
  const [ref, size] = useSize<HTMLDivElement>();
  const h = Math.round(Math.min(200, Math.max(96, size.height * 0.38)));
  return (
    <div className="lsp-stage" ref={ref}>
      <div className="lsp-time">
        <Session lab={lab} jobs={jobs} submitted={submitted} tone={tone} t={t} height={h} />
      </div>
      {card}
    </div>
  );
}

const typing = (el: EventTarget | null) =>
  el instanceof HTMLElement &&
  (el.isContentEditable ||
    /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) ||
    el.getAttribute('role') === 'slider');

export function StepsPlayer({
  doc,
  lab,
  title,
  tone,
  step,
  onStep,
  onClose,
}: {
  doc: ShowcaseLabEntry;
  lab: Lab;
  /** The entry, as the player's title says it. */
  title: string;
  tone: string;
  /** The step the hash names, 1-based. */
  step: number | undefined;
  onStep: (step: number) => void;
  onClose: () => void;
}) {
  const steps = useMemo(() => doc.agent?.steps ?? [], [doc]);
  const times = useMemo(() => stepTimes(lab, steps), [lab, steps]);
  const span = sessionSpan(lab);
  const duration = Math.max((span.to - span.from) / 1000, (times.at(-1) ?? 0) + 0.5);
  const jobs = useMemo(() => doc.jobs.map((j) => j.job), [doc]);
  const submitted = lab.submission?.job_id ?? null;
  const clk = useMemo(() => sessionClock(lab), [lab]);
  const items = useMemo(() => steps.map((s, i) => itemOf(s, times[i]!, clk)), [steps, times, clk]);
  const start =
    step !== undefined && steps.length ? times[Math.min(steps.length, Math.max(1, step)) - 1]! : 0;
  const clockRef = useRef<PlayerClock | null>(null);
  const stepRef = useLatest(onStep);
  const marks: TimelineMark[] = [
    ...jobs.map((j) => ({ t: secondsAt(lab, j.started_at), label: `Job ${j.n}` })),
    ...(lab.submission ? [{ t: secondsAt(lab, lab.submission.at), label: 'Submitted' }] : []),
  ];
  const goTo = (i: number) => {
    const c = clockRef.current;
    if (!c || i < 0 || i >= times.length) return;
    c.pause();
    c.seek(times[i]!);
    stepRef.current(i + 1);
  };
  const goRef = useLatest(goTo);
  // Left and Right: the step before and after the clock's. The player owns every other key.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      if (e.metaKey || e.ctrlKey || e.altKey || typing(e.target)) return;
      if (document.querySelector('[data-layer="top"]')) return;
      const c = clockRef.current;
      if (!c) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      const i = stepAt(times, c.t);
      goRef.current(
        e.key === 'ArrowRight' ? Math.min(times.length - 1, i + 1) : Math.max(0, i - 1),
      );
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [times, goRef]);
  return (
    <PopupPlayer
      open
      onClose={onClose}
      title={title}
      meta={`${steps.length} steps${doc.agent?.transcript ? '' : ', server log'}`}
      duration={duration}
      rate={Math.max(0.05, duration / 40)}
      initialTime={start}
      autoplay={step === undefined}
      marks={marks}
      testid="lab-steps-player"
      stage={(clock) => {
        clockRef.current = clock;
        const t = clock?.t ?? 0;
        const i = stepAt(times, t);
        return (
          <StepsStage
            lab={lab}
            jobs={jobs}
            submitted={submitted}
            tone={tone}
            t={t}
            card={
              <StepCard s={i >= 0 ? steps[i]! : null} t={i >= 0 ? times[i]! : null} clk={clk} />
            }
          />
        );
      }}
      panels={[
        {
          id: 'steps',
          title: 'Steps',
          render: (t) => {
            const i = stepAt(times, t);
            return (
              <ActivityList
                items={items}
                current={i >= 0 ? String(steps[i]!.i) : null}
                onPick={(id) => goTo(steps.findIndex((s) => String(s.i) === id))}
                label="Steps"
                empty="No call was logged"
                testid="lab-steps"
              />
            );
          },
        },
      ]}
    />
  );
}
