/**
 * A lab agent's steps (SPEC "The driver lab", The record): every call in order with its arguments
 * and its result as the agent received it, and the reasoning summary, message or plan before it, as
 * the agent view shows a team agent's (src/showcase/agent/AgentSteps.tsx, the same rows and marks).
 * A lab has no build clock, so a step's place is its order; Previous and Next move the reader's
 * position, which the hash keeps (`?step=`).
 */
import { useEffect, useRef } from 'react';
import { CaretLeft, CaretRight } from '@phosphor-icons/react';
import { argsLine, bytesText, prettyJson } from '../showcase/agent/steps';
import { labHref } from './route';
import { clockUtc, count, int } from './text';
import type { LabDoc, LabStep } from './types';

const KIND: Record<LabStep['kind'], string> = {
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

/** A lab call's result in a line, where the tool's result says something a reader wants at a glance. */
export function labResultLine(s: LabStep): string | null {
  if (s.kind !== 'call' || s.ok === false || s.result_cut) return null;
  const r = obj(s.result);
  if (!r) return null;
  switch (s.tool) {
    case 'join_lab':
      return typeof r.budget_laps === 'number'
        ? `Joined: ${int(r.budget_laps)} laps${typeof r.practices === 'number' ? `, ${r.practices} practices` : ''}`
        : 'Joined';
    case 'train':
      return typeof r.job_id === 'string'
        ? `Started ${r.job_id.replace('job_', 'job ')}${typeof r.budget_left_laps === 'number' ? `; ${int(r.budget_left_laps)} laps left` : ''}`
        : null;
    case 'job_status':
      return typeof r.state === 'string'
        ? `${r.state[0]!.toUpperCase()}${r.state.slice(1)}${typeof r.iteration === 'number' ? `, iteration ${r.iteration}${typeof r.of === 'number' ? ` of ${r.of}` : ''}` : ''}`
        : null;
    case 'practice': {
      const n = obj(r.network);
      const st = obj(r.standard);
      if (!n || !st) return null;
      const t = (x: Obj) =>
        typeof x.total_time_s === 'number' ? `${x.total_time_s.toFixed(2)} s` : 'no time';
      return `Network ${t(n)}, standard driver ${t(st)}`;
    }
    case 'submit':
      return typeof r.submitted === 'string'
        ? `Submitted ${r.submitted.replace('job_', 'job ')}; the lab closed`
        : null;
    default:
      return null;
  }
}

export function LabSteps({
  doc,
  step,
  go,
}: {
  doc: LabDoc;
  step: number | undefined;
  go: (step: number) => void;
}) {
  const steps = doc.steps;
  const current = step !== undefined ? Math.min(Math.max(1, step), steps.length) : null;
  const list = useRef<HTMLOListElement>(null);
  useEffect(() => {
    if (current === null) return;
    const el = list.current?.querySelector<HTMLElement>(`[data-step="${current}"]`);
    el?.scrollIntoView?.({ block: 'nearest' });
  }, [current]);
  const move = (dir: -1 | 1) => {
    const next = Math.min(steps.length, Math.max(1, (current ?? 0) + dir));
    go(next);
    requestAnimationFrame(() =>
      list.current
        ?.querySelector<HTMLElement>(`[data-step="${next}"] .ag-step__main`)
        ?.focus({ preventScroll: true }),
    );
  };
  const calls = steps.filter((s) => s.kind === 'call').length;
  return (
    <div className="ls-wrap ag-steps" data-testid="lab-steps" data-lab={doc.lab_id}>
      <div className="ag-steps__bar">
        <p className="ag-pos" aria-live="polite" data-testid="lab-steps-position">
          <span className="ag-pos__step">
            {current !== null ? `Step ${current} of ${steps.length}` : count(steps.length, 'step')}
          </span>
          <span className="ag-pos__ctx">
            {count(calls, 'call')}, {steps.length - calls} from the transcript
            {doc.transcript ? '' : '; no transcript imported'}
          </span>
        </p>
        <span className="ag-steps__nav">
          <button
            type="button"
            className="icon-btn icon-btn--ghost ag-nav"
            onClick={() => move(-1)}
            disabled={current !== null && current <= 1}
            aria-label="Previous step"
            data-testid="lab-step-prev"
          >
            <CaretLeft aria-hidden="true" />
          </button>
          <button
            type="button"
            className="icon-btn icon-btn--ghost ag-nav"
            onClick={() => move(1)}
            disabled={current !== null && current >= steps.length}
            aria-label="Next step"
            data-testid="lab-step-next"
          >
            <CaretRight aria-hidden="true" />
          </button>
        </span>
      </div>
      {steps.length === 0 ? (
        <p className="ag-note">No steps: this agent made no call the server logged.</p>
      ) : null}
      <ol className="ag-list ls-list" ref={list}>
        {steps.map((s) => (
          <StepRow key={s.i} s={s} here={s.i === current} lab={doc.lab_id} />
        ))}
      </ol>
    </div>
  );
}

function StepRow({ s, here, lab }: { s: LabStep; here: boolean; lab: string }) {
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
                    <p className="ag-body__label">Result, as the agent received it</p>
                    <pre className="ag-json">{prettyJson(s.result)}</pre>
                  </div>
                ) : null}
              </details>
            ) : null}
          </>
        )}
        <p className="ag-step__meta">
          {s.source === 'server' ? <span>In the server log only</span> : null}
          {s.source === 'transcript' && s.kind === 'call' ? (
            <span>In the transcript only</span>
          ) : null}
          {s.at ? <span>{clockUtc(s.at)}</span> : null}
        </p>
      </div>
    </li>
  );
}
