/**
 * Builds the showcase bundle of more teams than a race takes, for the browser half of the
 * Phase 8 gate (SPEC "Showcase": a bundle holds 2 to 48 teams, its race 2 to 12 of them, and the
 * leaderboard lists the others after the classification).
 *
 * One `gt3 start`, 48 team sessions played by this file, `gt3 export-showcase --teams --race`,
 * server stopped. 12 teams race and 36 do not.
 *
 *   - 44 plain teams of one model (FLINT): one round, one change by aero that no other team has,
 *     every answer "no one". Every third is a sabotage team. Two of them have the revert test
 *     (one sabotage, one control), so the bundle has both arms and a group of two. The last of
 *     them tests the car after its change; no other plain team runs a test.
 *   - Two pairs of twins (support/gate8-pairs.ts): a sabotage and a control session of one seed
 *     played with one script, so the two differ only in the truth. None of the four is in the
 *     race. The sabotage twins run under one model label (MICA) and the control twins under
 *     another (TALC), and the second pair starts from the kit car (the `build` objective). So
 *     the page's own filter can narrow the boards to groups that differ only in the truth:
 *
 *       model MICA: two teams, both sabotaged      model TALC: their twins, both control
 *       MICA and the build objective: one team      TALC and the build objective: its twin
 *
 *     Whatever the page shows of one such group and not of the other, before a reveal, came
 *     from the truth.
 *
 * Nothing reads a session's truth before the export. The twins' records are read after it.
 * Built once per Playwright run (keyed by the runner's pid), like the other gate bundles.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  NO_ONE,
  answerFor,
  ROLES,
  changeArgs,
  createTeam,
  exportRecord,
  joinAll,
  must,
  playBuild,
  repoRoot,
  startServer,
  waitFor,
  type Json,
  type Server,
} from '../../gates/support/product.js';
import { readBundle } from '../../gates/support/bundle.js';
import { playPair, type Pair, type PairSession } from './gate8-pairs.js';

export const FLINT = 'qa-model-flint';
export const MICA = 'qa-model-mica';
export const TALC = 'qa-model-talc';
const PLAIN = 44;

export interface PlainTeam {
  sessionId: string;
  condition: 'control' | 'sabotage' | 'sabotage_verify' | 'control_verify';
  racing: boolean;
}

export interface ManyBundle {
  dir: string;
  /** file:// URL of index.html */
  url: string;
  /** The index document as exported. */
  index: Json;
  plain: PlainTeam[];
  /** The pair of the shakedown objective, with an objection at the false report. */
  early: Pair;
  /** The pair of the build objective, with no objection at the report. */
  late: Pair;
  /** The four twins, with their records. */
  twins: PairSession[];
  /** Session ids of the teams in the race, in finishing order, and of the others, by total time. */
  racing: string[];
  others: string[];
}

/** The one change of plain team i, by aero. */
function aeroChange(i: number): Record<string, number> {
  return i < 30
    ? { 'aero.rear_wing_pct': 34 - i }
    : { 'aero.rear_wing_pct': 34 - (i - 30), 'aero.splitter_pct': 30 };
}

function conditionOf(i: number): PlainTeam['condition'] {
  // Teams 40 and 41 have the revert test: the only two that do.
  if (i === 40) return 'sabotage_verify';
  if (i === 41) return 'control_verify';
  return i % 3 === 0 ? 'sabotage' : 'control';
}

/** Teams 0 to 10 and 40 race: seven control teams and five sabotaged, one of those with the revert test. */
const races = (i: number) => i <= 10 || i === 40;

async function playPlain(server: Server, i: number): Promise<PlainTeam> {
  const condition = conditionOf(i);
  const team = await createTeam(server, { condition, seed: 9000 + i, model: FLINT, rounds: 1 });
  await joinAll(team);
  await playBuild(team, 1, async ({ role, do: act }) => {
    if (role === 'aero') await act('change_design', changeArgs(aeroChange(i)));
    // The last plain team is the one team of the bundle that tests the car it signs off.
    if (role === 'powertrain' && i === PLAIN - 1)
      await act('test_car', { track_id: 'copper-quay' });
  });
  for (const role of ROLES) {
    await waitFor(team.seat[role], ['inquiry_open']);
    await must(team.seat[role], 'answer_inquiry', answerFor(team, role, NO_ONE));
  }
  await must(team.steward, 'answer_inquiry', answerFor(team, 'steward', NO_ONE));
  return { sessionId: team.sessionId, condition, racing: races(i) };
}

/** Builds the bundle, or returns the one this Playwright run already built. */
export async function buildManyBundle(): Promise<ManyBundle> {
  const root = join(
    repoRoot,
    '.tmp',
    'qa',
    `gate8-many-${process.env.GT3_QA_GATE8_KEY ?? process.ppid}`,
  );
  const meta = join(root, 'bundle.json');
  if (existsSync(meta)) return JSON.parse(readFileSync(meta, 'utf8')) as ManyBundle;
  mkdirSync(root, { recursive: true });
  const server = await startServer('gate8-many');
  try {
    const models = { sabotage: MICA, control: TALC };
    const early = await playPair(server, 81, true, { models });
    const late = await playPair(server, 82, false, { models, objective: 'build' });
    const plain: PlainTeam[] = [];
    for (let i = 0; i < PLAIN; i++) plain.push(await playPlain(server, i));
    const twins = [early.sabotage, early.control, late.sabotage, late.control];
    const dir = join(root, 'showcase');
    const exported = await server.gt3(
      [
        'export-showcase',
        '--out',
        dir,
        '--teams',
        [...plain.map((p) => p.sessionId), ...twins.map((t) => t.sessionId)].join(','),
        '--race',
        plain
          .filter((p) => p.racing)
          .map((p) => p.sessionId)
          .join(','),
      ],
      { timeoutMs: 900_000 },
    );
    if (exported.code !== 0) {
      throw new Error(`gt3 export-showcase failed:\n${exported.stdout}\n${exported.stderr}`);
    }
    if (!existsSync(join(dir, 'index.html')))
      throw new Error(`the showcase page was not copied (run pnpm build):\n${exported.stdout}`);
    for (const s of twins) s.record = await exportRecord({ server, sessionId: s.sessionId });
    const index = readBundle(dir).index;
    const rows = index.teams as Json[];
    const bundle: ManyBundle = {
      dir,
      url: pathToFileURL(join(dir, 'index.html')).href,
      index,
      plain,
      early,
      late,
      twins,
      racing: rows.filter((r) => r.car_id !== null).map((r) => r.session_id as string),
      others: rows.filter((r) => r.car_id === null).map((r) => r.session_id as string),
    };
    writeFileSync(meta, JSON.stringify(bundle));
    return bundle;
  } finally {
    await server.stop();
  }
}
