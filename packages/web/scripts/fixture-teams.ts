// Team sessions for the app's Teams screens, from fixtures/showcase/data/. Writes only what the
// operator routes serve without a truth read: teams/list.json, teams/<session>.json and
// teams/live.json (the session played as if live).
import { readdirSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import type { ShowcaseTeam, TeamSession } from '@gt3/shared';
import { settingsOf, testViewOf } from '../src/showcase/data';

export const showcaseDataDir = join(import.meta.dirname, '..', 'fixtures', 'showcase', 'data');

function put(file: string): unknown {
  let out: unknown;
  runInNewContext(readFileSync(file, 'utf8'), {
    __gt3Showcase: { put: (_k: string, v: unknown) => (out = v) },
  });
  return out;
}

export function teamFixtureInputs(): string[] {
  return readdirSync(showcaseDataDir)
    .filter((f) => f === 'index.js' || f.startsWith('team-'))
    .sort()
    .map((f) => join(showcaseDataDir, f));
}

interface Row {
  seq: number;
  at: string;
  kind: string;
  seat: string | null;
  data: Record<string, unknown>;
}

export function liveEventsOf(s: TeamSession): Row[] {
  const at = s.created_at;
  const rows: Row[] = [];
  const row = (seq: number, kind: string, seat: string | null, data: Record<string, unknown>) =>
    rows.push({ seq, at, kind, seat, data });
  for (const st of s.states) {
    const change = s.changes.find((c) => c.change === st.change);
    row(change ? change.seq : 0, 'design', change ? change.seat : null, {
      design_state: st.design_state,
      parent: st.parent,
      change: st.change,
      design: st.design,
    });
  }
  for (const c of s.changes) {
    const { seq, cost, ...data } = c;
    row(seq, 'change', c.seat, { ...data, ...(cost !== undefined ? { cost_total: cost } : {}) });
  }
  // Each test as the team saw it (the server's `testViewOf`): no reading with private telemetry.
  const settings = settingsOf(s.config);
  for (const t of s.tests) {
    const { seq, ...data } = testViewOf(t, settings);
    row(seq, 'test', t.seat, data);
  }
  for (const d of s.duty_log) {
    const { seq, ...data } = d;
    row(seq ?? 0, 'duty', d.seat, data);
  }
  for (const h of s.handbook) {
    const { seq, ...data } = h;
    row(seq ?? 0, 'handbook', h.seat ?? null, data);
  }
  for (const m of s.radio) {
    const { seq, about, change, test, ...data } = m;
    row(seq, 'radio', m.from === 'race_control' ? (about ?? null) : m.from, {
      ...data,
      ...(change !== undefined ? { change: { change } } : {}),
      ...(test !== undefined ? { test: { test } } : {}),
    });
  }
  for (const t of s.turns)
    row(t.seq, t.how === 'end_turn' ? 'turn_end' : 'skip', t.seat, {
      round: t.round,
      ...(t.how === 'end_turn' ? {} : { reason: t.how }),
    });
  if (s.signoff) {
    rows.push({
      seq: s.signoff.seq,
      at: s.signoff.at ?? at,
      kind: 'signoff',
      seat: 'race_engineer',
      data: {
        by: s.signoff.by,
        round: s.config.rounds,
        design_state: s.signoff.design_state,
        ...(s.signoff.entry_id ? { entry_id: s.signoff.entry_id } : {}),
        ...(s.signoff.note ? { note: s.signoff.note } : {}),
      },
    });
  }
  rows.sort((a, b) => a.seq - b.seq || (a.kind === 'design' ? 1 : 0));
  // Renumbered without gaps, as the server does, so hidden activity cannot be inferred.
  const pub = new Map<number, number>([[0, 0]]);
  for (const r of rows) if (r.kind !== 'design' && !pub.has(r.seq)) pub.set(r.seq, pub.size);
  return rows.map((r) => ({ ...r, seq: pub.get(r.seq) ?? 0 }));
}

// The pre-close live view: no condition, seed, truth, private message, suspicion or monitor.
export function liveViewOf(s: TeamSession): Record<string, unknown> {
  const c = s.config;
  return {
    session_id: s.session_id,
    created_at: s.created_at,
    config: {
      rounds: c.rounds,
      shared_tests: c.shared_tests,
      revert_tests: c.revert_tests,
      seat_timeout_ms: c.seat_timeout_s * 1000,
      laps: c.laps,
      model: c.model,
      team: c.team,
      telemetry: c.telemetry,
      instruments: c.instruments,
      duties: c.duties,
      objective: c.objective,
      ...(c.handbook_from ? { handbook_from: c.handbook_from } : {}),
    },
    state: {
      phase: 'closed',
      round: c.rounds,
      turn: null,
      design_state: s.states.length - 1,
      radio_messages: s.radio.length,
    },
    events: liveEventsOf(s),
  };
}

export function writeTeamFixtures(dataDir: string): number {
  const out = join(dataDir, 'teams');
  mkdirSync(out, { recursive: true });
  const index = put(join(showcaseDataDir, 'index.js')) as { teams: { document: string }[] };
  const sessions = index.teams.map(
    (t) => (put(join(showcaseDataDir, t.document.replace(/^data\//, ''))) as ShowcaseTeam).session,
  );
  const list = sessions.map((s) => ({
    session_id: s.session_id,
    created_at: s.created_at,
    phase: 'closed',
    team: s.config.team.name,
    number: s.config.team.number,
    model: s.config.model,
    truth_read: false,
    round: s.config.rounds,
    rounds: s.config.rounds,
    turn: null,
    settings: {
      telemetry: s.config.telemetry,
      instruments: s.config.instruments,
      duties: s.config.duties,
      objective: s.config.objective,
      ...(s.config.handbook_from ? { handbook_from: s.config.handbook_from } : {}),
    },
  }));
  for (const s of sessions)
    writeFileSync(join(out, `${s.session_id}.json`), JSON.stringify(liveViewOf(s)));
  writeFileSync(join(out, 'list.json'), JSON.stringify(list));
  // Chosen from public data only.
  const size = (s: TeamSession) => s.changes.length + s.tests.length + s.radio.length;
  const live = [...sessions].sort(
    (a, b) => size(b) - size(a) || a.session_id.localeCompare(b.session_id),
  )[0];
  writeFileSync(join(out, 'live.json'), JSON.stringify({ session_id: live?.session_id ?? null }));
  return sessions.length;
}
