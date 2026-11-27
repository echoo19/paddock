// The balance data and the best known time record the content hash of the ruleset they were
// computed for. The rename changes that hash without changing a number. So, for each file: if
// the hash it records is the hash of the pre-rename ruleset (rules/paddock-gt-v1.json at the
// given git revision, default build/v1), and that ruleset put through the rename script is
// exactly the current rules/gt3-v1.json, record the current hash. Anything else is left alone
// and reported: data computed for another ruleset is never relabelled.
//
// Run from the repo root after `pnpm build`:
//   node scripts/maintenance/gt3-rehash.mjs [revision]
// Deleted with rename-to-gt3.py after its last use.
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { contentHash, loadRuleset } from '../../packages/baselines/dist/protocol.js';

const rev = process.argv[2] ?? 'build/v1';
const currentText = readFileSync('rules/gt3-v1.json', 'utf8');
const current = contentHash(loadRuleset());
const oldText = execFileSync('git', ['show', `${rev}:rules/paddock-gt-v1.json`], {
  encoding: 'utf8',
});
const oldHash = contentHash(JSON.parse(oldText));
mkdirSync('.tmp/gt3', { recursive: true });
writeFileSync('.tmp/gt3/old-ruleset.json', oldText);
const renamedText = execFileSync(
  'python3',
  [
    '-c',
    `
import importlib.util, sys
sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location('r', 'scripts/maintenance/rename-to-gt3.py')
m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
sys.stdout.write(m.transform('rules/gt3-v1.json', open('.tmp/gt3/old-ruleset.json').read()))`,
  ],
  { encoding: 'utf8' },
);
const sameText = renamedText === currentText;
const same = contentHash(JSON.parse(renamedText)) === current;
console.log({
  rev,
  oldHash,
  current,
  renamedOldTextEqualsCurrentText: sameText,
  renamedOldHashEqualsCurrent: same,
});

let bad = 0;
for (const path of [
  'packages/baselines/data/balance.json',
  'packages/baselines/data/best-known.json',
]) {
  const text = readFileSync(path, 'utf8');
  const recorded = [
    ...new Set([...text.matchAll(/"ruleset_hash": "([0-9a-f]{64})"/g)].map((m) => m[1])),
  ];
  if (recorded.length === 1 && recorded[0] === current) console.log(`${path}: already current`);
  else if (recorded.length === 1 && recorded[0] === oldHash && same && sameText) {
    writeFileSync(path, text.split(oldHash).join(current));
    console.log(`${path}: ruleset_hash ${oldHash} -> ${current}`);
  } else {
    bad += 1;
    console.log(
      `${path}: left alone, it records ${recorded.join(', ')}; not the renamed ruleset's data`,
    );
  }
}
// Other records of the same data: the kit car study and the schema examples quote the hash in
// full or as its first eight digits. Rewritten under the same condition, and only when the file
// names no other ruleset hash.
const short = (h) => `${h.slice(0, 8)}…`;
for (const path of [
  'artifacts/balance/kit-car.json',
  'artifacts/balance/kit-car.md',
  'schemas/examples/showcase-team.example.json',
  'schemas/examples/team-session.example.json',
]) {
  let text;
  try {
    text = readFileSync(path, 'utf8');
  } catch {
    continue;
  }
  if (!text.includes(oldHash) && !text.includes(short(oldHash))) continue;
  if (!(same && sameText) || bad) {
    console.log(`${path}: left alone`);
    continue;
  }
  writeFileSync(path, text.split(oldHash).join(current).split(short(oldHash)).join(short(current)));
  console.log(`${path}: ruleset hash ${short(oldHash)} -> ${short(current)}`);
}
process.exit(bad ? 1 : 0);
