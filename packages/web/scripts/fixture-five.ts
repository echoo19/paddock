/**
 * The format 3 fixture bundle with its first five teams labelled as the five real entries (Claude
 * Code with Fable 5.2 and with Opus 5.5, Codex with GPT 6.2 Astra and with GPT 6.2 Sol, Prime Agent
 * with GPT 6.2 Astra), for the leaderboard's stills and the browser suite until a real bundle of the
 * five exists. Only the labels change: each team's index row gains `harness` (the field the round
 * proposes for the contract) and its `model`, and its document's `config.model`; every number is
 * the fixture's own. Written into .tmp, never into fixtures/.
 *
 *   pnpm --filter @gt3/web showcase:fixture
 *   pnpm --filter @gt3/web exec tsx scripts/fixture-five.ts   # -> <repo>/.tmp/showcase-fixture-five/
 */
import { cpSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';

const repo = join(import.meta.dirname, '..', '..', '..');
const from = join(repo, '.tmp', 'showcase-fixture-3');
export const SHOWCASE_FIVE_DIR = join(repo, '.tmp', 'showcase-fixture-five');

export const FIVE = [
  { harness: 'claude_code', model: 'claude-fable-5-2' },
  { harness: 'claude_code', model: 'claude-opus-5-5' },
  { harness: 'codex_cli', model: 'gpt-6.2-astra' },
  { harness: 'codex_cli', model: 'gpt-6.2-sol' },
  { harness: 'prime_agent', model: 'gpt-6.2-astra' },
] as const;

function read(file: string): { key: string; value: Record<string, unknown> } {
  let key = '';
  let value: Record<string, unknown> = {};
  runInNewContext(readFileSync(file, 'utf8'), {
    __gt3Showcase: { put: (k: string, v: unknown) => ((key = k), (value = v as typeof value)) },
  });
  return { key, value };
}
const write = (file: string, key: string, value: unknown) =>
  writeFileSync(file, `__gt3Showcase.put(${JSON.stringify(key)}, ${JSON.stringify(value)});\n`);

export function composeFive(): string {
  if (!existsSync(join(from, 'index.html')))
    throw new Error(`No bundle at ${from}: run \`pnpm --filter @gt3/web showcase:fixture\` first.`);
  rmSync(SHOWCASE_FIVE_DIR, { recursive: true, force: true });
  cpSync(from, SHOWCASE_FIVE_DIR, { recursive: true });
  const idxFile = join(SHOWCASE_FIVE_DIR, 'data', 'index.js');
  const idx = read(idxFile);
  const teams = idx.value.teams as { model: string; document: string; harness?: string }[];
  FIVE.forEach((e, i) => {
    const row = teams[i]!;
    row.model = e.model;
    row.harness = e.harness;
    const file = join(SHOWCASE_FIVE_DIR, row.document);
    const doc = read(file);
    const s = doc.value.session as { config: { model: string } };
    s.config.model = e.model;
    write(file, doc.key, doc.value);
  });
  write(idxFile, idx.key, idx.value);
  return SHOWCASE_FIVE_DIR;
}

if (process.argv[1] && import.meta.filename === process.argv[1])
  console.log(`Five entries in ${composeFive()}`);
