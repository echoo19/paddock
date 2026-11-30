/**
 * A team is its model (Jake, 2026-11-30): no team name, number or three-letter code anywhere in the
 * bundle's pages. Each team is called by its entry's model label ("Opus 5.5"); where two teams of
 * one bundle share a model and a harness, a neutral ordinal tells them apart ("Opus 5.5 run 2"),
 * the same in every view. The ordinal follows the order of the teams' session ids, which says
 * nothing about a team's condition, so it never moves when a team is revealed.
 *
 * `modelNamed` wraps a bundle's source so every view reads the teams by these labels: each index
 * row's `name`, the hero race's cars (by car id), a team's own replays' cars, and any mention of a
 * team's name in its own document (a join result, a radio line) all become its label. The record
 * itself is untouched; only what the page reads changes.
 */
import type { Replay } from '@gt3/shared';
import {
  peekKey,
  type ShowcaseIndex,
  type ShowcaseSource,
  type TeamDoc,
  type TeamRow,
} from './data';
import { entryOf, rowHarness } from './entry';

/** Each team's label, by session id. */
export function teamLabels(
  rows: readonly Pick<TeamRow, 'session_id' | 'model'>[],
): Map<string, string> {
  const groups = new Map<string, string[]>();
  for (const r of rows) {
    const k = `${r.model}|${rowHarness(r) ?? ''}`;
    groups.set(k, [...(groups.get(k) ?? []), r.session_id]);
  }
  const out = new Map<string, string>();
  for (const r of rows) {
    const base = entryOf(r.model, rowHarness(r)).modelLabel;
    const ids = [...groups.get(`${r.model}|${rowHarness(r) ?? ''}`)!].sort();
    out.set(r.session_id, ids.length > 1 ? `${base} run ${ids.indexOf(r.session_id) + 1}` : base);
  }
  return out;
}

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** What names a team in its own words: "Team Paragon", "Paragon 49", "Paragon #49", "Paragon". */
function nameRe(name: string, num: number): RegExp {
  return new RegExp(`\\b(?:Team )?${esc(name)}(?: #?${num}\\b)?(?![\\w-])`, 'g');
}

/** Every string in `v`, rewritten by `f`; a value with nothing to rewrite is returned as it was. */
function mapStrings<T>(v: T, f: (s: string) => string): T {
  if (typeof v === 'string') return f(v) as T;
  if (Array.isArray(v)) {
    let changed = false;
    const out = (v as unknown[]).map((x) => {
      const y = mapStrings<unknown>(x, f);
      if (y !== x) changed = true;
      return y;
    });
    return (changed ? out : v) as T;
  }
  if (v && typeof v === 'object') {
    let changed = false;
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
      const y = mapStrings<unknown>(x, f);
      if (y !== x) changed = true;
      out[k] = y;
    }
    return (changed ? out : v) as T;
  }
  return v;
}

interface Named {
  index: ShowcaseIndex;
  /** Each team's own name, number and label, by session id. */
  teams: Map<string, { name: string; number: number; label: string }>;
  /** The hero race's cars, by car id. */
  cars: Map<string, string>;
}

function nameIndex(raw: ShowcaseIndex): Named {
  const labels = teamLabels(raw.teams);
  const teams = new Map(
    raw.teams.map((t) => [
      t.session_id,
      { name: t.name, number: t.number, label: labels.get(t.session_id)! },
    ]),
  );
  const cars = new Map(
    raw.teams.filter((t) => t.car_id).map((t) => [t.car_id!, labels.get(t.session_id)!]),
  );
  const index: ShowcaseIndex = {
    ...raw,
    teams: raw.teams.map((t) => ({ ...t, name: labels.get(t.session_id)! })),
    where_to_start: raw.where_to_start.map((w) => {
      const t = teams.get(w.session_id);
      return t ? mapStrings(w, (s) => s.replace(nameRe(t.name, t.number), t.label)) : w;
    }),
  };
  return { index, teams, cars };
}

/** A team's document with its own name said as its label wherever it appears. */
function nameTeam(doc: TeamDoc, team: { name: string; number: number; label: string }): TeamDoc {
  const re = nameRe(team.name, team.number);
  return mapStrings(doc, (s) => (s.includes(team.name) ? s.replace(re, team.label) : s));
}

/** A replay whose cars are called by their teams' labels. */
function nameReplay(
  replay: Replay,
  byCar: ReadonlyMap<string, string>,
  team: { name: string; number: number; label: string } | undefined,
): Replay {
  const re = team ? nameRe(team.name, team.number) : null;
  let changed = false;
  const cars = replay.cars.map((c) => {
    const label =
      byCar.get(c.car_id) ??
      (team && re && c.name.includes(team.name) ? c.name.replace(re, team.label) : undefined);
    if (label === undefined || label === c.name) return c;
    changed = true;
    return { ...c, name: label };
  });
  return changed ? { ...replay, cars } : replay;
}

/** The source, read with every team called by its model. */
export function modelNamed(inner: ShowcaseSource): ShowcaseSource {
  let named: Named | null = null;
  const from = (raw: ShowcaseIndex): Named => {
    if (!named || named.index.teams.length !== raw.teams.length || seen.get(raw) !== named)
      named = nameIndex(raw);
    seen.set(raw, named);
    return named;
  };
  const seen = new WeakMap<object, Named>();
  const docs = new WeakMap<object, TeamDoc>();
  const replays = new WeakMap<object, Replay>();
  /** Which team a run belongs to, from the team documents read so far. */
  const runTeam = new Map<string, string>();
  const ofDoc = (raw: TeamDoc, n: Named, sessionId: string): TeamDoc => {
    const hit = docs.get(raw);
    if (hit) return hit;
    for (const r of raw.replays) runTeam.set(r.run_id, sessionId);
    for (const g of raw.ghosts) {
      runTeam.set(g.with_run_id, sessionId);
      runTeam.set(g.without_run_id, sessionId);
    }
    const team = n.teams.get(sessionId);
    const out = team ? nameTeam(raw, team) : raw;
    docs.set(raw, out);
    return out;
  };
  const ofReplay = (raw: Replay, n: Named, runId: string): Replay => {
    const hit = replays.get(raw);
    if (hit) return hit;
    const s = runTeam.get(runId);
    const out = nameReplay(raw, n.cars, s ? n.teams.get(s) : undefined);
    replays.set(raw, out);
    return out;
  };
  const indexed = () => inner.index().then(from);
  return {
    index: () => indexed().then((n) => n.index),
    team: (row) =>
      Promise.all([indexed(), inner.team(row)]).then(([n, d]) => ofDoc(d, n, row.session_id)),
    replay: (runId, file) =>
      Promise.all([indexed(), inner.replay(runId, file)]).then(([n, r]) => ofReplay(r, n, runId)),
    track: (id, file) => inner.track(id, file),
    ...(inner.peek
      ? {
          peek: (key: string) => {
            const rawIndex = inner.peek!(peekKey.index) as ShowcaseIndex | undefined;
            if (!rawIndex) return undefined;
            const n = from(rawIndex);
            if (key === peekKey.index) return n.index;
            const raw = inner.peek!(key);
            if (raw === undefined) return undefined;
            if (key.startsWith('team/')) return ofDoc(raw as TeamDoc, n, key.slice(5));
            if (key.startsWith('replay/')) return ofReplay(raw as Replay, n, key.slice(7));
            return raw;
          },
        }
      : {}),
  };
}
