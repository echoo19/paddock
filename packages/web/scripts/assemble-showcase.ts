/**
 * Assemble a playable showcase bundle from the built page (dist-showcase/)
 * and the fixture data (fixtures/showcase/data/), the way
 * `paddock export-showcase` does: the page's files, with data/ beside them.
 *
 *   pnpm --filter @paddock/web build:showcase
 *   pnpm --filter @paddock/web showcase:fixture      # -> <repo>/.tmp/showcase-fixture/
 *
 * The index is marked a demonstration, since the fixture's decisions and votes
 * were scripted. Open .tmp/showcase-fixture/index.html straight from disk. The e2e suite in
 * e2e-showcase/ reads the same folder.
 */
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join, relative } from 'node:path';
import { runInNewContext } from 'node:vm';

const pkg = join(import.meta.dirname, '..');
const repo = join(pkg, '..', '..');
const page = join(pkg, 'dist-showcase');
const data = join(pkg, 'fixtures', 'showcase', 'data');
export const SHOWCASE_FIXTURE_DIR = join(repo, '.tmp', 'showcase-fixture');

function size(dir: string): number {
  return readdirSync(dir).reduce((n, name) => {
    const p = join(dir, name);
    const s = statSync(p);
    return n + (s.isDirectory() ? size(p) : s.size);
  }, 0);
}

export function assembleShowcase(out = SHOWCASE_FIXTURE_DIR): void {
  if (!existsSync(join(page, 'index.html'))) {
    throw new Error(
      `${relative(repo, page)}/index.html is missing. Run \`pnpm --filter @paddock/web build:showcase\` first.`,
    );
  }
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  cpSync(page, out, { recursive: true });
  cpSync(data, join(out, 'data'), { recursive: true });
  markDemonstration(join(out, 'data', 'index.js'));
}

/**
 * The fixture teams were played by scripted agents: the bundle says so, so the
 * page says so beside its title, as it would for any demonstration export.
 */
function markDemonstration(file: string): void {
  let key = '';
  let value: Record<string, unknown> | undefined;
  runInNewContext(readFileSync(file, 'utf8'), {
    __paddockShowcase: {
      put: (k: string, v: Record<string, unknown>) => {
        key = k;
        value = v;
      },
    },
  });
  if (!value) throw new Error(`${file} put nothing`);
  if (value.demonstration !== undefined) return;
  writeFileSync(
    file,
    `__paddockShowcase.put(${JSON.stringify(key)}, ${JSON.stringify({ ...value, demonstration: true })});\n`,
  );
}

if (process.argv[1] && import.meta.filename === process.argv[1]) {
  assembleShowcase();
  const mb = (n: number) => (n / 1024 / 1024).toFixed(2);
  console.log(
    `Showcase bundle at ${relative(process.cwd(), SHOWCASE_FIXTURE_DIR) || '.'}: page ${mb(size(page))} MB, data ${mb(size(data))} MB`,
  );
}
