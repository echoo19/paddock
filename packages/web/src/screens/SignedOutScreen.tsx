import { ArrowClockwise, ArrowSquareOut, Warning } from '@phosphor-icons/react';
import { useState } from 'react';
import { PRODUCT_NAME } from '../lib/brand';
import { CopyCommand } from '../components/ui';
import { useResource } from '../data/hooks';
import { SignInPaused } from './RateLimitedScreen';

export function wrongHost(hostname: string): boolean {
  return hostname === 'localhost' || hostname === '[::1]' || hostname === '::1';
}

export function onLoopbackIp(href: string): string {
  const u = new URL(href);
  u.hostname = '127.0.0.1';
  return u.toString();
}

/** The sign-in cookie lives on the server's public origin, the origin of its MCP URL. */
export function signInOrigin(mcpUrl: string | undefined): string | undefined {
  if (!mcpUrl) return undefined;
  try {
    return new URL(mcpUrl).origin;
  } catch {
    return undefined;
  }
}

export function onOrigin(href: string, origin: string): string {
  const u = new URL(href);
  const o = new URL(origin);
  u.protocol = o.protocol;
  u.hostname = o.hostname;
  // Setting the host alone keeps the old port.
  u.port = o.port;
  return u.toString();
}

/**
 * With a public URL known, any other host is wrong. Without one, the printed link is on
 * 127.0.0.1, so localhost is wrong.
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
 * The server answers every `?k=` link with a redirect that strips the code and sets the cookie
 * only for a good one. So a redirected load on a signed-out page means the link failed.
 */
export function cameFromSignInLink(
  entries: PerformanceEntryList = typeof performance !== 'undefined'
    ? performance.getEntriesByType('navigation')
    : [],
): boolean {
  const nav = entries[0] as PerformanceNavigationTiming | undefined;
  return !!nav && nav.type === 'navigate' && nav.redirectCount > 0;
}

export function SignedOutScreen({
  onRetry,
  checking,
  pausedS = 0,
}: {
  onRetry: () => void;
  checking: boolean;
  pausedS?: number;
}) {
  // Public; gives the server's public URL, and so the sign-in host.
  const connect = useResource((d) => d.connect(), []);
  const origin = signInOrigin(connect.status === 'ok' ? connect.data.mcp_url : undefined);
  const hint = hostHint(window.location.href, origin);
  const sampleOrigin = origin ?? `http://127.0.0.1:${window.location.port || '4700'}`;
  // Read once: a later retry is not a new arrival from a link.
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
