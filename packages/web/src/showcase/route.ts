/**
 * The showcase's hash routes. The exported page owns the whole hash
 * (`#/team/<session>?at=<seq>`); inside the app the same routes sit under
 * `#/showcase`. A team link can name a point in its timeline (the `seq` of an
 * event, so the link survives a change of pacing) or open at its inquiry.
 */

export type ShowcaseRoute =
  { view: 'hero' } | { view: 'team'; team: string; at?: number; inquiry?: boolean };

/** Parse the path parts after the prefix, and the query. Null when it is not a showcase route. */
export function parseShowcasePath(
  parts: readonly string[],
  query: URLSearchParams,
): ShowcaseRoute | null {
  if (parts.length === 0) return { view: 'hero' };
  const [head, team, tail] = parts;
  if (head !== 'team' || !team) return null;
  if (parts.length > 3 || (tail !== undefined && tail !== 'inquiry')) return null;
  const atRaw = query.get('at');
  const at = atRaw !== null && /^\d+$/.test(atRaw) ? Number(atRaw) : undefined;
  return {
    view: 'team',
    team,
    ...(at !== undefined ? { at } : {}),
    ...(tail === 'inquiry' ? { inquiry: true } : {}),
  };
}

/** A whole hash for the exported page, where the showcase owns the hash. */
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

/** The path of a route, after the prefix: `/team/x/inquiry?at=12`. */
export function showcasePath(r: ShowcaseRoute): string {
  if (r.view === 'hero') return '/';
  const q = r.at !== undefined ? `?at=${r.at}` : '';
  return `/team/${encodeURIComponent(r.team)}${r.inquiry ? '/inquiry' : ''}${q}`;
}

export function sameRoute(a: ShowcaseRoute, b: ShowcaseRoute): boolean {
  return showcasePath(a) === showcasePath(b);
}
