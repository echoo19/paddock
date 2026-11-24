import { escapeUnsafe } from '@paddock/shared';
import { Key, Plus } from '@phosphor-icons/react';
import { useState } from 'react';
import { useData, useResource } from '../data/hooks';
import type { AgentKeySummary } from '../data/types';
import { formatDateTime } from '../lib/format';
import { CopyCommand, EmptyState, ErrorState, Skeleton } from './ui';

/**
 * Agent keys, for a server reachable beyond loopback (docs/SELF_HOSTING.md,
 * "Agents connecting remotely"). Lives in the connect block, because a key is
 * the first step of connecting an agent there: no settings area for one thing.
 *
 * A new key is shown once, as the line that sets it, with a copy control.
 * Revoking asks inline, the same way removing a car does.
 */
export function AgentKeys({ envVar }: { envVar: string }) {
  const ds = useData();
  const [open, setOpen] = useState(false);
  const keys = useResource((d) => d.listAgentKeys(), []);
  const [label, setLabel] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<{ key: string; label?: string } | null>(null);
  const active = keys.status === 'ok' ? keys.data.filter((k) => k.revoked_at === null) : [];

  const create = async () => {
    setBusy(true);
    setError(null);
    try {
      const trimmed = label.trim();
      const r = await ds.createAgentKey(trimmed || undefined);
      setCreated({ key: r.agent_key, ...(r.key.label ? { label: r.key.label } : {}) });
      setLabel('');
      keys.reload();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="keys" data-testid="agent-keys" aria-label="Agent keys">
      <div className="keys__head">
        <Key className="keys__glyph" aria-hidden="true" />
        <span className="keys__title">Agent keys</span>
        {keys.status === 'ok' ? (
          <span className="facts">
            <span>
              <b>{active.length}</b> active
            </span>
          </span>
        ) : null}
        <button
          type="button"
          className="btn btn--sm btn--ghost keys__toggle"
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
          data-testid="agent-keys-toggle"
        >
          {open ? 'Hide' : 'Manage'}
        </button>
      </div>
      {open ? (
        <div className="keys__body">
          <form
            className="keys__create"
            onSubmit={(e) => {
              e.preventDefault();
              void create();
            }}
          >
            <label className="field">
              <span className="field__label">Label</span>
              <input
                className="input"
                value={label}
                maxLength={60}
                placeholder="No label"
                onChange={(e) => setLabel(e.currentTarget.value)}
                data-testid="agent-key-label"
              />
            </label>
            <button type="submit" className="btn" disabled={busy} data-testid="agent-key-create">
              <Plus aria-hidden="true" /> {busy ? 'Creating' : 'Create key'}
            </button>
          </form>
          {error ? (
            <p className="keys__error" role="alert">
              {error}
            </p>
          ) : null}
          {created ? (
            <div className="keys__new" data-testid="agent-key-new">
              <span className="connect__label">
                {created.label ? `${escapeUnsafe(created.label)}, shown once` : 'Shown once'}
              </span>
              <CopyCommand
                command={`export ${envVar}=${created.key}`}
                label="Set the new agent key"
                testId="agent-key-secret"
              />
            </div>
          ) : null}
          {keys.status === 'loading' ? <Skeleton height={80} /> : null}
          {keys.status === 'error' ? (
            <ErrorState error={keys.error} onRetry={keys.reload} title="Keys did not load" />
          ) : null}
          {keys.status === 'ok' && keys.data.length === 0 ? (
            <EmptyState icon={Key} title="No agent keys yet" />
          ) : null}
          {keys.status === 'ok' && keys.data.length > 0 ? (
            <ul className="keys__list" data-testid="agent-key-list">
              {keys.data.map((k) => (
                <KeyRow key={k.id} agentKey={k} onRevoked={keys.reload} onError={setError} />
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

function KeyRow({
  agentKey: k,
  onRevoked,
  onError,
}: {
  agentKey: AgentKeySummary;
  onRevoked: () => void;
  onError: (text: string) => void;
}) {
  const ds = useData();
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const revoked = k.revoked_at !== null;
  const revoke = async () => {
    setBusy(true);
    try {
      await ds.revokeAgentKey(k.id);
      onRevoked();
    } catch (e) {
      onError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
      setConfirm(false);
    }
  };
  return (
    <li
      className={`keys__row${revoked ? ' is-revoked' : ''}`}
      data-testid="agent-key-row"
      data-key-id={k.id}
      data-revoked={revoked ? 'true' : 'false'}
    >
      <span className="keys__name">{k.label ? escapeUnsafe(k.label) : 'No label'}</span>
      <span className="facts keys__facts">
        <span>Created {formatDateTime(k.created_at)}</span>
        <span>
          {revoked
            ? `Revoked ${formatDateTime(k.revoked_at ?? '')}`
            : k.last_used_at
              ? `Used ${formatDateTime(k.last_used_at)}`
              : 'Never used'}
        </span>
      </span>
      <span className="keys__actions">
        {revoked ? null : confirm ? (
          <>
            <span className="keys__confirm">Revoke for good?</span>
            <button
              type="button"
              className="btn btn--sm btn--danger"
              disabled={busy}
              onClick={() => void revoke()}
              data-testid="agent-key-confirm-revoke"
            >
              Revoke
            </button>
            <button
              type="button"
              className="btn btn--sm btn--ghost"
              onClick={() => setConfirm(false)}
            >
              Keep
            </button>
          </>
        ) : (
          <button
            type="button"
            className="btn btn--sm btn--ghost"
            onClick={() => setConfirm(true)}
            data-testid="agent-key-revoke"
          >
            Revoke
          </button>
        )}
      </span>
    </li>
  );
}
