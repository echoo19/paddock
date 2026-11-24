import { ArrowClockwise } from '@phosphor-icons/react';
import { useEffect, useState } from 'react';

/** "4:05" from milliseconds, rounded up to the second. */
export function formatWait(ms: number): string {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/**
 * Shown when the server refuses this address with 429 after too many failed
 * sign-in attempts (docs/API.md, "Failed-auth limit"). One calm state with the
 * time remaining. Nothing retries on its own: once the wait is over, Check
 * again asks the server once.
 */
export function RateLimitedScreen({ until, onRetry }: { until: number; onRetry: () => void }) {
  const [now, setNow] = useState(() => Date.now());
  const left = Math.max(0, until - now);
  const done = left <= 0;
  useEffect(() => {
    if (done) return;
    // The countdown is the only thing that updates, once a second.
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [done]);
  return (
    <div className="page page--signin" data-testid="screen-rate-limited">
      <h1 className="signin__title">Sign-in paused</h1>
      <section className="panel limited" role="status">
        <span className="limited__label">Try again in</span>
        <span className="limited__wait" data-testid="rate-limited-wait">
          {formatWait(left)}
        </span>
        <p className="signin__fact">Too many failed attempts from this address</p>
      </section>
      <button
        type="button"
        className="btn"
        onClick={onRetry}
        disabled={left > 0}
        data-testid="rate-limited-retry"
      >
        <ArrowClockwise aria-hidden="true" /> Check again
      </button>
    </div>
  );
}
