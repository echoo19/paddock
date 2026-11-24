import { ArrowClockwise, ArrowSquareOut, Key, WarningCircle } from '@phosphor-icons/react';
import { useMemo } from 'react';
import trackJson from '../../fixtures/track.geometry.json';
import { CopyCommand } from '../components/ui';

/** True when the page was opened on a host whose cookie jar is not 127.0.0.1's. */
export function wrongHost(hostname: string): boolean {
  return hostname === 'localhost' || hostname === '[::1]' || hostname === '::1';
}

/** The same page on 127.0.0.1, where the sign-in cookie lives. */
export function onLoopbackIp(href: string): string {
  const u = new URL(href);
  u.hostname = '127.0.0.1';
  return u.toString();
}

/**
 * Shown when the server says this browser is not the operator: on load
 * (health says operator: false) or when any operator call answers 401.
 * Paddock signs a browser in only through a one-time link.
 */
export function SignedOutScreen({ onRetry, checking }: { onRetry: () => void; checking: boolean }) {
  const host = window.location.host;
  const misplaced = wrongHost(window.location.hostname);
  const outline = useMemo(() => {
    const t = trackJson as unknown as {
      centerline: [number, number][];
      bounds: { min_x: number; min_y: number; max_x: number; max_y: number };
    };
    const d =
      t.centerline.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(0)} ${y.toFixed(0)}`).join(' ') +
      'Z';
    const pad = 30;
    const vb = `${t.bounds.min_x - pad} ${t.bounds.min_y - pad} ${t.bounds.max_x - t.bounds.min_x + pad * 2} ${t.bounds.max_y - t.bounds.min_y + pad * 2}`;
    return { d, vb };
  }, []);

  return (
    <div className="signin" data-testid="screen-signed-out">
      <svg className="signin__track" viewBox={outline.vb} aria-hidden="true">
        <path d={outline.d} className="signin__track-glow" />
        <path d={outline.d} className="signin__track-line" />
      </svg>
      <div className="signin__body">
        <span className="signin__badge">
          <Key weight="fill" aria-hidden="true" /> Signed out
        </span>
        <h1 className="signin__title">Sign in to this Paddock</h1>
        <p className="signin__lede">
          This browser is not signed in yet. Paddock keeps its garage, races, and agent sessions
          behind a one-time sign-in link, so other pages and programs on this machine cannot read
          them.
        </p>

        {misplaced ? (
          <div className="signin__host" role="alert" data-testid="signin-wrong-host">
            <WarningCircle weight="fill" aria-hidden="true" />
            <p>
              You opened this page on <strong>{window.location.hostname}</strong>. Paddock signs you
              in on <strong>127.0.0.1</strong>, which the browser treats as a different site.{' '}
              <a href={onLoopbackIp(window.location.href)} data-testid="signin-loopback-link">
                Open this page on 127.0.0.1 <ArrowSquareOut weight="bold" aria-hidden="true" />
              </a>
            </p>
          </div>
        ) : null}

        <ol className="signin__ways">
          <li>
            <h2>Use the link Paddock printed</h2>
            <p>
              When it started, Paddock printed a line like this one. Open that link in this browser.
            </p>
            <code className="signin__sample mono">
              Sign in to the web UI: http://127.0.0.1:{host.split(':')[1] ?? '4700'}/?k=…
            </code>
            <p className="muted">A link works once and expires after 10 minutes.</p>
          </li>
          <li>
            <h2>Or ask for a fresh link</h2>
            <p>In a terminal on this machine, in the folder you started Paddock from:</p>
            <CopyCommand command="paddock open" label="Print a new sign-in link" />
            <CopyCommand
              command="paddock open --open"
              label="Open a new sign-in link in the default browser"
            />
          </li>
        </ol>

        <button
          type="button"
          className="btn"
          onClick={onRetry}
          disabled={checking}
          data-testid="signin-retry"
        >
          <ArrowClockwise weight="bold" /> {checking ? 'Checking' : 'I have signed in, check again'}
        </button>
      </div>
    </div>
  );
}
