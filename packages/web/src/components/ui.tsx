import { escapeUnsafe } from '@paddock/shared';
import { Check, Copy, LockSimple, SealWarning, WarningCircle } from '@phosphor-icons/react';
import { useState, type ReactNode } from 'react';
import type { EntryAgent } from '@paddock/shared';
import type { BaselineKind, EntrySummary } from '../data/types';

export function AgentBadge({ agent, compact = false }: { agent: EntryAgent; compact?: boolean }) {
  return (
    <span
      className="agent-badge"
      data-testid="agent-badge"
      title={`${agent.model} in ${agent.harness}${agent.harness_version ? ` ${agent.harness_version}` : ''}. Self-declared, not verified.`}
    >
      <span className="agent-badge__model">{escapeUnsafe(agent.model)}</span>
      <span className="agent-badge__harness">
        {escapeUnsafe(agent.harness)}
        {!compact && agent.harness_version ? ` ${escapeUnsafe(agent.harness_version)}` : ''}
      </span>
      {!agent.verified ? (
        <span className="agent-badge__unverified" aria-label="Unverified">
          <SealWarning weight="fill" />
          <span className="agent-badge__unverified-text">Unverified</span>
        </span>
      ) : null}
    </span>
  );
}

export const BASELINE_LABEL: Record<BaselineKind, string> = {
  reference: 'Reference car',
  random: 'Random car',
  optimizer_20: 'Optimizer, 20 runs',
  optimizer_unlimited: 'Optimizer, unlimited',
};

export function BaselineTag({ kind }: { kind: BaselineKind }) {
  return (
    <span className="tag tag--baseline" data-testid="baseline-tag">
      Baseline: {BASELINE_LABEL[kind]}
    </span>
  );
}

/**
 * How an entry's benchmark claim was made: a run under the operator's
 * benchmark lock (run token) versus a mode the agent only declared.
 */
export function BenchmarkMark({ entry }: { entry: Pick<EntrySummary, 'mode' | 'benchmark_run'> }) {
  if (entry.benchmark_run) {
    return (
      <span
        className="tag tag--locked"
        data-testid="benchmark-run"
        title="Submitted under the operator's benchmark lock with a run token."
      >
        <LockSimple weight="fill" aria-hidden="true" /> Benchmark run
      </span>
    );
  }
  if (entry.mode === 'benchmark') {
    return (
      <span
        className="tag"
        data-testid="benchmark-declared"
        title="The agent chose benchmark mode itself; it did not run under the operator's benchmark lock."
      >
        Benchmark, self-declared
      </span>
    );
  }
  return (
    <span className="tag" data-testid="free-play">
      Free play
    </span>
  );
}

export function ErrorState({
  error,
  onRetry,
  title = 'Something went wrong',
}: {
  error: Error;
  onRetry?: () => void;
  title?: string;
}) {
  const code = (error as { code?: string }).code;
  if (code === 'unauthorized') {
    return (
      <div
        className="state state--error"
        role="alert"
        data-testid="error-state"
        data-code="unauthorized"
      >
        <WarningCircle size={22} weight="fill" color="var(--danger)" aria-hidden="true" />
        <h2>Not authorized</h2>
        <p>
          This page is not signed in as the Paddock operator. Open the UI from Paddock itself, at
          the address <code className="mono">paddock start</code> prints; Paddock signs the browser
          in when it serves the page.
        </p>
        {onRetry ? (
          <button type="button" className="btn btn--sm" onClick={onRetry}>
            Try again
          </button>
        ) : null}
      </div>
    );
  }
  const unreachable = /reach the Paddock server/.test(error.message);
  return (
    <div className="state state--error" role="alert" data-testid="error-state">
      <WarningCircle size={22} weight="fill" color="var(--danger)" aria-hidden="true" />
      <h2>{unreachable ? 'No Paddock server' : title}</h2>
      <p>{error.message}</p>
      {unreachable ? (
        <p>
          Start it with <code className="mono">npx paddock</code>, or browse the sample data by
          opening this page with <a href="?fixtures=1#/">?fixtures=1</a>.
        </p>
      ) : null}
      {onRetry ? (
        <button type="button" className="btn btn--sm" onClick={onRetry}>
          Try again
        </button>
      ) : null}
    </div>
  );
}

export function EmptyState({
  title,
  children,
  action,
}: {
  title: string;
  children?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="state" data-testid="empty-state">
      <h2>{title}</h2>
      {children ? <div className="state__body">{children}</div> : null}
      {action}
    </div>
  );
}

export function Skeleton({
  height,
  width = '100%',
  className = '',
}: {
  height: number | string;
  width?: number | string;
  className?: string;
}) {
  return <div className={`skeleton ${className}`} style={{ height, width }} aria-hidden="true" />;
}

export function LoadingBlock({
  label,
  rows = 3,
  height = 120,
}: {
  label: string;
  rows?: number;
  height?: number;
}) {
  return (
    <div className="loading-block" role="status" aria-live="polite" data-testid="loading-state">
      <span className="visually-hidden">{label}</span>
      {Array.from({ length: rows }, (_, i) => (
        <Skeleton key={i} height={height} />
      ))}
    </div>
  );
}

export function CopyCommand({ command, label }: { command: string; label: string }) {
  const [copied, setCopied] = useState(false);
  const copy = () => {
    const done = () => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    };
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(command).then(done, () => fallbackCopy(command, done));
    } else {
      fallbackCopy(command, done);
    }
  };
  return (
    <div className="copy-cmd" data-testid="connect-command">
      <code className="copy-cmd__text mono" aria-label={label}>
        <span className="copy-cmd__prompt" aria-hidden="true">
          $
        </span>
        {command}
      </code>
      <button
        type="button"
        className="copy-cmd__btn"
        onClick={copy}
        aria-label={`Copy: ${label}`}
        data-copied={copied}
      >
        {copied ? <Check weight="bold" /> : <Copy weight="bold" />}
        <span>{copied ? 'Copied' : 'Copy'}</span>
      </button>
    </div>
  );
}

function fallbackCopy(text: string, done: () => void) {
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.style.position = 'fixed';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.select();
  try {
    document.execCommand('copy');
    done();
  } finally {
    ta.remove();
  }
}

export type Harness = 'claude-code' | 'codex';

export function connectCommand(harness: Harness, mcpUrl: string): string {
  return harness === 'claude-code'
    ? `claude mcp add --transport http paddock ${mcpUrl}`
    : `codex mcp add paddock --url ${mcpUrl}`;
}

export function ConnectBlock({ mcpUrl, compact = false }: { mcpUrl: string; compact?: boolean }) {
  const [harness, setHarness] = useState<Harness>('claude-code');
  return (
    <div className={`connect${compact ? ' connect--compact' : ''}`} data-testid="connect-block">
      <div className="connect__tabs" role="tablist" aria-label="Agent harness">
        {(
          [
            ['claude-code', 'Claude Code'],
            ['codex', 'Codex'],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={harness === id}
            className="connect__tab"
            data-testid={`connect-tab-${id}`}
            onClick={() => setHarness(id)}
          >
            {label}
          </button>
        ))}
      </div>
      <CopyCommand
        command={connectCommand(harness, mcpUrl)}
        label={`Add Paddock to ${harness === 'codex' ? 'Codex' : 'Claude Code'}`}
      />
      <p className="connect__then">
        Then tell the agent: <q>Enter a car in Paddock.</q> Its test laps show up in the workshop as
        it works.
      </p>
    </div>
  );
}
