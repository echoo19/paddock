import { ArrowClockwise } from '@phosphor-icons/react';
import { useEffect, useState } from 'react';

/** "4:05" from milliseconds, rounded up to the second. */
export function formatWait(ms: number): string {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** Milliseconds left until `until`, updated once a second while any is left. */
function useCountdown(until: number): number {
  const [now, setNow] = useState(() => Date.now());
  const left = Math.max(0, until - now);
  const done = left <= 0;
  useEffect(() => {
    if (done) return;
    // The countdown is the only thing that updates, once a second.
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [done]);
  return left;
}

/** The pause panel: the time left as a figure and the one fact line. */
function PauseWait({
  left,
  title,
  label,
  testId,
}: {
  left: number;
  title?: string;
  label: string;
  testId?: string;
}) {
  return (
    <section className="panel limited" role="status" data-testid={testId}>
      {title ? <h2 className="panel__title limited__title">{title}</h2> : null}
      <span className="limited__label">{label}</span>
      <span className="limited__wait" data-testid="rate-limited-wait">
        {formatWait(left)}
      </span>
      <p className="signin__fact">Too many failed attempts from this address</p>
    </section>
  );
}

/**
 * Shown when the server refuses this address with 429 after too many failed
 * sign-in attempts (docs/API.md, "Failed-auth limit"). One calm state with the
 * time remaining. Nothing retries on its own: once the wait is over, Check
 * again asks the server once.
 */
export function RateLimitedScreen({ until, onRetry }: { until: number; onRetry: () => void }) {
  const left = useCountdown(until);
  return (
    <div className="page page--signin" data-testid="screen-rate-limited">
      <h1 className="signin__title">Sign-in paused</h1>
      <PauseWait left={left} label="Try again in" />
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

/**
 * The same pause on the signed-out screen, for a browser with no cookie:
 * health reports the seconds left for this address. It goes when the wait is
 * over; a valid sign-in link works during it.
 */
export function SignInPaused({ seconds }: { seconds: number }) {
  const [until] = useState(() => Date.now() + seconds * 1000);
  const left = useCountdown(until);
  if (left <= 0) return null;
  // A valid link still signs in, so this says when the pause ends, not when to try.
  return <PauseWait left={left} title="Sign-in paused" label="Ends in" testId="signin-paused" />;
}
