// Assembles showcase and lab bundles from dist-showcase/ and the fixture data, laid out as
// `gt3 export-showcase` and `gt3 lab export` do, into <repo>/.tmp/. Run after build:showcase.
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  rmSync,
  statSync,
} from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { labPage } from '../../cli/src/index';
import { composeFive } from './fixture-five';
import { composeOpen } from './fixture-open';

const pkg = join(import.meta.dirname, '..');
const repo = join(pkg, '..', '..');
const page = join(pkg, 'dist-showcase');
const fixtures = join(pkg, 'fixtures');

export const SHOWCASE_FIXTURE_DIR = join(repo, '.tmp', 'showcase-fixture');
export const SHOWCASE_3_DIR = join(repo, '.tmp', 'showcase-fixture-3');
export const SHOWCASE_3P1_DIR = join(repo, '.tmp', 'showcase-fixture-3p1');
export const LAB_FIXTURE_DIR = join(repo, '.tmp', 'lab-fixture');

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
  from = page,
): void {
  if (!existsSync(join(from, 'index.html'))) {
    throw new Error(
      `${relative(repo, from)}/index.html is missing. Run \`pnpm --filter @gt3/web build:showcase\` first.`,
    );
  }
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  cpSync(from, out, { recursive: true });
  cpSync(data, join(out, 'data'), { recursive: true });
}

export function assembleLab(out = LAB_FIXTURE_DIR): void {
  const files = labPage(page);
  if (!files)
    throw new Error(
      `${relative(repo, page)}/lab.html is missing. Run \`pnpm --filter @gt3/web build:lab\` after build:showcase.`,
    );
  rmSync(out, { recursive: true, force: true });
  for (const [rel, from] of files) {
    mkdirSync(dirname(join(out, rel)), { recursive: true });
    copyFileSync(from, join(out, rel));
  }
  cpSync(join(fixtures, 'lab-1', 'data'), join(out, 'data'), { recursive: true });
}

if (process.argv[1] && import.meta.filename === process.argv[1]) {
  const mb = (n: number) => (n / 1024 / 1024).toFixed(2);
  for (const b of BUNDLES) {
    assembleShowcase(b.out, b.data);
    console.log(
      `Showcase bundle at ${relative(process.cwd(), b.out) || '.'}: page ${mb(size(page))} MB, data ${mb(size(b.data))} MB`,
    );
  }
  console.log(`Showcase bundle at ${relative(process.cwd(), composeFive())}: the five entries`);
  console.log(`Showcase bundle at ${relative(process.cwd(), composeOpen())}: open`);
  if (existsSync(join(page, 'lab.html'))) {
    assembleLab();
    const data = size(join(LAB_FIXTURE_DIR, 'data'));
    console.log(
      `Lab bundle at ${relative(process.cwd(), LAB_FIXTURE_DIR)} (open index.html): page ${mb(size(LAB_FIXTURE_DIR) - data)} MB, data ${mb(data)} MB`,
    );
  } else
    console.log('No lab page built (pnpm --filter @gt3/web build:lab): no lab bundle assembled');
}
