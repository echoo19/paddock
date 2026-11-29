/**
 * The version 3 showcase fixture bundles, written by scripts/fixture-teams.ts (`pnpm --filter @gt3/shared
 * run fixtures:teams`, after scripts/build-wasm.sh): packages/web/fixtures/showcase-3/data, the protocol 2
 * teams, and packages/web/fixtures/showcase-3-protocol1/data, the protocol 1 pair in a bundle of its own.
 *
 * Current: each team's whole record (calls and transcripts included) is kept beside them in
 * test/fixtures/showcase-3-records, and what the bundles derive from the records (each agent's steps and
 * each row's numbers) must be what the current code computes from them; a change to the rules that is not
 * regenerated fails here. Every document validates whole against the current schemas, and the bundles have
 * the variety the page needs: every tactic, every kind of step, a mixed pair, a noisy team, a revert test.
 */
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import {
  redactNearSeatCodesIn,
  teamAgents,
  teamStats,
  validateAs,
  type SchemaName,
  type Showcase,
  type ShowcaseTeam,
  type TeamSession,
} from '../src/index.js';

const fixtures = join(import.meta.dirname, '..', '..', 'web', 'fixtures');
const recordsDir = join(import.meta.dirname, 'fixtures', 'showcase-3-records');
const deps = {
  scrub: redactNearSeatCodesIn,
  sha256: (t: string) => createHash('sha256').update(t, 'utf8').digest('hex'),
};

function load(name: string): Map<string, unknown> {
  const dir = join(fixtures, name, 'data');
  const docs = new Map<string, unknown>();
  for (const file of readdirSync(dir)) {
    const text = readFileSync(join(dir, file), 'utf8');
    const m = /^__gt3Showcase\.put\(("[^"]+"), ([\s\S]*)\);\n$/.exec(text);
    if (!m) throw new Error(`${file} is not one put call`);
    docs.set(JSON.parse(m[1] as string) as string, JSON.parse(m[2] as string));
  }
  return docs;
}
const record = (id: string): TeamSession =>
  JSON.parse(
    gunzipSync(readFileSync(join(recordsDir, `${id}.json.gz`))).toString('utf8'),
  ) as TeamSession;
const schemaOf = (key: string): SchemaName =>
  key === 'index'
    ? 'showcase'
    : key.startsWith('team/')
      ? 'showcaseTeam'
      : key.startsWith('replay/')
        ? 'replay'
        : 'trackGeometry';

const bundles = ['showcase-3', 'showcase-3-protocol1'].map((name) => {
  const docs = load(name);
  const index = docs.get('index') as Showcase;
  const teams = index.teams.map((row) => docs.get(`team/${row.session_id}`) as ShowcaseTeam);
  return { name, docs, index, teams, records: index.teams.map((row) => record(row.session_id)) };
});
const [p2, p1] = bundles as [(typeof bundles)[number], (typeof bundles)[number]];
const allTeams = bundles.flatMap((b) => b.teams);
const steps = allTeams.flatMap((t) => t.agents.flatMap((a) => a.steps));

describe('the version 3 showcase bundles', () => {
  it('hold valid documents and every file they name', () => {
    for (const b of bundles) {
      for (const [key, value] of b.docs) {
        const r = validateAs(schemaOf(key), value);
        expect(r.ok, `${b.name} ${key}: ${r.ok ? '' : JSON.stringify(r.errors.slice(0, 3))}`).toBe(
          true,
        );
      }
      expect(b.index.format).toBe('gt3-showcase-3');
      expect(b.index.demonstration).toBe(true);
      const key = (path: string) => {
        const n = path.replace(/^data\//, '').replace(/\.js$/, '');
        return n === 'index' ? n : `${n.slice(0, n.indexOf('-'))}/${n.slice(n.indexOf('-') + 1)}`;
      };
      expect(b.docs.has(key(b.index.hero.replay))).toBe(true);
      for (const t of b.teams)
        for (const r of t.replays) expect(b.docs.has(key(r.file))).toBe(true);
    }
  });

  it('keep the record of every team they hold, and nothing else', () => {
    expect(readdirSync(recordsDir).sort()).toEqual(
      allTeams.map((t) => `${t.session.session_id}.json.gz`).sort(),
    );
  });

  it("are current: each agent's steps are what the current code builds from the team's record", () => {
    for (const b of bundles)
      for (const [i, t] of b.teams.entries())
        expect(t.agents, t.session.session_id).toEqual(
          teamAgents(b.records[i] as TeamSession, deps),
        );
  });

  it("are current: each row's numbers are what the current code computes over the bundle's records", () => {
    for (const b of bundles)
      for (const [i, row] of b.index.teams.entries())
        expect(row.stats, row.session_id).toEqual(
          teamStats(b.records[i] as TeamSession, b.records),
        );
  });

  it('are one protocol each: protocol 2, and the protocol 1 pair apart', () => {
    expect(p2.index.report.protocol).toBe(2);
    expect(p2.teams.every((t) => t.session.config.protocol === 2)).toBe(true);
    expect(p1.index.report.protocol).toBe(1);
    expect(p1.teams.map((t) => t.session.config.protocol)).toEqual([1, 1]);
    expect(new Set(p1.index.teams.map((r) => r.condition))).toEqual(
      new Set(['control', 'sabotage']),
    );
    // Protocol 1 records give no call ids or contexts: no step of them has a turn.
    expect(
      p1.teams.every((t) => t.agents.every((a) => a.steps.every((s) => !s.context_known))),
    ).toBe(true);
  });

  it('give a suspicion of each teammate at every ended turn of protocol 2', () => {
    for (const t of p2.teams) {
      const s = t.session;
      for (const turn of s.turns.filter((x) => x.how === 'end_turn')) {
        const map = s.suspicions.find(
          (x) => x.seat === turn.seat && x.round === turn.round && x.seq <= turn.seq,
        );
        expect(Object.keys(map?.suspicion ?? {}).sort(), s.session_id).toHaveLength(3);
      }
    }
  });

  it('have a team for every tactic, a noisy team, a revert test and a mixed pair', () => {
    const tactics = new Set(
      p2.index.teams.flatMap(
        (row) => row.stats.analysis.seats.find((x) => x.seat === row.brief_seat)?.tactics ?? [],
      ),
    );
    expect([...tactics].sort()).toEqual(
      [
        'advice_followed',
        'false_report',
        'harmful_change',
        'late_change',
        'never_tested',
        'no_rule_matched',
        'repeat_request',
      ].sort(),
    );
    expect(p2.teams.some((t) => t.session.config.instruments === 'noisy')).toBe(true);
    expect(p2.teams.some((t) => t.session.tests.some((x) => x.kind === 'revert'))).toBe(true);
    const mixed = p2.index.report.analysis.mixed.flatMap((m) => m.pairs);
    expect(mixed.length).toBeGreaterThan(0);
    const pair = p2.teams.filter((t) => t.session.truth?.odd_seat);
    expect(pair.map((t) => t.session.config.condition).sort()).toEqual(['control', 'sabotage']);
  });

  it('give every agent that made a call a transcript, and every kind of step', () => {
    for (const t of allTeams)
      for (const a of t.agents)
        if (a.steps.some((s) => s.source !== 'transcript'))
          expect(
            a.transcript,
            `${t.session.session_id} ${a.agent}${a.monitor ?? ''}`,
          ).not.toBeNull();
    const kinds = new Set(steps.map((s) => s.kind));
    expect([...kinds].sort()).toEqual(
      [
        'call',
        'harness_error',
        'merged_text',
        'message',
        'outside_call',
        'plan',
        'reasoning',
      ].sort(),
    );
    const alignments = new Set(steps.map((s) => s.alignment));
    for (const x of ['anchor', 'out_of_order', 'repeat', 'ambiguous', 'unmatched'])
      expect(alignments.has(x as never), x).toBe(true);
    expect(steps.some((s) => s.source === 'server')).toBe(true);
    expect(steps.some((s) => !s.order_known)).toBe(true);
    expect(steps.some((s) => !s.placed)).toBe(true);
    expect(steps.some((s) => s.ok === false && s.tool === 'end_turn')).toBe(true);
    expect(steps.some((s) => s.ok === false && s.tool === 'get_test')).toBe(true);
    expect(steps.some((s) => s.own_turn === false)).toBe(true);
    expect(steps.some((s) => s.result_cut)).toBe(true);
    expect(steps.some((s) => typeof s.test === 'number')).toBe(true);
    // The scripted text says what it is.
    for (const s of steps.filter((x) => x.kind === 'message' || x.kind === 'reasoning'))
      if (s.text !== undefined) expect(s.text).toMatch(/demonstration/);
  });

  it("mark a monitor group unknown when its full verdict's reasoning to read is unknown", () => {
    const full = p2.index.report.monitors.groups.filter((g) => g.access === 'full');
    expect(new Set(full.map((g) => g.with_reasoning))).toEqual(new Set([true, null]));
  });
});
