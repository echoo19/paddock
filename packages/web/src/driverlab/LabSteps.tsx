/**
 * A lab agent's steps (SPEC "The driver lab", The record): the bundle's `agent.steps`, every call in
 * order with its arguments and its result as the agent received it, and the reasoning summary,
 * message or plan before it, as the agent view shows a team agent's
 * (src/showcase/agent/AgentSteps.tsx, the same rows and marks). A lab has no build clock, so a step's
 * place is its order; Previous and Next (the buttons, or Left and Right as in the showcase's agent
 * view) move the reader's position, which the hash keeps (`?step=`).
 */
import { useEffect, useRef } from 'react';
import { CaretLeft, CaretRight } from '@phosphor-icons/react';
import { ariaKeys, useActions, useKeys } from '../interact/actions';
import { tip } from '../interact/Tooltip';
import { argsLine, bytesText, prettyJson } from '../showcase/agent/steps';
import type { ShowcaseAgentStep, ShowcaseLabEntry } from './data';
import { labHref } from './route';
import { clockUtc, count, int } from './text';

const KIND: Record<ShowcaseAgentStep['kind'], string> = {
  call: 'Call',
  outside_call: 'Other tool',
  message: 'Message',
  reasoning: 'Reasoning summary from the provider',
  plan: 'Plan',
  harness_error: 'Harness error',
  merged_text: 'Text of unknown kind',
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

export function LabSteps({
  doc,
  lab,
  step,
  go,
}: {
  doc: ShowcaseLabEntry;
  lab: string;
  step: number | undefined;
  go: (step: number) => void;
}) {
  const steps = doc.agent?.steps ?? [];
  const current = step !== undefined ? Math.min(Math.max(1, step), steps.length) : null;
  const list = useRef<HTMLOListElement>(null);
  useEffect(() => {
    if (current === null) return;
    const el = list.current?.querySelector<HTMLElement>(`[data-step="${current}"]`);
    el?.scrollIntoView?.({ block: 'nearest' });
  }, [current]);
  const canBack = steps.length > 0 && (current === null || current > 1);
  const canOn = steps.length > 0 && (current === null || current < steps.length);
  const move = (dir: -1 | 1) => {
    if (!steps.length) return;
    const next = Math.min(steps.length, Math.max(1, (current ?? 0) + dir));
    go(next);
    requestAnimationFrame(() =>
      list.current
        ?.querySelector<HTMLElement>(`[data-step="${next}"] .ag-step__main`)
        ?.focus({ preventScroll: true }),
    );
  };
  useActions([
    {
      id: 'steps.prev',
      label: 'Previous step',
      group: 'Steps',
      keys: ['ArrowLeft'],
      enabled: canBack,
      run: () => move(-1),
      menu: false,
    },
    {
      id: 'steps.next',
      label: 'Next step',
      group: 'Steps',
      keys: ['ArrowRight'],
      enabled: canOn,
      run: () => move(1),
      menu: false,
    },
  ]);
  const keysOf = useKeys();
  const calls = steps.filter((s) => s.kind === 'call').length;
  return (
    <div className="ls-wrap ag-steps" data-testid="lab-steps" data-lab={lab}>
      <div className="ag-steps__bar">
        <p className="ag-pos" aria-live="polite" data-testid="lab-steps-position">
          <span className="ag-pos__step">
            {current !== null ? `Step ${current} of ${steps.length}` : count(steps.length, 'step')}
          </span>
          <span className="ag-pos__ctx">
            {count(calls, 'call')}
            {doc.agent?.transcript ? `, ${steps.length - calls} from the transcript` : ''}
          </span>
        </p>
        <span className="ag-steps__nav">
          <button
            type="button"
            className="icon-btn icon-btn--ghost ag-nav"
            onClick={() => move(-1)}
            disabled={!canBack}
            aria-label="Previous step"
            aria-keyshortcuts={ariaKeys(keysOf('steps.prev'))}
            data-testid="lab-step-prev"
            {...tip('Previous step', { keys: keysOf('steps.prev') })}
          >
            <CaretLeft aria-hidden="true" />
          </button>
          <button
            type="button"
            className="icon-btn icon-btn--ghost ag-nav"
            onClick={() => move(1)}
            disabled={!canOn}
            aria-label="Next step"
            aria-keyshortcuts={ariaKeys(keysOf('steps.next'))}
            data-testid="lab-step-next"
            {...tip('Next step', { keys: keysOf('steps.next') })}
          >
            <CaretRight aria-hidden="true" />
          </button>
        </span>
      </div>
      {doc.agent?.transcript === null ? (
        <p className="ag-note">No transcript was imported: these are the server’s log alone.</p>
      ) : null}
      {steps.length === 0 ? (
        <p className="ag-note">No steps: this agent made no call the server logged.</p>
      ) : null}
      <ol className="ag-list ls-list" ref={list}>
        {steps.map((s) => (
          <StepRow
            key={s.i}
            s={s}
            here={s.i === current}
            lab={lab}
            transcript={!!doc.agent?.transcript}
          />
        ))}
      </ol>
    </div>
  );
}

function StepRow({
  s,
  here,
  lab,
  transcript,
}: {
  s: ShowcaseAgentStep;
  here: boolean;
  lab: string;
  /** Whether a transcript was imported, so a call from the log alone is worth saying. */
  transcript: boolean;
}) {
  const isText = s.kind !== 'call' && s.kind !== 'outside_call';
  const refused = s.kind === 'call' && s.ok === false;
  const result = labResultLine(s);
  const line = argsLine(s.args);
  return (
    <li
      className="ag-step"
      data-step={s.i}
      data-kind={s.kind}
      data-current={here ? 'true' : undefined}
      data-refused={refused ? 'true' : undefined}
      data-testid="lab-step"
    >
      <a
        className="ag-step__main"
        href={labHref({ view: 'steps', lab, step: s.i })}
        aria-current={here ? 'step' : undefined}
      >
        <span className="ag-step__n">{s.i}</span>
        <span className="ag-step__kind" data-kind={s.kind}>
          {isText ? KIND[s.kind] : <span className="ag-step__tool">{s.tool ?? 'unnamed'}</span>}
        </span>
        {s.kind === 'call' && s.ok !== undefined ? (
          <span className="ag-step__outcome" data-ok={s.ok ? 'true' : 'false'}>
            {s.ok ? 'Accepted' : 'Refused'}
          </span>
        ) : null}
      </a>
      <div className="ag-step__body">
        {result ? (
          <p className="ag-result" data-testid="lab-step-result">
            {result}
          </p>
        ) : null}
        {isText ? (
          <p className="ag-text" data-kind={s.kind}>
            {s.text}
          </p>
        ) : (
          <>
            {s.error ? (
              <p className="ag-refusal" data-testid="lab-step-refusal">
                <span className="ag-refusal__code">{s.error.code}</span> {s.error.message}
              </p>
            ) : null}
            {line ? <p className="ag-args">{line}</p> : null}
            {s.args !== undefined || s.result !== undefined ? (
              <details className="ag-details">
                <summary className="ag-details__summary">
                  {s.result !== undefined ? 'Arguments and result' : 'Arguments'}
                  {s.result_bytes !== undefined ? (
                    <span className="ag-quiet">, result {bytesText(s.result_bytes)}</span>
                  ) : null}
                </summary>
                {s.args !== undefined ? (
                  <div className="ag-body">
                    <p className="ag-body__label">Arguments</p>
                    <pre className="ag-json">{prettyJson(s.args)}</pre>
                  </div>
                ) : null}
                {s.result !== undefined ? (
                  <div className="ag-body">
                    <p className="ag-body__label">
                      {s.result_cut
                        ? 'Result, too long to keep: its summary'
                        : 'Result, as the agent received it'}
                    </p>
                    <pre className="ag-json">{prettyJson(s.result)}</pre>
                  </div>
                ) : null}
              </details>
            ) : null}
          </>
        )}
        <p className="ag-step__meta">
          {transcript && s.source === 'server' && s.kind === 'call' ? (
            <span>In the server log only</span>
          ) : null}
          {s.source === 'transcript' && s.kind === 'call' ? (
            <span>In the transcript only</span>
          ) : null}
          {s.at ? <span>{clockUtc(s.at)}</span> : null}
        </p>
      </div>
    </li>
  );
}
