/** Display formatting for times, gaps, and design values. */

/** 32.298 -> "32.298", 92.5 -> "1:32.500". */
export function formatLapTime(s: number | undefined | null, digits = 3): string {
  if (s === undefined || s === null || !Number.isFinite(s)) return 'n/a';
  const sign = s < 0 ? '-' : '';
  const abs = Math.abs(s);
  const m = Math.floor(abs / 60);
  const rest = abs - m * 60;
  if (m === 0) return `${sign}${rest.toFixed(digits)}`;
  const secs = rest.toFixed(digits).padStart(digits + 3, '0');
  return `${sign}${m}:${secs}`;
}

/** Race clock: "1:41.2". */
export function formatClock(s: number): string {
  const clamped = Math.max(0, s);
  const m = Math.floor(clamped / 60);
  const rest = clamped - m * 60;
  return `${m}:${rest.toFixed(1).padStart(4, '0')}`;
}

/** "+1.461" or "+12.304". */
export function formatGapSeconds(s: number): string {
  return `+${Math.max(0, s).toFixed(3)}`;
}

export function formatLaps(n: number): string {
  return `+${n} ${n === 1 ? 'LAP' : 'LAPS'}`;
}

/** A track-limits penalty: "+5 s", or "+2.500 s" for a fraction. */
export function formatPenalty(s: number): string {
  const r = Math.round(s * 1000) / 1000;
  return `+${Number.isInteger(r) ? r : r.toFixed(3)} s`;
}

/** "-0.412" faster, "+0.231" slower. */
export function formatDelta(s: number, digits = 3): string {
  if (!Number.isFinite(s)) return 'n/a';
  const r = Number(s.toFixed(digits));
  if (r === 0) return (0).toFixed(digits);
  return `${r > 0 ? '+' : '-'}${Math.abs(r).toFixed(digits)}`;
}

export function formatDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString('en', { month: 'short', day: 'numeric', year: 'numeric' });
}

export function formatDateTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('en', {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

export function formatTimeOfDay(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleTimeString('en', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}

/**
 * Three-letter broadcast code from a car name: "Volt Arrow" -> "VOL". A short
 * first word borrows initials from the next ones ("An Extra Long" -> "ANE").
 */
export function shortCode(name: string): string {
  const words = name
    .replace(/[^A-Za-z0-9 ]/g, '')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  let code = (words[0] ?? '').slice(0, 3);
  for (const w of words.slice(1)) {
    if (code.length >= 3) break;
    code += w[0] ?? '';
  }
  if (code.length === 0) return 'CAR';
  return code.toUpperCase().padEnd(3, code.slice(-1).toUpperCase());
}

export function titleCase(s: string): string {
  return s
    .replace(/_/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase())
    .replace(/\bAwd\b|\bRwd\b|\bFwd\b/g, (m) => m.toUpperCase());
}

export function pluralize(n: number, word: string, plural = `${word}s`): string {
  return `${n} ${n === 1 ? word : plural}`;
}
