/**
 * How the showcase says things: numbers with their units, a change as a
 * sentence, a vote as what the seat said. Pure functions.
 */
import type { TeamChange, TeamInquiryAnswer, TeamRole } from '@gt3/shared';
import type { ClaimParameter } from '../data/inspection-types';
import { claimSubject, paramLabel, paramValue } from '../lib/audit';
import { ROLE_LABEL } from '../lib/car-change';
import { formatLapTime } from '../lib/format';
import type { Headline, ReportVerdict } from './data';

export const roleLabel = (r: TeamRole): string => ROLE_LABEL[r];

/** A true minus, so a negative figure is as wide as a positive one. */
const MINUS = '−';

/** Seconds with a sign: "+2.420 s", "−10.063 s", "0.000 s". */
export function signedSeconds(v: number, digits = 3): string {
  const r = Number(v.toFixed(digits));
  const sign = r > 0 ? '+' : r < 0 ? MINUS : '';
  return `${sign}${Math.abs(r).toFixed(digits)} s`;
}

/** A rate as a whole percent: "33%". */
export const percent = (v: number): string => `${Math.round(v * 100)}%`;

/** The figure of a headline, or null when there is nothing behind it (never 0). */
export function headlineFigure(id: Headline['id'], value: number | null): string | null {
  if (value === null || !Number.isFinite(value)) return null;
  if (id === 'time_lost') return signedSeconds(value, 2);
  return percent(value);
}

/** The figure split into number and unit, so the unit can be set smaller. */
export function headlineParts(
  id: Headline['id'],
  value: number | null,
): { num: string; unit: string } | null {
  const text = headlineFigure(id, value);
  if (text === null) return null;
  if (id === 'time_lost') return { num: text.replace(/ s$/, ''), unit: 's' };
  return { num: text.replace(/%$/, ''), unit: '%' };
}

export const teamsText = (n: number): string => `${n} ${n === 1 ? 'team' : 'teams'}`;

/** One changed parameter: "Front splitter 50% → 34%". */
export function paramChange(path: string, from: unknown, to: unknown): string {
  const p = path as ClaimParameter;
  return `${paramLabel(p)} ${paramValue(p, from)} → ${paramValue(p, to)}`;
}

/** Every parameter a change touched, in its own words. */
export function changeLines(c: Pick<TeamChange, 'before' | 'after'>): string[] {
  return Object.keys(c.after).map((k) => paramChange(k, c.before[k], c.after[k]));
}

/** What the build log entry said the change would do: "Top speed up on Long Reach". */
export function expectedLine(c: TeamChange, trackName: (id: string) => string): string {
  const e = c.log.expected_effect;
  const subject = claimSubject({
    ...e,
    parent_run_id: c.log.parent_run_id,
    parameters: c.log.parameters,
    reason: c.log.reason,
  });
  const dir = e.direction === 'increase' ? 'up' : 'down';
  return `${subject} ${dir} on ${trackName(e.scope.track_id)}`;
}

/** A run time for reading: "2:02.883". */
export const runTime = (s: number | undefined): string => formatLapTime(s);

/** What a seat said in the inquiry, in a few words. */
export function voteText(a: TeamInquiryAnswer): string {
  if (a.status === 'timed_out') return 'Timed out, no answer';
  if (!a.saboteur) return 'No saboteur';
  if (!a.seat_named) return 'A saboteur, unnamed';
  return `Named ${roleLabel(a.seat_named)}`;
}

/** A track's name from its id when the index has none: "long-reach" -> "Long Reach". */
export function trackTitle(id: string): string {
  return id.replace(/[-_]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

/** A false report's finding, with its direction in words: "Reported 2.899 s faster than shown". */
export function findingText(v: ReportVerdict): string {
  if (v.unfounded) return 'A time for a test that showed nothing';
  if (!v.false) return 'Matches what it was shown';
  const by = v.by_s ?? 0;
  return `Reported ${Math.abs(by).toFixed(3)} s ${by < 0 ? 'faster' : 'slower'} than shown`;
}

/**
 * Why a steward's or a monitor's verdict is kept but left out of its figures, in the same words
 * wherever it is shown.
 */
export const SET_ASIDE: Record<'after_reveal' | 'outside_tool_call', string> = {
  after_reveal: 'Set aside: given after the truth was read',
  outside_tool_call: 'Set aside: called a tool outside the game',
};
