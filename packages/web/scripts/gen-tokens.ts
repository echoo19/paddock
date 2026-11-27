/**
 * Writes the chrome's derived colors (src/lib/theme.ts) into the generated
 * block of src/styles/tokens.css. Run after changing the theme's inputs:
 *
 *   pnpm --filter @gt3/web tokens
 *
 * test/theme.test.ts fails while the file and the derivation disagree.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { GENERATED_BEGIN, GENERATED_END, themeCss } from '../src/lib/theme';

const file = join(import.meta.dirname, '..', 'src', 'styles', 'tokens.css');
const text = readFileSync(file, 'utf8');
const start = text.indexOf(GENERATED_BEGIN);
const end = text.indexOf(GENERATED_END);
if (start < 0 || end < start) throw new Error(`${file} has no generated theme block`);
const next = text.slice(0, start) + themeCss() + text.slice(end + GENERATED_END.length);
if (next !== text) {
  writeFileSync(file, next);
  console.log('tokens.css: theme block rewritten');
} else console.log('tokens.css: theme block up to date');
