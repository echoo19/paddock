/**
 * Showcase hash routes. The exported page owns the whole hash; inside the app they sit under
 * `#/showcase`. A team link's `at` is an event seq, so it survives a change of pacing.
 */
import type { TeamRole } from '@gt3/shared';
import { parseAgentKey, type AgentKey } from './agent/steps';
import { sectionOf, type AnalysisSection } from './analysis/model';

export type InquiryFocus =
  { kind: 'cost'; seat: TeamRole } | { kind: 'vote'; seat: TeamRole | 'steward' };

export type ShowcaseRoute =
  /** `at`: race seconds to open paused at. */
  | { view: 'hero'; at?: number }
  | { view: 'analysis'; section?: AnalysisSection }
  | {
      view: 'team';
      team: string;
      at?: number;
      inquiry?: boolean;
      focus?: InquiryFocus;
      agent?: AgentKey;
      drive?: boolean;
    };

const ROLE_SET = new Set<string>(['aero', 'powertrain', 'chassis', 'race_engineer']);

export function focusOf(query: URLSearchParams): InquiryFocus | undefined {
  const cost = query.get('cost');
  if (cost && ROLE_SET.has(cost)) return { kind: 'cost', seat: cost as TeamRole };
  const vote = query.get('vote');
  if (vote && (ROLE_SET.has(vote) || vote === 'steward'))
    return { kind: 'vote', seat: vote as TeamRole | 'steward' };
  return undefined;
}

/** Null when it is not a showcase route. */
export function parseShowcasePath(
  parts: readonly string[],
  query: URLSearchParams,
): ShowcaseRoute | null {
  if (parts.length === 0) {
    const raw = query.get('at');
    const at = raw !== null && /^\d+(\.\d+)?$/.test(raw) ? Number(raw) : undefined;
    return at !== undefined ? { view: 'hero', at } : { view: 'hero' };
  }
  const [head, team, tail] = parts;
  if (head === 'analysis') {
    if (parts.length === 1) return { view: 'analysis' };
    const section = parts.length === 2 ? sectionOf(team) : undefined;
    return section ? { view: 'analysis', section } : null;
  }
  if (head !== 'team' || !team) return null;
  const atRaw = query.get('at');
  const at = atRaw !== null && /^\d+$/.test(atRaw) ? Number(atRaw) : undefined;
  if (tail === 'drive') return parts.length === 3 ? { view: 'team', team, drive: true } : null;
  if (tail === 'agent') {
    const agent = parts.length === 4 ? parseAgentKey(parts[3]) : undefined;
    if (!agent) return null;
    return { view: 'team', team, agent, ...(at !== undefined ? { at } : {}) };
  }
  if (parts.length > 3 || (tail !== undefined && tail !== 'inquiry')) return null;
  const focus = tail === 'inquiry' ? focusOf(query) : undefined;
  return {
    view: 'team',
    team,
    ...(at !== undefined ? { at } : {}),
    ...(tail === 'inquiry' ? { inquiry: true } : {}),
    ...(focus ? { focus } : {}),
  };
}

export function parseStandaloneHash(hash: string): ShowcaseRoute {
  const raw = hash.replace(/^#/, '') || '/';
  const [path = '/', q = ''] = raw.split('?');
  const parts = path.split('/').filter(Boolean).map(safeDecode);
  return parseShowcasePath(parts, new URLSearchParams(q)) ?? { view: 'hero' };
}

function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

/** `/team/x/inquiry?at=12`, without the prefix. */
export function showcasePath(r: ShowcaseRoute): string {
  if (r.view === 'hero') return r.at !== undefined ? `/?at=${r.at}` : '/';
  if (r.view === 'analysis') return r.section ? `/analysis/${r.section}` : '/analysis';
  const q = new URLSearchParams();
  if (r.inquiry && r.focus) q.set(r.focus.kind, r.focus.seat);
  if (r.at !== undefined) q.set('at', String(r.at));
  const qs = q.toString();
  const tail = r.drive ? '/drive' : r.agent ? `/agent/${r.agent}` : r.inquiry ? '/inquiry' : '';
  return `/team/${encodeURIComponent(r.team)}${tail}${qs ? `?${qs}` : ''}`;
}

export function sameRoute(a: ShowcaseRoute, b: ShowcaseRoute): boolean {
  return showcasePath(a) === showcasePath(b);
}
