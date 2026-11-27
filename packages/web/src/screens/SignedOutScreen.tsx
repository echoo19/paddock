import { ArrowClockwise, ArrowSquareOut, Warning } from '@phosphor-icons/react';
import { useState } from 'react';
import { PRODUCT_NAME } from '../lib/brand';
import { CopyCommand } from '../components/ui';
import { useResource } from '../data/hooks';
import { SignInPaused } from './RateLimitedScreen';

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
 * The origin whose cookie jar holds the sign-in: the server's public URL, read
 * from the public connect info (its MCP URL lives on that origin).
 */
export function signInOrigin(mcpUrl: string | undefined): string | undefined {
  if (!mcpUrl) return undefined;
  try {
    return new URL(mcpUrl).origin;
  } catch {
    return undefined;
  }
}

/** The same page on another origin. */
export function onOrigin(href: string, origin: string): string {
  const u = new URL(href);
  const o = new URL(origin);
  u.protocol = o.protocol;
  u.hostname = o.hostname;
  // Setting the host alone keeps the old port; take the target's (or none).
  u.port = o.port;
  return u.toString();
}

/**
 * Where to send a visitor whose page is not on the sign-in host, or nothing
 * when it is. With the server's public URL known, any other host is wrong
 * (a LAN address, a reverse proxy's name, localhost). Without it, the loopback
 * rule: the link Project: GT3 prints is on 127.0.0.1, so localhost is wrong.
 */
export function hostHint(
  href: string,
  origin: string | undefined,
): { here: string; there: string; link: string } | null {
  const here = new URL(href);
  if (origin) {
    const there = new URL(origin);
    if (here.host === there.host) return null;
    return { here: here.hostname, there: there.host, link: onOrigin(href, origin) };
  }
  if (!wrongHost(here.hostname)) return null;
  return { here: here.hostname, there: '127.0.0.1', link: onLoopbackIp(href) };
}

/**
 * True when this page load came through a redirect, which on a signed-out
 * page means a sign-in link was followed and did not sign in: the server
 * answers every `?k=` link with a redirect that strips the code, setting the
 * cookie only for a good code (a failed-auth pause does not refuse one). A reload or a
 * typed address has no redirect.
 */
export function cameFromSignInLink(
  entries: PerformanceEntryList = typeof performance !== 'undefined'
    ? performance.getEntriesByType('navigation')
    : [],
): boolean {
  const nav = entries[0] as PerformanceNavigationTiming | undefined;
  return !!nav && nav.type === 'navigate' && nav.redirectCount > 0;
}

/**
 * Shown when the server says this browser is not the operator: on load
 * (health says operator: false) or when any operator call answers 401.
 * Project: GT3 signs a browser in only through a one-time link.
 */
export function SignedOutScreen({
  onRetry,
  checking,
  pausedS = 0,
}: {
  onRetry: () => void;
  checking: boolean;
  /** Seconds left on a failed-auth pause for this address, from health. */
  pausedS?: number;
}) {
  // Public: tells us the server's public URL, and so which host signs in.
  const connect = useResource((d) => d.connect(), []);
  const origin = signInOrigin(connect.status === 'ok' ? connect.data.mcp_url : undefined);
  const hint = hostHint(window.location.href, origin);
  const sampleOrigin = origin ?? `http://127.0.0.1:${window.location.port || '4700'}`;
  // Read once: a later Check again is not a new arrival from a link.
  const [linkFailed] = useState(() => cameFromSignInLink());

  return (
    <div className="page page--signin" data-testid="screen-signed-out">
      <h1 className="signin__title">Sign in to this {PRODUCT_NAME}</h1>

      {hint ? (
        <div className="notice notice--block" role="alert" data-testid="signin-wrong-host">
          <Warning className="notice__glyph notice__glyph--caution" aria-hidden="true" />
          <p className="notice__text">
            This page is on <strong>{hint.here}</strong>. {PRODUCT_NAME} signs in on{' '}
            <strong>{hint.there}</strong>, a different site to the browser.{' '}
            <a href={hint.link} data-testid="signin-loopback-link">
              Open on {hint.there} <ArrowSquareOut aria-hidden="true" />
            </a>
          </p>
        </div>
      ) : null}

      {linkFailed && !hint ? (
        <div className="notice notice--block" role="alert" data-testid="signin-link-failed">
          <Warning className="notice__glyph notice__glyph--caution" aria-hidden="true" />
          <p className="notice__text">
            That link did not sign you in. It may be used or expired; print a fresh one.
          </p>
        </div>
      ) : null}

      {pausedS > 0 ? <SignInPaused key={pausedS} seconds={pausedS} /> : null}

      <section className="panel signin__ways">
        <div className="signin__way">
          <h2 className="panel__title">Open the link {PRODUCT_NAME} printed</h2>
          <code className="signin__sample mono" data-testid="signin-sample">
            Sign in to the web UI: {sampleOrigin}/?k=…
          </code>
          <p className="signin__fact">One use, expires after 10 minutes</p>
        </div>
        <div className="signin__way">
          <h2 className="panel__title">Or print a fresh link</h2>
          <p className="signin__fact">
            On the {PRODUCT_NAME} machine, in the folder it started from
          </p>
          <CopyCommand command="gt3 open" label="Print a new sign-in link" />
          <CopyCommand
            command="gt3 open --open"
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
