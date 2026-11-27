import { useState } from 'react';
import { useResource } from '../data/hooks';
import { PRODUCT_NAME } from '../lib/brand';
import type { ConnectLines } from '../data/types';
import { AgentKeys } from './AgentKeys';
import { CopyCommand, Skeleton } from './ui';

type Harness = 'claude_code' | 'codex';

const HARNESSES: { id: Harness; testId: string; label: string }[] = [
  { id: 'claude_code', testId: 'claude-code', label: 'Claude Code' },
  { id: 'codex', testId: 'codex', label: 'Codex' },
];

/**
 * The lines that connect an agent harness, exactly as the server builds them
 * (GET /api/connect, the same function `paddock start` prints from). The
 * stdio variant is there only for the signed-in operator, because it names
 * local paths.
 */
export function ConnectBlock({ compact = false }: { compact?: boolean }) {
  const [harness, setHarness] = useState<Harness>('claude_code');
  const info = useResource((d) => d.connect(), []);
  const label = HARNESSES.find((h) => h.id === harness)?.label ?? '';
  const lines: ConnectLines | undefined = info.status === 'ok' ? info.data[harness] : undefined;
  // Present when the server needs agent keys (reachable beyond loopback).
  const keyInfo = info.status === 'ok' ? info.data.agent_key : undefined;
  return (
    <div className={`connect${compact ? ' connect--compact' : ''}`} data-testid="connect-block">
      <div className="seg connect__tabs" role="tablist" aria-label="Agent harness">
        {HARNESSES.map((h) => (
          <button
            key={h.id}
            type="button"
            role="tab"
            aria-selected={harness === h.id}
            className="seg__btn"
            data-testid={`connect-tab-${h.testId}`}
            onClick={() => setHarness(h.id)}
          >
            {h.label}
          </button>
        ))}
      </div>
      {info.status === 'loading' ? <Skeleton height={44} /> : null}
      {info.status === 'error' ? (
        <p className="connect__error" role="status" data-testid="connect-error">
          <span>Connect lines did not load: {info.error.message}</span>
          <button type="button" className="btn btn--sm" onClick={info.reload}>
            Retry
          </button>
        </p>
      ) : null}
      {lines ? (
        <>
          {keyInfo ? (
            <div className="connect__line">
              <span className="connect__label">Agent key, set first</span>
              <CopyCommand
                command={keyInfo.setup}
                label={`Set ${keyInfo.env_var} to an agent key`}
                testId="connect-key-setup"
              />
            </div>
          ) : null}
          <div className="connect__line">
            <span className="connect__label">{keyInfo ? 'HTTP, with the key' : 'HTTP'}</span>
            <CopyCommand
              command={lines.http}
              label={`Add ${PRODUCT_NAME} to ${label} over HTTP`}
              testId="connect-http"
            />
          </div>
          {lines.stdio && !compact ? (
            <div className="connect__line">
              <span className="connect__label">Stdio, starts {PRODUCT_NAME} if needed</span>
              <CopyCommand
                command={lines.stdio}
                label={`Add ${PRODUCT_NAME} to ${label} over stdio`}
                testId="connect-stdio"
              />
            </div>
          ) : null}
        </>
      ) : null}
      <p className="connect__then">
        Then tell the agent <q>Enter a car in {PRODUCT_NAME}.</q>
      </p>
      {keyInfo ? <AgentKeys envVar={keyInfo.env_var} /> : null}
    </div>
  );
}
