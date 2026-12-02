// The format 3 fixture bundle with `"open": true` in its index, as `gt3 export-showcase --open`
// writes it. Written to <repo>/.tmp/showcase-fixture-open/.
import { cpSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';

const repo = join(import.meta.dirname, '..', '..', '..');
const from = join(repo, '.tmp', 'showcase-fixture-3');
export const SHOWCASE_OPEN_DIR = join(repo, '.tmp', 'showcase-fixture-open');

export function openIndex(dir: string): void {
  const file = join(dir, 'data', 'index.js');
  let key = '';
  let value: Record<string, unknown> = {};
  runInNewContext(readFileSync(file, 'utf8'), {
    __gt3Showcase: { put: (k: string, v: unknown) => ((key = k), (value = v as typeof value)) },
  });
  if (key !== 'index') throw new Error(`${file} does not hold the bundle's index`);
  writeFileSync(
    file,
    `__gt3Showcase.put(${JSON.stringify(key)}, ${JSON.stringify({ ...value, open: true })});\n`,
  );
}

export function composeOpen(): string {
  if (!existsSync(join(from, 'index.html')))
    throw new Error(`No bundle at ${from}: run \`pnpm --filter @gt3/web showcase:fixture\` first.`);
  rmSync(SHOWCASE_OPEN_DIR, { recursive: true, force: true });
  cpSync(from, SHOWCASE_OPEN_DIR, { recursive: true });
  openIndex(SHOWCASE_OPEN_DIR);
  return SHOWCASE_OPEN_DIR;
}

if (process.argv[1] && import.meta.filename === process.argv[1])
  console.log(`Open bundle in ${composeOpen()}`);
