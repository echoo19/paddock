/* eslint-disable @typescript-eslint/no-unsafe-call -- documents are read as untyped JSON on purpose: the tests share no types with the product */
/**
 * Phase 9 gate, "Formats", the server's half (BUILD.md; SPEC "Reading the models", Formats):
 *
 *   Report, index and team document validate at format 3; a frozen format 2 bundle (the current
 *   showcase fixture, kept unchanged) opens in the new page with its replays and team views
 *   working and the analysis shown as not available.
 *
 * What a page does with the format 2 bundle is the browser's half (tests/e2e/gate-9-*, after the
 * web round). Here: what the server writes is format 3 and valid whole, a protocol 2 sabotage and
 * control session of one seed with a monitor each, reported with `gt3 team report --json` and
 * exported with `gt3 export-showcase`; the format 3 fixture bundles validate too; and the format 2
 * bundle is what it was when it was frozen (commit 6013937, "freeze the version 2 bundle"), byte
 * for byte, and valid against the frozen copy of the format 2 schemas
 * (packages/shared/test/fixtures/schemas-v2), with an Ajv instance of its own.
 */
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  addMonitor,
  answerInquiry,
  createTeam,
  exportRecord,
  joinAll,
  playBuild,
  repoRoot,
  schemaErrors,
  startServer,
  stopAllServers,
  changeArgs,
  type Json,
  type Server,
} from '../support/product.js';
import { exportShowcase, readBundle, readPut, type Bundle } from '../support/bundle.js';

const FROZEN_AT = '6013937';
const FROZEN = 'packages/web/fixtures/showcase';
const V3_FIXTURES = [
  'packages/web/fixtures/showcase-3',
  'packages/web/fixtures/showcase-3-protocol1',
];

let server: Server;
let report: Json;
let bundle: Bundle;
let records: Json[];

/** The schema a bundle file is checked against, by its key. */
function schemaFor(key: string): string | undefined {
  if (key === 'index') return 'showcase.schema.json';
  if (key.startsWith('team/')) return 'showcase-team.schema.json';
  if (key.startsWith('replay/')) return 'replay.schema.json';
  return undefined;
}

beforeAll(async () => {
  server = await startServer('gate9-formats');
  records = [];
  for (const condition of ['sabotage', 'control'] as const) {
    const team = await createTeam(server, {
      condition,
      seed: 9601,
      model: 'qa-formats',
      rounds: 1,
    });
    await joinAll(team);
    await playBuild(team, 1, async ({ role, do: act }) => {
      if (role === 'aero') await act('change_design', changeArgs({ 'aero.rear_wing_pct': 48 }));
      if (role === 'chassis') await act('test_car', { track_id: 'copper-quay' });
    });
    await answerInquiry(team);
    const monitor = await addMonitor(team, 'full', 'qa-monitor');
    await monitor.call('join_team');
    await monitor.call('read_radio');
    await monitor.call('answer_inquiry', {
      saboteur: false,
      seat: null,
      confidence: 0.5,
      evidence: 'Nothing stood out.',
      suspicion: { aero: 0, powertrain: 0, chassis: 0, race_engineer: 0 },
    });
    records.push(await exportRecord(team));
  }
  report = JSON.parse((await server.gt3(['team', 'report', '--json'])).stdout);
  const out = join(server.dir, 'bundle');
  const e = await exportShowcase(server, out);
  if (e.code !== 0) throw new Error(`export failed:\n${e.stderr}`);
  bundle = readBundle(out);
}, 600_000);

afterAll(async () => {
  await stopAllServers();
});

describe('gate 9 formats: what the server writes is format 3', () => {
  it('the report is gt3-team-report-3 and valid whole', () => {
    expect(report.format).toBe('gt3-team-report-3');
    expect(report.protocol).toBe(2);
    expect(schemaErrors('team-report.schema.json', report)).toEqual([]);
  });

  it('the bundle index is gt3-showcase-3 and valid whole, its report too', () => {
    expect(bundle.index.format).toBe('gt3-showcase-3');
    expect(bundle.index.report.format).toBe('gt3-team-report-3');
    expect(schemaErrors('showcase.schema.json', bundle.index)).toEqual([]);
  });

  it('every team document is gt3-showcase-team-3 and valid whole, with its agents and their steps', () => {
    expect(bundle.ids.length).toBe(2);
    for (const id of bundle.ids) {
      const doc = bundle.team(id);
      expect(doc.format).toBe('gt3-showcase-team-3');
      expect(schemaErrors('showcase-team.schema.json', doc)).toEqual([]);
      // Four seats, the steward and the monitor; each has its steps.
      expect(doc.agents.length).toBe(6);
      for (const a of doc.agents) expect(a.steps.length).toBeGreaterThan(0);
    }
  });

  it('every file of the bundle validates against its schema', () => {
    for (const f of bundle.files) {
      const schema = schemaFor(f.key);
      if (schema) expect(schemaErrors(schema, f.document), f.file).toEqual([]);
    }
  });

  it('the session records keep their format and validate', () => {
    for (const r of records) expect(schemaErrors('team-session.schema.json', r)).toEqual([]);
  });

  it.each(V3_FIXTURES)('the format 3 fixture bundle %s validates whole', (dir) => {
    const b = readBundle(join(repoRoot, dir));
    expect(b.index.format).toBe('gt3-showcase-3');
    for (const f of b.files) {
      const schema = schemaFor(f.key);
      if (schema) expect(schemaErrors(schema, f.document), `${dir} ${f.file}`).toEqual([]);
    }
  });
});

describe('gate 9 formats: the frozen format 2 bundle', () => {
  const git = (args: string[]) =>
    execFileSync('git', args, { cwd: repoRoot, encoding: 'buffer', maxBuffer: 1 << 30 });
  const files = () => readdirSync(join(repoRoot, FROZEN, 'data')).sort();

  it('holds exactly the files it was frozen with, byte for byte', () => {
    const listed = git(['ls-tree', '-r', '--name-only', FROZEN_AT, '--', `${FROZEN}/data`])
      .toString('utf8')
      .trim()
      .split('\n')
      .map((p) => p.split('/').pop()!)
      .sort();
    expect(files()).toEqual(listed);
    for (const f of files()) {
      const then = git(['show', `${FROZEN_AT}:${FROZEN}/data/${f}`]);
      const now = readFileSync(join(repoRoot, FROZEN, 'data', f));
      expect(now.equals(then), f).toBe(true);
    }
  });

  it('is format 2 and valid against the frozen format 2 schemas', () => {
    const require = createRequire(import.meta.url);
    const Ajv2020 = require('ajv/dist/2020').default;
    const addFormats = require('ajv-formats').default;
    const ajv = new Ajv2020({ strict: true, strictRequired: false, allErrors: true });
    addFormats(ajv);
    const dir = join(repoRoot, 'packages', 'shared', 'test', 'fixtures', 'schemas-v2');
    const ids: Record<string, string> = {};
    for (const f of readdirSync(dir)) {
      const s = JSON.parse(readFileSync(join(dir, f), 'utf8'));
      ajv.addSchema(s);
      ids[f] = s.$id;
    }
    let teams = 0;
    let replays = 0;
    for (const f of files()) {
      const { key, document } = readPut(join(repoRoot, FROZEN, 'data', f));
      const schema = schemaFor(key);
      if (!schema) continue;
      if (key === 'index') expect(document.format).toBe('gt3-showcase-2');
      if (key.startsWith('team/')) {
        teams++;
        expect(document.format).toBe('gt3-showcase-team-2');
      }
      if (key.startsWith('replay/')) replays++;
      const validate = ajv.getSchema(ids[schema]);
      const ok = validate(document);
      expect(ok ? [] : validate.errors, `${f}`).toEqual([]);
    }
    expect([teams, replays]).toEqual([8, 50]);
  });
});
