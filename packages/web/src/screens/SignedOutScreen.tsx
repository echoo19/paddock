import { ArrowClockwise, ArrowSquareOut, Warning } from '@phosphor-icons/react';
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

  return (
    <div className="page page--signin" data-testid="screen-signed-out">
      <h1 className="signin__title">Sign in to this Paddock</h1>

      {misplaced ? (
        <div className="notice notice--block" role="alert" data-testid="signin-wrong-host">
          <Warning className="notice__glyph notice__glyph--caution" aria-hidden="true" />
          <p className="notice__text">
            This page is on <strong>{window.location.hostname}</strong>. Paddock signs in on{' '}
            <strong>127.0.0.1</strong>, a different site to the browser.{' '}
            <a href={onLoopbackIp(window.location.href)} data-testid="signin-loopback-link">
              Open on 127.0.0.1 <ArrowSquareOut aria-hidden="true" />
            </a>
          </p>
        </div>
      ) : null}

      <section className="panel signin__ways">
        <div className="signin__way">
          <h2 className="panel__title">Open the link Paddock printed</h2>
          <code className="signin__sample mono">
            Sign in to the web UI: http://127.0.0.1:{host.split(':')[1] ?? '4700'}/?k=…
          </code>
          <p className="signin__fact">One use, expires after 10 minutes</p>
        </div>
        <div className="signin__way">
          <h2 className="panel__title">Or print a fresh link</h2>
          <p className="signin__fact">In a terminal, in the folder Paddock started from</p>
          <CopyCommand command="paddock open" label="Print a new sign-in link" />
          <CopyCommand
            command="paddock open --open"
            label="Open a new sign-in link in the default browser"
          />
        </div>
      </section>

      <button
        type="button"
        className="btn"
        onClick={onRetry}
        disabled={checking}
        data-testid="signin-retry"
      >
        <ArrowClockwise aria-hidden="true" /> {checking ? 'Checking' : 'Check again'}
      </button>
    </div>
  );
}
