/**
 * Writes src/lib/brand-marks.ts from the vendored marks in src/assets/brands/ (see its NOTICE.md):
 * each mark's viewBox, its paths' data and fills, and its gradients, unchanged, so the page draws
 * the official colour mark and never a redrawn one. A mark's gradient keeps its stops; only its id
 * is given per instance on the page, so two marks on one page never share one.
 *
 *   pnpm --filter @gt3/web exec tsx scripts/gen-brand-marks.ts
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const pkg = join(import.meta.dirname, '..');
const dir = join(pkg, 'src', 'assets', 'brands');
/** The vendors' colour marks: Claude for every Claude model, Codex for every GPT model. */
const marks: Record<string, string> = { claude: 'claude-color.svg', codex: 'codex-color.svg' };

const attr = (s: string, name: string) => new RegExp(`\\s${name}="([^"]*)"`).exec(s)?.[1];

const out: Record<string, unknown> = {};
for (const [key, file] of Object.entries(marks)) {
  const svg = readFileSync(join(dir, file), 'utf8');
  const viewBox = /viewBox="([^"]+)"/.exec(svg)![1]!;
  const title = /<title>([^<]+)<\/title>/.exec(svg)?.[1] ?? key;
  const paths = [...svg.matchAll(/<path([^>]*?)\/?>/g)].map((m) => {
    const a = m[1]!;
    const fill = attr(a, 'fill') ?? null;
    const url = fill ? /^url\(#([^)]+)\)$/.exec(fill)?.[1] : undefined;
    return {
      d: attr(a, 'd')!,
      evenOdd: /(clip|fill)-rule="evenodd"/.test(a),
      ...(url ? { gradient: url } : { fill }),
    };
  });
  const gradients = [...svg.matchAll(/<linearGradient([^>]*)>([\s\S]*?)<\/linearGradient>/g)].map(
    (m) => ({
      id: attr(m[1]!, 'id')!,
      x1: attr(m[1]!, 'x1')!,
      y1: attr(m[1]!, 'y1')!,
      x2: attr(m[1]!, 'x2')!,
      y2: attr(m[1]!, 'y2')!,
      units: attr(m[1]!, 'gradientUnits') ?? null,
      stops: [...m[2]!.matchAll(/<stop([^>]*?)\/?>/g)].map((s) => ({
        offset: attr(s[1]!, 'offset') ?? '0',
        color: attr(s[1]!, 'stop-color')!,
      })),
    }),
  );
  out[key] = { viewBox, title, paths, gradients };
}
writeFileSync(
  join(pkg, 'src', 'lib', 'brand-marks.ts'),
  `/**
 * The vendors' official colour marks, from src/assets/brands/ (see its NOTICE.md), written by
 * scripts/gen-brand-marks.ts. Do not edit by hand.
 */
export interface BrandMark {
  viewBox: string;
  title: string;
  /** Each path with its own fill, or the id of the mark's gradient it is filled with. */
  paths: readonly { d: string; evenOdd: boolean; fill?: string | null; gradient?: string }[];
  gradients: readonly {
    id: string;
    x1: string;
    y1: string;
    x2: string;
    y2: string;
    units: string | null;
    stops: readonly { offset: string; color: string }[];
  }[];
}

export const BRAND_MARKS: Readonly<Record<string, BrandMark>> = ${JSON.stringify(out, null, 2)};
`,
);
console.log(`brand marks: ${Object.keys(out).join(', ')}`);
