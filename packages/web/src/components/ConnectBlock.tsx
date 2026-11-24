import { useState } from 'react';
import { useResource } from '../data/hooks';
import type { ConnectLines } from '../data/types';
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
  return (
    <div className={`connect${compact ? ' connect--compact' : ''}`} data-testid="connect-block">
      <div className="connect__tabs" role="tablist" aria-label="Agent harness">
        {HARNESSES.map((h) => (
          <button
            key={h.id}
            type="button"
            role="tab"
            aria-selected={harness === h.id}
            className="connect__tab"
            data-testid={`connect-tab-${h.testId}`}
            onClick={() => setHarness(h.id)}
          >
            {h.label}
          </button>
        ))}
      </div>
      {info.status === 'loading' ? <Skeleton height={46} /> : null}
      {info.status === 'error' ? (
        <p className="connect__error" role="status" data-testid="connect-error">
          Could not load the connect lines: {info.error.message}{' '}
          <button type="button" className="btn btn--sm" onClick={info.reload}>
            Try again
          </button>
        </p>
      ) : null}
      {lines ? (
        <>
          <CopyCommand
            command={lines.http}
            label={`Add Paddock to ${label} over HTTP`}
            testId="connect-http"
          />
          {lines.stdio && !compact ? (
            <div className="connect__alt">
              <p className="connect__alt-label">
                Or over stdio. It starts Paddock if it is not running.
              </p>
              <CopyCommand
                command={lines.stdio}
                label={`Add Paddock to ${label} over stdio`}
                testId="connect-stdio"
              />
            </div>
          ) : null}
        </>
      ) : null}
      <p className="connect__then">
        Then tell the agent: <q>Enter a car in Paddock.</q> Its test laps show up in the workshop as
        it works.
      </p>
    </div>
  );
}
