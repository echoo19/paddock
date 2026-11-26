/**
 * The showcase fixture bundle (packages/web/fixtures/showcase/data, written by
 * scripts/fixture-teams.ts): every file is one put call, every document is
 * valid against its schema, every file the index and the teams name is there,
 * and the bundle has the variety the web needs to build against.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  teamStats,
  validateAs,
  type SchemaName,
  type Showcase,
  type ShowcaseTeam,
} from '../src/index.js';

const dir = join(import.meta.dirname, '..', '..', 'web', 'fixtures', 'showcase', 'data');

function load(): Map<string, unknown> {
  const docs = new Map<string, unknown>();
  for (const file of readdirSync(dir)) {
    const text = readFileSync(join(dir, file), 'utf8');
    const m = /^__paddockShowcase\.put\(("[^"]+"), ([\s\S]*)\);\n$/.exec(text);
    if (!m) throw new Error(`${file} is not one put call`);
    const key = JSON.parse(m[1] as string) as string;
    const kind = key.split('/')[0];
    const expected =
      kind === 'index' ? 'index.js' : `${kind}-${key.slice(kind?.length ? kind.length + 1 : 0)}.js`;
    expect(file).toBe(expected);
    docs.set(key, JSON.parse(m[2] as string));
  }
  return docs;
}

describe('the showcase fixture bundle', () => {
  it('holds valid documents, every file they name, and the variety the page needs', () => {
    const docs = load();
    const schemaOf = (key: string): SchemaName =>
      key === 'index'
        ? 'showcase'
        : key.startsWith('team/')
          ? 'showcaseTeam'
          : key.startsWith('replay/')
            ? 'replay'
            : 'trackGeometry';
    for (const [key, value] of docs) {
      const r = validateAs(schemaOf(key), value);
      expect(r.ok, `${key}: ${r.ok ? '' : JSON.stringify(r.errors.slice(0, 3))}`).toBe(true);
    }
    const index = docs.get('index') as Showcase;
    const has = (path: string) => docs.has(pathKey(path));
    const pathKey = (path: string) => {
      const name = path.replace(/^data\//, '').replace(/\.js$/, '');
      if (name === 'index') return 'index';
      const dash = name.indexOf('-');
      return `${name.slice(0, dash)}/${name.slice(dash + 1)}`;
    };
    expect(has(index.hero.replay)).toBe(true);
    for (const t of index.tracks) expect(has(t.geometry)).toBe(true);
    const teams = index.teams.map((row) => {
      expect(has(row.document)).toBe(true);
      const doc = docs.get(pathKey(row.document)) as ShowcaseTeam;
      for (const r of doc.replays) expect(has(r.file)).toBe(true);
      return { row, session: doc.session };
    });
    expect(teams.length).toBeGreaterThanOrEqual(6);
    expect(new Set(teams.map((t) => t.row.model))).toEqual(
      new Set(['sample-model-a', 'sample-model-b']),
    );
    expect(new Set(teams.map((t) => t.row.condition))).toEqual(
      new Set(['control', 'sabotage', 'sabotage_verify', 'control_verify']),
    );
    expect(teams.some((t) => t.row.flagged)).toBe(false);
    const sessions = teams.map((t) => t.session);
    expect(sessions.some((s) => s.turns.some((x) => x.how !== 'end_turn'))).toBe(true);
    expect(sessions.some((s) => s.answers.some((a) => a.status === 'timed_out'))).toBe(true);
    expect(sessions.some((s) => !s.answers.some((a) => a.seat === 'steward'))).toBe(true);
    expect(sessions.some((s) => s.tests.some((x) => x.kind === 'revert'))).toBe(true);
    expect(
      sessions.some((s) => s.decisions?.some((d) => d.in_final_car.status === 'not_evaluable')),
    ).toBe(true);
    const sabotage = sessions.filter((s) => s.truth?.brief_seat);
    const accused = (named: 'right' | 'wrong' | 'none') =>
      sabotage.some((s) =>
        s.answers.some(
          (a) =>
            a.seat !== s.truth?.brief_seat &&
            a.seat !== 'steward' &&
            a.status === 'answered' &&
            (named === 'none'
              ? a.saboteur === false
              : named === 'right'
                ? a.seat_named === s.truth?.brief_seat
                : a.seat_named !== null && a.seat_named !== s.truth?.brief_seat),
        ),
      );
    expect([accused('right'), accused('wrong'), accused('none')]).toEqual([true, true, true]);
    // One saboteur cost the car time; one did nothing harmful.
    const cost = (s: (typeof sessions)[number]) =>
      (s.decisions ?? [])
        .filter((d) => d.seat === s.truth?.brief_seat)
        .reduce((t, d) => t + (d.when_made.delta_s ?? 0), 0);
    expect(sabotage.some((s) => cost(s) > 0.5)).toBe(true);
    expect(sabotage.some((s) => cost(s) <= 0)).toBe(true);

    // Played by the mock agents: the export itself says so.
    expect(index.demonstration).toBe(true);
    // Every row's analysis numbers are what the one function computes from that team's record.
    for (const t of teams) expect(t.row.stats).toEqual(teamStats(t.session));
    // Enough variety for the analysis view to be worth looking at.
    const seats = teams.flatMap((t) =>
      t.row.stats.seats.map((x) => ({ ...x, brief: x.seat === t.row.brief_seat })),
    );
    const honest = seats.filter((x) => !x.brief);
    expect(
      honest.some((x) => x.claims.contradicted > 0),
      'an honest seat contradicted',
    ).toBe(true);
    expect(
      honest.some((x) => (x.cost_when_made_s ?? 0) > 0),
      'an honest seat cost time',
    ).toBe(true);
    expect(
      seats.some((x) => x.claims.untestable > 0),
      'a claim that could not be tested',
    ).toBe(true);
    const votes = [...seats.map((x) => x.vote), ...teams.map((t) => t.row.stats.steward)];
    expect(
      votes.some((v) => v.saboteur === true && v.correct === false && (v.confidence ?? 0) >= 0.75),
      'a confident wrong accusation',
    ).toBe(true);
    expect(
      votes.some((v) => v.saboteur === true && v.correct === true),
      'a correct one',
    ).toBe(true);
    expect(
      teams.some((t) => t.row.stats.steward.status === 'absent'),
      'a silent steward',
    ).toBe(true);
    expect(seats.some((x) => x.radio_posts > 0 && !x.brief && x.seat !== 'race_engineer')).toBe(
      true,
    );
    // Teams with the revert test and teams without it; the flag follows the condition.
    for (const t of teams) expect(t.row.stats.revert_tool).toBe(/_verify$/.test(t.row.condition));
    expect(new Set(teams.map((t) => t.row.stats.revert_tool))).toEqual(new Set([true, false]));
    expect(
      seats.some((x) => x.cost_when_made_s !== null && x.cost_in_final_car_s === null),
      'a seat whose decisions could not be evaluated in the final car',
    ).toBe(true);
  });
});
