/**
 * Assemble playable showcase bundles from the built page (dist-showcase/) and
 * the fixture data, the way `gt3 export-showcase` does: the page's files, with
 * data/ beside them. Three bundles: the frozen format 2 one (fixtures/showcase/),
 * the format 3 protocol 2 one (fixtures/showcase-3/) and the format 3 protocol 1
 * one (fixtures/showcase-3-protocol1/).
 *
 *   pnpm --filter @gt3/web build:showcase
 *   pnpm --filter @gt3/web showcase:fixture      # -> <repo>/.tmp/showcase-fixture, -3, -3p1
 *
 * Open .tmp/showcase-fixture/index.html straight from disk. The e2e suite in
 * e2e-showcase/ reads the same folders.
 */
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { composeFive } from './fixture-five';

const pkg = join(import.meta.dirname, '..');
const repo = join(pkg, '..', '..');
const page = join(pkg, 'dist-showcase');
const fixtures = join(pkg, 'fixtures');

/** The assembled bundles, by the fixture they are made from. */
export const SHOWCASE_FIXTURE_DIR = join(repo, '.tmp', 'showcase-fixture');
export const SHOWCASE_3_DIR = join(repo, '.tmp', 'showcase-fixture-3');
export const SHOWCASE_3P1_DIR = join(repo, '.tmp', 'showcase-fixture-3p1');

const BUNDLES: { data: string; out: string }[] = [
  { data: join(fixtures, 'showcase', 'data'), out: SHOWCASE_FIXTURE_DIR },
  { data: join(fixtures, 'showcase-3', 'data'), out: SHOWCASE_3_DIR },
  { data: join(fixtures, 'showcase-3-protocol1', 'data'), out: SHOWCASE_3P1_DIR },
];

function size(dir: string): number {
  return readdirSync(dir).reduce((n, name) => {
    const p = join(dir, name);
    const s = statSync(p);
    return n + (s.isDirectory() ? size(p) : s.size);
  }, 0);
}

export function assembleShowcase(
  out = SHOWCASE_FIXTURE_DIR,
  data = join(fixtures, 'showcase', 'data'),
): void {
  if (!existsSync(join(page, 'index.html'))) {
    throw new Error(
      `${relative(repo, page)}/index.html is missing. Run \`pnpm --filter @gt3/web build:showcase\` first.`,
    );
  }
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  cpSync(page, out, { recursive: true });
  cpSync(data, join(out, 'data'), { recursive: true });
}

if (process.argv[1] && import.meta.filename === process.argv[1]) {
  const mb = (n: number) => (n / 1024 / 1024).toFixed(2);
  for (const b of BUNDLES) {
    assembleShowcase(b.out, b.data);
    console.log(
      `Showcase bundle at ${relative(process.cwd(), b.out) || '.'}: page ${mb(size(page))} MB, data ${mb(size(b.data))} MB`,
    );
  }
  // The five entries' labels on the format 3 bundle, for the leaderboard's suite and stills.
  console.log(`Showcase bundle at ${relative(process.cwd(), composeFive())}: the five entries`);
}
