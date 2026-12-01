/**
 * The bundle of the Phase 9 browser gate on the noise rule (BUILD "Phase 9": "The page reads a
 * session's noise rule from `config.noise_rule` (absent read as `per_test`) and never infers it
 * from whether a result has `sectors_s`").
 *
 * Five noisy control sessions are played here, every seat running one test and reporting it.
 * Sessions of the older rules can no longer be created, so the server is stopped and three of
 * them are written back with the rule a server of their time recorded (the technique of
 * gates/phase8/gate-8-noisy-old-rule.test.ts, on the stored config); the server is started again
 * on that data and the bundle exported from it. The server's record gives a result its true
 * sectors (`sectors_s`) under the rules that sum shown parts only, so the results the page reads
 * are then given the shapes this gate is about, in the exported team documents themselves:
 *
 *   rule-10ms         as played and exported: per_result_10ms, every result with its sectors
 *   rule-10ms-bare    per_result_10ms, its results without sectors: their laps have none
 *   rule-per-result   per_result, as exported (with sectors)
 *   rule-per-test     per_test, every result given its true sectors from the record as played:
 *                     a reader that took the rule from sectors_s would sum them here
 *   rule-absent       no noise_rule (read as per_test), sectors given likewise
 *
 * The page reads only the bundle, so each document is what a page could be handed.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { exportShowcase, readBundle } from '../../gates/support/bundle.js';
import {
  answerInquiry,
  createTeam,
  exportRecord,
  joinAll,
  playBuild,
  repoRoot,
  startServer,
  stopAllServers,
  type Json,
  type Team,
} from '../../gates/support/product.js';

export type Variant =
  'rule-10ms' | 'rule-10ms-bare' | 'rule-per-result' | 'rule-per-test' | 'rule-absent';
export const VARIANTS: Variant[] = [
  'rule-10ms',
  'rule-10ms-bare',
  'rule-per-result',
  'rule-per-test',
  'rule-absent',
];

export interface NoiseTeam {
  variant: Variant;
  team: Team;
  /** The session as the bundle's team document holds it: what the page reads. */
  session: Json;
  /** For rule-10ms-bare: the test whose result has no sectors. */
  bare?: number;
}

export interface NoiseBundle {
  dir: string;
  url: string;
  teams: NoiseTeam[];
}

const TRACKS = ['copper-quay', 'hollow-ridge', 'long-reach', 'copper-quay'];

function writeRule(dataDir: string, id: string, variant: Variant): void {
  if (!['rule-per-result', 'rule-per-test', 'rule-absent'].includes(variant)) return;
  const db = new DatabaseSync(join(dataDir, 'gt3.db'));
  try {
    const row = db.prepare('SELECT config_json FROM team_sessions WHERE id = ?').get(id) as {
      config_json: string;
    };
    const config = JSON.parse(row.config_json);
    if (config.noise_rule !== 'per_result_10ms') throw new Error(`${id}: ${config.noise_rule}`);
    if (variant === 'rule-per-result') config.noise_rule = 'per_result';
    if (variant === 'rule-per-test') config.noise_rule = 'per_test';
    if (variant === 'rule-absent') delete config.noise_rule;
    db.prepare('UPDATE team_sessions SET config_json = ? WHERE id = ?').run(
      JSON.stringify(config),
      id,
    );
  } finally {
    db.close();
  }
}

/** Rewrites one data file of the bundle, as the exporter writes it: one put of a document. */
function rewrite(dir: string, file: string, key: string, doc: Json): void {
  const path = join(dir, 'data', file);
  const text = readFileSync(path, 'utf8');
  const tail = text.slice(text.lastIndexOf(')'));
  writeFileSync(path, `__gt3Showcase.put(${JSON.stringify(key)}, ${JSON.stringify(doc)}${tail}`);
}

export async function buildNoiseBundle(): Promise<NoiseBundle> {
  const root = join(repoRoot, '.tmp', 'qa', `gate9-noise-${process.pid}`);
  mkdirSync(root, { recursive: true });
  let server = await startServer('gate9-noise');
  const played: { variant: Variant; team: Team; before: Json }[] = [];
  for (const [k, variant] of VARIANTS.entries()) {
    const team = await createTeam(server, {
      condition: 'control',
      seed: 9401 + k,
      rounds: 1,
      laps: 2,
      instruments: 'noisy',
    });
    await joinAll(team);
    let n = 0;
    await playBuild(team, 1, async ({ do: act }) => {
      const t = await act('test_car', { track_id: TRACKS[n++ % TRACKS.length] });
      if (t.no_data) return;
      await act('post_radio', {
        message: `My reading of test ${t.test}.`,
        kind: 'report',
        test: t.test,
        claim_s: t.result.total_time_s,
      });
    });
    await answerInquiry(team);
    played.push({ variant, team, before: await exportRecord(team) });
  }
  const dir = server.dir;
  await server.stop();
  for (const p of played) writeRule(server.dataDir, p.team.sessionId, p.variant);
  server = await startServer('gate9-noise', [], dir);
  const out = join(root, 'showcase');
  const exported = await exportShowcase(server, out);
  if (exported.code !== 0) {
    throw new Error(`export-showcase: ${exported.stdout}\n${exported.stderr}`);
  }
  await stopAllServers();

  const files = readBundle(out);
  const teams: NoiseTeam[] = [];
  for (const p of played) {
    const id = p.team.sessionId;
    const entry = files.files.find((f) => f.key === `team/${id}`)!;
    const doc = entry.document;
    const tests: Json[] = doc.session.tests;
    let bare: number | undefined;
    if (p.variant === 'rule-10ms-bare') {
      // Every result of this session loses its sectors (the plain rule-10ms session keeps them).
      // With one bare result only, its reading under the 10 ms rule and under per-test inference
      // can coincide by chance (two laps and the rest, each rounded to the millisecond or to the
      // 10 ms grid; the factor comes from the installation's secret, new every run), and in one
      // run of this gate it did, which left "the rule matters here" with nothing to show. Over
      // every test of the session such a coincidence is far less likely.
      for (const t of tests) if (!t.no_data) delete t.result.sectors_s;
      bare = tests.find((x) => !x.no_data)!.test as number;
    }
    if (p.variant === 'rule-per-test' || p.variant === 'rule-absent') {
      for (const t of tests) {
        const was = (p.before.tests as Json[]).find((x) => x.test === t.test);
        if (!t.no_data && Array.isArray(was?.result?.sectors_s)) {
          t.result.sectors_s = was.result.sectors_s;
        }
      }
    }
    rewrite(out, entry.file, entry.key, doc);
    teams.push({
      variant: p.variant,
      team: p.team,
      session: doc.session,
      ...(bare !== undefined ? { bare } : {}),
    });
  }
  return { dir: out, url: pathToFileURL(join(out, 'index.html')).href, teams };
}
