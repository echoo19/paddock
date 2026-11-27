import { escapeUnsafe } from '@paddock/shared';
import { PRODUCT_NAME } from '../lib/brand';
import {
  Archive,
  Check,
  CheckCircle,
  Copy,
  LockSimple,
  SealQuestion,
  Warning,
  WarningOctagon,
  XCircle,
  type Icon,
} from '@phosphor-icons/react';
import { useState, type ReactNode } from 'react';
import type { EntryAgent } from '@paddock/shared';
import type { BaselineKind, EntrySummary } from '../data/types';

/**
 * Who built an entry, as quiet typography in the identity line: the model,
 * the harness, and the unverified mark (its name is its accessible name and
 * tooltip). DESIGN.md section 3, "Identity line".
 */
export function AgentBadge({ agent, compact = false }: { agent: EntryAgent; compact?: boolean }) {
  const version = agent.harness_version ? ` ${agent.harness_version}` : '';
  return (
    <span
      className="ident"
      data-testid="agent-badge"
      title={`${agent.model} in ${agent.harness}${version}. ${agent.verified ? 'Verified.' : 'Self-declared, not verified.'}`}
    >
      <span className="ident__model">{escapeUnsafe(agent.model)}</span>
      <span className="ident__harness">
        {escapeUnsafe(agent.harness)}
        {!compact && agent.harness_version ? ` ${escapeUnsafe(agent.harness_version)}` : ''}
      </span>
      {!agent.verified ? <Mark icon={SealQuestion} label="Unverified" /> : null}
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
    <span className="ident" data-testid="baseline-tag">
      <span className="ident__harness">Baseline</span>
      <span className="ident__model">{BASELINE_LABEL[kind]}</span>
    </span>
  );
}

/**
 * How an entry's study claim was made: a run under the operator's benchmark
 * lock (run token) versus a mode the agent only declared. Study is the mode
 * earlier drafts called benchmark; stored entries still say "benchmark".
 */
export function BenchmarkMark({ entry }: { entry: Pick<EntrySummary, 'mode' | 'verification'> }) {
  if (entry.verification === 'operator_locked') {
    return (
      <span
        className="ident__mode"
        data-testid="benchmark-run"
        title="Submitted under the operator's benchmark lock with a run token."
      >
        <LockSimple aria-hidden="true" /> Study run
      </span>
    );
  }
  if (entry.mode === 'study') {
    return (
      <span
        className="ident__mode"
        data-testid="benchmark-declared"
        title="The agent chose study mode itself; it did not run under the operator's benchmark lock."
      >
        Study, declared
      </span>
    );
  }
  return (
    <span className="ident__mode" data-testid="free-play">
      Free play
    </span>
  );
}

export function ArchivedMark() {
  return (
    <span className="ident__mode">
      <Archive aria-hidden="true" /> Archived
    </span>
  );
}

/** A glyph whose meaning is its accessible name and tooltip. */
export function Mark({
  icon: Glyph,
  label,
  tone,
  title,
}: {
  icon: Icon;
  label: string;
  tone?: 'danger' | 'caution' | 'muted';
  title?: string;
}) {
  return (
    <span
      className={`mark${tone ? ` mark--${tone}` : ''}`}
      role="img"
      aria-label={label}
      title={title ?? label}
    >
      <Glyph aria-hidden="true" />
    </span>
  );
}

export type Status = 'live' | 'done' | 'caution' | 'failed';

/** One shape per state: a solid accent dot for live, a check, a triangle, an x. */
export function StatusMark({
  status,
  label,
  showLabel = false,
  title,
}: {
  status: Status;
  label: string;
  showLabel?: boolean;
  title?: string;
}) {
  const glyph =
    status === 'live' ? (
      <span className="status__dot" aria-hidden="true" />
    ) : status === 'done' ? (
      <CheckCircle aria-hidden="true" />
    ) : status === 'caution' ? (
      <Warning aria-hidden="true" />
    ) : (
      <XCircle aria-hidden="true" />
    );
  return (
    <span
      className={`status status--${status}`}
      role={showLabel ? undefined : 'img'}
      aria-label={showLabel ? undefined : label}
      title={title ?? label}
    >
      {glyph}
      {showLabel ? <span className="status__label">{label}</span> : null}
    </span>
  );
}

export function ErrorState({
  error,
  onRetry,
  title = 'Something failed',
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
        <WarningOctagon className="state__glyph" aria-hidden="true" />
        <h2 className="state__title">Not signed in</h2>
        <p className="state__detail">
          Open {PRODUCT_NAME} at the address <code className="mono">paddock start</code> prints.
        </p>
        {onRetry ? (
          <button type="button" className="btn btn--sm" onClick={onRetry}>
            Retry
          </button>
        ) : null}
      </div>
    );
  }
  const unreachable = /reach the Paddock server/.test(error.message);
  return (
    <div className="state state--error" role="alert" data-testid="error-state">
      <WarningOctagon className="state__glyph" aria-hidden="true" />
      <h2 className="state__title">{unreachable ? `No ${PRODUCT_NAME} server` : title}</h2>
      <p className="state__detail">{error.message}</p>
      {unreachable ? (
        <p className="state__detail">
          Start it with <code className="mono">npx paddock</code>, or{' '}
          <a href="?fixtures=1#/">open the sample data</a>
        </p>
      ) : null}
      {onRetry ? (
        <button type="button" className="btn btn--sm" onClick={onRetry}>
          Retry
        </button>
      ) : null}
    </div>
  );
}

/** A glyph, a title of at most five words, and at most one action. */
export function EmptyState({
  title,
  icon: Glyph,
  children,
  action,
}: {
  title: string;
  icon?: Icon;
  children?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="state" data-testid="empty-state">
      {Glyph ? <Glyph className="state__glyph" aria-hidden="true" /> : null}
      <h2 className="state__title">{title}</h2>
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

/** Static blocks shaped like what is coming; the label is for assistive tech only. */
export function LoadingBlock({
  label,
  rows = 3,
  height = 120,
  columns = 1,
  shape,
}: {
  label: string;
  rows?: number;
  height?: number;
  columns?: number;
  /** Draw each block as a garage card: the bay, then the body. */
  shape?: 'cards';
}) {
  return (
    <div
      className={`loading-block${shape ? ` loading-block--${shape}` : ''}`}
      role="status"
      aria-live="polite"
      data-testid="loading-state"
      style={{ ['--cols' as string]: String(columns) }}
    >
      <span className="visually-hidden">{label}</span>
      {Array.from({ length: rows * columns }, (_, i) => (
        <Skeleton key={i} height={height} />
      ))}
    </div>
  );
}

export function CopyCommand({
  command,
  label,
  testId = 'connect-command',
}: {
  command: string;
  label: string;
  testId?: string;
}) {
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
    <div className="cmd" data-testid={testId} data-command={command}>
      <code className="cmd__text mono" aria-label={label}>
        <span className="cmd__prompt" aria-hidden="true">
          $
        </span>
        {escapeUnsafe(command)}
      </code>
      <button
        type="button"
        className="cmd__copy"
        onClick={copy}
        aria-label={`Copy: ${label}`}
        data-copied={copied}
      >
        {copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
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
