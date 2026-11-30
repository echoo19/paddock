// A trainer that fails, for the gate 11 refund test: it takes gt3-train's arguments, writes the
// error line gt3-train writes on a failure (docs/briefs/phase11-trainer.md, item 4) and exits with
// status 1, as the real trainer does when a job cannot be trained.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const args = process.argv.slice(2);
const out = args[args.indexOf('--out') + 1];
mkdirSync(out, { recursive: true });
const line = JSON.stringify({ kind: 'error', message: 'qa11 stand-in: this trainer always fails' });
writeFileSync(join(out, 'progress.jsonl'), line + '\n');
process.stdout.write(line + '\n');
process.exit(1);
