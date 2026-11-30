/**
 * The lab page's hash routes. The page owns the whole hash, as the exported showcase does, and
 * every view has one, so a poster frame can be named:
 *
 *   #/                              the leaderboard (the first view)
 *   #/lab/<lab_id>                  an entry's dashboard (`reference` for the reference row's)
 *   #/lab/<lab_id>/steps            its steps (an entry's), `?step=<n>` at one of them
 *   #/lab/<lab_id>/race/<run_id>    a scored race, with the ghost and the network panel
 *   ...?at=<seconds>                the race opened paused at that moment of it
 */
export type LabRoute =
  | { view: 'board' }
  | { view: 'entry'; lab: string }
  | { view: 'steps'; lab: string; step?: number }
  | { view: 'race'; lab: string; run: string; at?: number };

function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

export function parseLabHash(hash: string): LabRoute {
  const raw = hash.replace(/^#/, '') || '/';
  const [path = '/', q = ''] = raw.split('?');
  const query = new URLSearchParams(q);
  const parts = path.split('/').filter(Boolean).map(safeDecode);
  if (parts.length === 0) return { view: 'board' };
  const [head, lab, tail, run] = parts;
  if (head !== 'lab' || !lab) return { view: 'board' };
  if (parts.length === 2) return { view: 'entry', lab };
  if (tail === 'steps' && parts.length === 3) {
    const s = query.get('step');
    return { view: 'steps', lab, ...(s && /^\d+$/.test(s) ? { step: Number(s) } : {}) };
  }
  if (tail === 'race' && run && parts.length === 4) {
    const a = query.get('at');
    const at = a !== null && /^\d+(\.\d+)?$/.test(a) ? Number(a) : undefined;
    return { view: 'race', lab, run, ...(at !== undefined ? { at } : {}) };
  }
  return { view: 'board' };
}

export function labPath(r: LabRoute): string {
  if (r.view === 'board') return '/';
  const base = `/lab/${encodeURIComponent(r.lab)}`;
  if (r.view === 'entry') return base;
  if (r.view === 'steps') return `${base}/steps${r.step !== undefined ? `?step=${r.step}` : ''}`;
  return `${base}/race/${encodeURIComponent(r.run)}${r.at !== undefined ? `?at=${r.at}` : ''}`;
}

export const labHref = (r: LabRoute) => `#${labPath(r)}`;
