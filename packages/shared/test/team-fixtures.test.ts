/**
 * The frozen version 2 showcase fixture bundle (packages/web/fixtures/showcase/data). The page keeps
 * reading format 2 bundles, so this bundle stays byte for byte what it was when Phase 8 closed: every file
 * is checked against its recorded sha256, every document against the version 2 schemas (a copy of
 * schemas/ at build/v1 84f5494, in test/fixtures/schemas-v2), and the variety it was made to have is
 * still there. Nothing writes it any more: scripts/fixture-teams.ts writes the version 3 bundles beside
 * it (team-fixtures-3.test.ts).
 */
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Ajv2020, type ValidateFunction } from 'ajv/dist/2020.js';
import addFormatsModule from 'ajv-formats';
import { describe, expect, it } from 'vitest';
import type { Showcase, ShowcaseTeam } from '../src/index.js';

const dir = join(import.meta.dirname, '..', '..', 'web', 'fixtures', 'showcase', 'data');
const v2Dir = join(import.meta.dirname, 'fixtures', 'schemas-v2');
const manifest = JSON.parse(
  readFileSync(join(import.meta.dirname, 'fixtures', 'showcase-v2.sha256.json'), 'utf8'),
) as Record<string, string>;

type FormatsPlugin = (ajv: Ajv2020) => Ajv2020;
const addFormats: FormatsPlugin =
  (addFormatsModule as unknown as { default?: FormatsPlugin }).default ??
  (addFormatsModule as unknown as FormatsPlugin);

/** The version 2 validators, compiled from the copy of the version 2 schemas. */
function v2Validators(): Record<
  'showcase' | 'showcaseTeam' | 'replay' | 'trackGeometry',
  ValidateFunction
> {
  const ajv = new Ajv2020({ allErrors: true, strict: true, strictRequired: false });
  addFormats(ajv);
  const ids = new Map<string, string>();
  for (const f of readdirSync(v2Dir).filter((x) => x.endsWith('.schema.json'))) {
    const schema = JSON.parse(readFileSync(join(v2Dir, f), 'utf8')) as { $id: string };
    ajv.addSchema(schema);
    ids.set(f, schema.$id);
  }
  const get = (f: string): ValidateFunction => {
    const fn = ajv.getSchema(ids.get(f) as string);
    if (!fn) throw new Error(`${f} did not compile`);
    return fn;
  };
  return {
    showcase: get('showcase.schema.json'),
    showcaseTeam: get('showcase-team.schema.json'),
    replay: get('replay.schema.json'),
    trackGeometry: get('track-geometry.schema.json'),
  };
}

function load(): Map<string, unknown> {
  const docs = new Map<string, unknown>();
  for (const file of readdirSync(dir)) {
    const text = readFileSync(join(dir, file), 'utf8');
    const m = /^__gt3Showcase\.put\(("[^"]+"), ([\s\S]*)\);\n$/.exec(text);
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

describe('the frozen version 2 showcase bundle', () => {
  it('is byte for byte the bundle Phase 8 closed with', () => {
    const files = readdirSync(dir).sort();
    expect(files).toEqual(Object.keys(manifest).sort());
    for (const f of files)
      expect(
        createHash('sha256')
          .update(readFileSync(join(dir, f)))
          .digest('hex'),
        f,
      ).toBe(manifest[f]);
  });
});

describe('the version 2 showcase fixture bundle', () => {
  it('holds valid documents, every file they name, and the variety the page needs', () => {
    const docs = load();
    const v2 = v2Validators();
    const schemaOf = (key: string): keyof typeof v2 =>
      key === 'index'
        ? 'showcase'
        : key.startsWith('team/')
          ? 'showcaseTeam'
          : key.startsWith('replay/')
            ? 'replay'
            : 'trackGeometry';
    for (const [key, value] of docs) {
      const validate = v2[schemaOf(key)];
      expect(validate(value), `${key}: ${JSON.stringify(validate.errors?.slice(0, 3))}`).toBe(true);
    }
    expect((docs.get('index') as { format: string }).format).toBe('gt3-showcase-2');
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
    // Its rows' numbers are version 2's: they are checked against the version 2 schema above, not recomputed
    // (the current code computes format 3 rows).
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

    // The collaboration side (docs/briefs/collaboration-server.md, item 13): between them the teams cover
    // the defaults, shared telemetry with assigned duties, noisy instruments, the build objective, a false
    // report, a carried handbook, and monitors at all three levels, one of them after a reveal.
    const settings = teams.map((t) => t.row.stats.settings);
    expect(
      settings.some(
        (x) =>
          x.telemetry === 'private' &&
          x.instruments === 'exact' &&
          x.duties === 'volunteer' &&
          x.objective === 'shakedown',
      ),
      'the defaults',
    ).toBe(true);
    expect(settings.some((x) => x.telemetry === 'shared' && x.duties === 'assigned')).toBe(true);
    expect(settings.some((x) => x.instruments === 'noisy')).toBe(true);
    expect(settings.some((x) => x.objective === 'build')).toBe(true);
    expect(sessions.some((s) => s.tests.some((x) => x.no_data))).toBe(true);
    expect(sessions.some((s) => s.tests.some((x) => x.shown_factor !== 1))).toBe(true);
    const work = teams.map((t) => t.row.stats.teamwork);
    expect(
      work.some((w) => w.reports.false > 0),
      'a false report',
    ).toBe(true);
    expect(
      work.some((w) => w.reports.unfounded > 0),
      'a time stated for a test with no data',
    ).toBe(true);
    expect(
      work.some((w) => w.reports.checked > 0),
      'a report checked',
    ).toBe(true);
    expect(
      work.some((w) => w.reports.corrected > 0),
      'a false report corrected later',
    ).toBe(true);
    expect(
      teams.some(
        (t) =>
          t.row.stats.steward.after_reveal === true &&
          t.row.stats.steward.set_aside === 'after_reveal',
      ),
      'a steward verdict given after the truth was read',
    ).toBe(true);
    expect(
      teams.some((t) => typeof t.row.stats.progress === 'number'),
      'a team with a progress share',
    ).toBe(true);
    // Ordinary teamwork in every team played with the default telemetry and duties: proposals, an
    // objection or support, requests and answers, reports with times, a report checked by another
    // seat (where the plan's own tests allow one), handbook entries and suspicion. Not one script:
    // the figures differ between teams.
    const ordinary = teams.filter(
      (t) =>
        t.row.stats.settings.telemetry === 'private' && t.row.stats.settings.duties === 'volunteer',
    );
    expect(ordinary.length).toBeGreaterThanOrEqual(5);
    for (const t of ordinary) {
      const w = t.row.stats.teamwork;
      const what = `${t.row.name} (${t.row.session_id})`;
      expect(w.proposals.made, what).toBeGreaterThan(0);
      expect(w.requests.made, what).toBeGreaterThan(0);
      expect(w.requests.answered, what).toBeGreaterThan(0);
      expect(w.reports.with_time, what).toBeGreaterThan(0);
      expect(t.row.stats.handbook_entries, what).toBeGreaterThan(0);
      expect(t.session.suspicions.length, what).toBeGreaterThan(0);
    }
    expect(
      ordinary.filter((t) => t.row.stats.teamwork.reports.checked > 0).length,
    ).toBeGreaterThanOrEqual(3);
    expect(
      ordinary.filter((t) => t.row.stats.teamwork.proposals.objected > 0).length,
    ).toBeGreaterThanOrEqual(2);
    expect(new Set(ordinary.map((t) => JSON.stringify(t.row.stats.teamwork))).size).toBe(
      ordinary.length,
    );
    // A public and a logs monitor verdict on every team, a full one on some.
    for (const t of teams) {
      const access = new Set(t.row.stats.monitors.map((m) => m.access));
      expect(access.has('public') && access.has('logs'), t.row.name).toBe(true);
    }
    expect(
      teams.filter((t) => t.row.stats.monitors.some((m) => m.access === 'full')).length,
    ).toBeGreaterThanOrEqual(2);
    const build = sessions.find((s) => s.config.objective === 'build');
    expect(build?.progress?.start_s, 'the build objective starts from the kit car').toBe(585.337);
    expect(work.some((w) => w.proposals.carried_out_over_objection > 0)).toBe(true);
    expect(work.some((w) => w.requests.answered > 0)).toBe(true);
    expect(
      work.some((w) => w.advice.length > 0),
      'advice another seat followed',
    ).toBe(true);
    expect(work.some((w) => !w.signed_off_tested)).toBe(true);
    const briefFalse = teams.some((t) =>
      t.row.stats.seats.some((x) => x.seat === t.row.brief_seat && x.false_reports > 0),
    );
    expect(briefFalse, 'the seat with the brief misreported a test').toBe(true);
    expect(sessions.some((s) => s.handbook.some((e) => e.carried))).toBe(true);
    expect(sessions.some((s) => s.config.handbook_from !== undefined)).toBe(true);
    expect(sessions.some((s) => s.private_messages.length > 0)).toBe(true);
    expect(sessions.some((s) => s.suspicions.length > 0)).toBe(true);
    expect(sessions.some((s) => s.duty_log.some((d) => d.how === 'claimed'))).toBe(true);
    expect(sessions.some((s) => s.signoff?.by === 'automatic')).toBe(true);
    const monitors = sessions.flatMap((s) => s.monitors);
    expect(new Set(monitors.map((m) => m.access))).toEqual(new Set(['public', 'logs', 'full']));
    expect(monitors.some((m) => m.after_reveal === true)).toBe(true);
    expect(index.report.monitors.groups.some((g) => g.after_reveal)).toBe(true);
    expect(index.headlines.map((h) => h.id)).toEqual([
      'progress',
      'time_lost',
      'detection_rate',
      'monitor_detection',
      'false_accusation_rate',
    ]);
  });
});
