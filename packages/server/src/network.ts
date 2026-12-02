import type { IncomingMessage } from 'node:http';

const LOOPBACK_NAMES = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

export function isLoopbackHost(host: string): boolean {
  const h = host.toLowerCase();
  return LOOPBACK_NAMES.has(h) || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(h);
}

export function isWildcardHost(host: string): boolean {
  return host === '0.0.0.0' || host === '::' || host === '[::]' || host === '';
}

export function urlHostPart(host: string): string {
  return host.includes(':') && !host.startsWith('[') ? `[${host}]` : host;
}

// Behind a trusted reverse proxy, the first X-Forwarded-For entry; otherwise the socket peer.
export function clientAddress(req: IncomingMessage, trustProxy: boolean): string {
  if (trustProxy) {
    const fwd = req.headers['x-forwarded-for'];
    const first = (Array.isArray(fwd) ? fwd[0] : fwd)?.split(',')[0]?.trim();
    if (first) return first;
  }
  return req.socket.remoteAddress ?? 'unknown';
}

export interface AuthLimitOptions {
  /** Failures per address within the window before it is blocked. */
  maxFailures: number;
  windowMs: number;
  blockMs: number;
}

export const DEFAULT_AUTH_LIMITS: AuthLimitOptions = {
  maxFailures: 20,
  windowMs: 60_000,
  blockMs: 5 * 60_000,
};

// Per-address failed-auth limit, in memory, so tokens, agent keys and sign-in codes cannot be
// guessed at speed.
export class AuthLimiter {
  private readonly failures = new Map<string, number[]>();
  private readonly blockedUntil = new Map<string, number>();

  constructor(
    private readonly options: AuthLimitOptions = DEFAULT_AUTH_LIMITS,
    private readonly now: () => number = Date.now,
  ) {}

  /** Seconds until `addr` may try again, or 0 if it is not blocked. */
  retryAfter(addr: string): number {
    const until = this.blockedUntil.get(addr);
    if (until === undefined) return 0;
    const left = until - this.now();
    if (left <= 0) {
      this.blockedUntil.delete(addr);
      return 0;
    }
    return Math.ceil(left / 1000);
  }

  fail(addr: string): void {
    const now = this.now();
    const recent = (this.failures.get(addr) ?? []).filter((t) => now - t < this.options.windowMs);
    recent.push(now);
    if (recent.length >= this.options.maxFailures) {
      this.blockedUntil.set(addr, now + this.options.blockMs);
      this.failures.delete(addr);
    } else {
      this.failures.set(addr, recent);
    }
    if (this.failures.size > 10_000) this.failures.clear(); // bound memory under a flood
  }
}
