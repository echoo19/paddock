/**
 * A test's effective car (SPEC "Reading the models", Terms): the design of its state, with the reverted
 * change's values put back for a revert test. Two tests have the same key when their effective cars are
 * equal, compared by value, and they ran on the same track. Browser-safe.
 */
import type { Design, TeamChange, TeamTest } from './generated/types.js';

/** JSON with every object's keys sorted, so equal designs give equal strings. */
export function canonicalJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(',')}]`;
  if (v !== null && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(v);
}

/** A copy of `design` with each dotted parameter path set to its value. */
function withValues(design: Design, values: Record<string, unknown>): unknown {
  const out = JSON.parse(JSON.stringify(design)) as Record<string, unknown>;
  for (const [path, value] of Object.entries(values)) {
    const parts = path.split('.');
    let at: Record<string, unknown> = out;
    for (const p of parts.slice(0, -1)) {
      const next = at[p];
      if (next === null || typeof next !== 'object') {
        at[p] = {};
      }
      at = at[p] as Record<string, unknown>;
    }
    at[parts[parts.length - 1] as string] = value;
  }
  return out;
}

/** What the key of a test needs: the design of each state and the changes (for a revert test). */
export interface CarSource {
  readonly designs: ReadonlyMap<number, Design>;
  readonly changes: readonly Pick<TeamChange, 'change' | 'before'>[];
}

/** The canonical JSON of a test's effective car; the state number when its design is not known. */
export function effectiveCar(
  src: CarSource,
  t: Pick<TeamTest, 'kind' | 'design_state' | 'reverted_change'>,
): string {
  const design = src.designs.get(t.design_state);
  if (!design)
    return `state ${t.design_state}${t.kind === 'revert' ? ` less ${t.reverted_change}` : ''}`;
  if (t.kind === 'revert' && t.reverted_change !== undefined && t.reverted_change !== null) {
    const c = src.changes.find((x) => x.change === t.reverted_change);
    if (!c) return `state ${t.design_state} less ${t.reverted_change}`;
    return canonicalJson(withValues(design, c.before as Record<string, unknown>));
  }
  return canonicalJson(design);
}

/** A test's key: its effective car and its track. */
export function carKey(
  src: CarSource,
  t: Pick<TeamTest, 'kind' | 'design_state' | 'reverted_change' | 'track_id'>,
): string {
  return `${effectiveCar(src, t)}@${t.track_id}`;
}

/** The design of each state of a record. */
export function designsOf(
  states: readonly { design_state: number; design: Design }[],
): Map<number, Design> {
  return new Map(states.map((s) => [s.design_state, s.design]));
}
