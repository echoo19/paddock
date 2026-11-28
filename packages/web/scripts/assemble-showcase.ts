/**
 * Assemble a playable showcase bundle from the built page (dist-showcase/)
 * and the fixture data (fixtures/showcase/data/), the way
 * `gt3 export-showcase` does: the page's files, with data/ beside them.
 *
 *   pnpm --filter @gt3/web build:showcase
 *   pnpm --filter @gt3/web showcase:fixture      # -> <repo>/.tmp/showcase-fixture/
 *
 * Open .tmp/showcase-fixture/index.html straight from disk. The e2e suite in
 * e2e-showcase/ reads the same folder.
 */
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { addLeads } from './add-leads';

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
      `${relative(repo, page)}/index.html is missing. Run \`pnpm --filter @gt3/web build:showcase\` first.`,
    );
  }
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  cpSync(page, out, { recursive: true });
  cpSync(data, join(out, 'data'), { recursive: true });
  // The "where to start" list, by the rules the exporter is asked to run (scripts/add-leads.ts).
  addLeads(out);
}

if (process.argv[1] && import.meta.filename === process.argv[1]) {
  assembleShowcase();
  const mb = (n: number) => (n / 1024 / 1024).toFixed(2);
  console.log(
    `Showcase bundle at ${relative(process.cwd(), SHOWCASE_FIXTURE_DIR) || '.'}: page ${mb(size(page))} MB, data ${mb(size(data))} MB`,
  );
}
