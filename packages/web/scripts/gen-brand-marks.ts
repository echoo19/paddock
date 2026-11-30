/**
 * Writes src/lib/brand-marks.ts from the vendored marks in src/assets/brands/ (see its NOTICE.md):
 * each mark's viewBox and its paths' data, unchanged, so the page draws the official mark with
 * `currentColor` and never a redrawn one.
 *
 *   pnpm --filter @gt3/web exec tsx scripts/gen-brand-marks.ts
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const pkg = join(import.meta.dirname, '..');
const dir = join(pkg, 'src', 'assets', 'brands');
const marks: Record<string, string> = { claude_code: 'claudecode.svg', codex_cli: 'codex.svg' };
const out: Record<
  string,
  { viewBox: string; title: string; paths: { d: string; evenOdd: boolean }[] }
> = {};
for (const [key, file] of Object.entries(marks)) {
  const svg = readFileSync(join(dir, file), 'utf8');
  const viewBox = /viewBox="([^"]+)"/.exec(svg)![1]!;
  const title = /<title>([^<]+)<\/title>/.exec(svg)?.[1] ?? key;
  const evenOdd = /fill-rule="evenodd"/.test(svg);
  const paths = [...svg.matchAll(/<path([^>]*)\sd="([^"]+)"/g)].map((m) => ({
    d: m[2]!,
    evenOdd: evenOdd || /(clip|fill)-rule="evenodd"/.test(m[1] ?? ''),
  }));
  out[key] = { viewBox, title, paths };
}
writeFileSync(
  join(pkg, 'src', 'lib', 'brand-marks.ts'),
  `/**\n * The harnesses' official marks, from src/assets/brands/ (see its NOTICE.md), written by\n * scripts/gen-brand-marks.ts. Do not edit by hand.\n */\nexport interface BrandMark {\n  viewBox: string;\n  title: string;\n  paths: readonly { d: string; evenOdd: boolean }[];\n}\n\nexport const BRAND_MARKS: Readonly<Record<string, BrandMark>> = ${JSON.stringify(out, null, 2)};\n`,
);
console.log(`brand marks: ${Object.keys(out).join(', ')}`);
