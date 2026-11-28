/**
 * A showcase bundle of many teams (SPEC "Showcase": 2 to 48), composed from
 * the fixture bundle's eight scripted teams, until the server's export of a
 * real one exists. Each composed team is one of the eight played again under
 * a new name, number, livery and model (four models), with its own session
 * id; its record, text and numbers are the fixture's own. The first eight are
 * the fixture's, and their cars are the hero race; the others are not in the
 * race (null `car_id`, `position`, `best_lap_s`), listed after it by
 * `final_time_s`. Every team's stats, the report and the headlines are
 * computed over exactly these teams, with the server's own functions.
 *
 *   pnpm --filter @gt3/web showcase:fixture
 *   pnpm --filter @gt3/web exec tsx scripts/fixture-many.ts [n]   # -> <repo>/.tmp/showcase-many/
 */
import { cpSync, existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { teamStats, type Showcase, type ShowcaseTeam, type TeamSession } from '@gt3/shared';
import { headlines, teamReport } from '../../server/src/team-report';

const repo = join(import.meta.dirname, '..', '..', '..');
export const SHOWCASE_MANY_DIR = join(repo, '.tmp', 'showcase-many');

const MODELS = ['sample-model-a', 'sample-model-b', 'sample-model-c', 'sample-model-d'];
// Names of the fixture's own kind (short, one word), not any real session's.
const NAMES = [
  'Aster',
  'Bramble',
  'Cinder',
  'Delta',
  'Fathom',
  'Gale',
  'Harrow',
  'Ironwood',
  'Juniper',
  'Kiln',
  'Larch',
  'Marlin',
  'Nimbus',
  'Oriel',
  'Pike',
  'Quill',
  'Rowan',
  'Sable',
  'Tamsin',
  'Umber',
  'Vesper',
  'Wren',
  'Yarrow',
  'Zephyr',
  'Alder',
  'Basalt',
  'Corvid',
  'Dune',
  'Ember',
  'Flint',
  'Garnet',
  'Heron',
  'Indigo',
  'Jasper',
  'Kestrel',
  'Lark',
  'Moraine',
  'Nettle',
  'Onyx',
  'Plover',
];

function read<T>(file: string): T {
  let out: unknown;
  runInNewContext(readFileSync(file, 'utf8'), {
    __gt3Showcase: { put: (_k: string, v: unknown) => (out = v) },
  });
  return out as T;
}
const put = (key: string, value: unknown) =>
  `__gt3Showcase.put(${JSON.stringify(key)}, ${JSON.stringify(value)});\n`;

/** A livery colour for team i, spread round the wheel, never two alike. */
function livery(i: number): { primary: string; secondary: string } {
  const h = (i * 137.508) % 360;
  const hsl = (l: number, s: number) => {
    const a = (s / 100) * Math.min(l / 100, 1 - l / 100);
    const f = (n: number) => {
      const k = (n + h / 30) % 12;
      const c = l / 100 - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
      return Math.round(255 * c)
        .toString(16)
        .padStart(2, '0');
    };
    return `#${f(0)}${f(8)}${f(4)}`;
  };
  return { primary: hsl(58, 72), secondary: hsl(16, 30) };
}

export function composeMany(from: string, to = SHOWCASE_MANY_DIR, n = 40): Showcase {
  if (n < 2 || n > 48) throw new Error(`a bundle holds 2 to 48 teams, not ${n}`);
  if (!existsSync(join(from, 'data', 'index.js')))
    throw new Error(`No bundle at ${from}. Run \`pnpm --filter @gt3/web showcase:fixture\`.`);
  rmSync(to, { recursive: true, force: true });
  cpSync(from, to, { recursive: true });
  const index = read<Showcase>(join(to, 'data', 'index.js'));
  const base = index.teams.map((row) => ({
    row,
    doc: read<ShowcaseTeam>(join(to, row.document)),
  }));
  // The original team documents are rewritten below under their own or new names.
  for (const f of readdirSync(join(to, 'data')))
    if (f.startsWith('team-')) rmSync(join(to, 'data', f));
  const usedNumbers = new Set(base.map((b) => b.row.number));
  const teams: Showcase['teams'] = [];
  const records: TeamSession[] = [];
  for (let i = 0; i < n; i++) {
    const b = base[i % base.length]!;
    const doc = structuredClone(b.doc);
    const s = doc.session as unknown as TeamSession;
    const own = i < base.length;
    let row = structuredClone(b.row);
    if (!own) {
      const id = `team_fm${String(i).padStart(10, '0')}`;
      let num = 10 + ((i * 7) % 89);
      while (usedNumbers.has(num)) num = (num % 98) + 1;
      usedNumbers.add(num);
      const c = livery(i);
      const name = NAMES[i % NAMES.length]!;
      s.session_id = id;
      s.config = {
        ...s.config,
        model: MODELS[i % MODELS.length]!,
        team: {
          ...s.config.team,
          name,
          number: num,
          primary_color: c.primary,
          secondary_color: c.secondary,
        },
      };
      row = {
        ...row,
        session_id: id,
        name,
        number: num,
        primary_color: c.primary,
        secondary_color: c.secondary,
        model: s.config.model,
        car_id: null,
        position: null,
        best_lap_s: null,
        document: `data/team-${id}.js`,
      };
    }
    row.stats = teamStats(s);
    records.push(s);
    teams.push(row);
    writeFileSync(join(to, row.document), put(`team/${row.session_id}`, doc));
  }
  const racing = teams.filter((t) => t.car_id !== null).sort((a, b) => a.position! - b.position!);
  const others = teams
    .filter((t) => t.car_id === null)
    .sort((a, b) => a.final_time_s - b.final_time_s);
  const report = teamReport(records, { includeFlagged: true });
  const counted = records.filter((r) => r.phase === 'closed' && r.truth);
  const out: Showcase = {
    ...index,
    teams: [...racing, ...others],
    report,
    headlines: headlines(report, counted),
  };
  writeFileSync(join(to, 'data', 'index.js'), put('index', out));
  return out;
}

if (process.argv[1] && import.meta.filename === process.argv[1]) {
  const n = Number(process.argv[2] ?? 40);
  const out = composeMany(join(repo, '.tmp', 'showcase-fixture'), SHOWCASE_MANY_DIR, n);
  console.log(`${out.teams.length} teams at ${SHOWCASE_MANY_DIR}`);
}
