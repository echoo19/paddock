// Chrome colors derived in OKLCH from base, accent and contrast; scripts/gen-tokens.ts writes them.

export interface Lch {
  l: number;
  c: number;
  h: number;
  /** Opacity, 0 to 1; 1 when absent. */
  a?: number;
}

export interface ThemeInputs {
  base: Lch;
  accent: Lch;
  /** 1 is the default look. Above 1 each ink's distance from white is divided by it. */
  contrast: number;
}

/** Jet black ground, near-white accent: color is spent only where it means something. */
export const THEME: ThemeInputs = {
  base: { l: 0, c: 0, h: 0 },
  accent: { l: 0.93, c: 0, h: 0 },
  contrast: 1,
};

export const HAIRLINE_HEX = '#1f1f1f';

/** What `prefers-contrast: more` asks for. */
export const HIGH_CONTRAST = 1.6;

/** Fixed-hue meanings. Lightness lifts with contrast at half the inks' rate, so hue holds. */
const SEMANTIC = {
  // Also sabotage. A darker red (#eb6263) reads only 4.41:1 on the pressed surface, under 4.5:1.
  danger: oklchOfHex('#fb575d'),
  caution: { l: 0.87, c: 0.16, h: 95 },
  // At least 0.1 from every entry tone in OKLab. Under deutan vision it cannot stay apart from
  // every tone, so a fastest lap is also marked by a stopwatch glyph or a filled tag.
  fastest: { l: 0.69, c: 0.22, h: 312 },
  // 0.155 from the nearest entry tone in OKLab, 0.15 or more under simulated color blindness.
  personal: { l: 0.79, c: 0.17, h: 152 },
  series2: { l: 0.8, c: 0.1, h: 215 },
} as const;

/** Lightness above the ground. */
export const ELEVATION = {
  // Nothing is below jet black.
  sunk: 0,
  ground: 0,
  // #0a0a0a, #111111, #181818.
  panel: 0.145,
  raised: 0.178,
  pressed: 0.208,
} as const;

/** Distance from white at contrast 1. `ink-3` is an alias of `ink-2`. */
const INK = { ink: 0.04, 'ink-2': 0.3, 'ink-3': 0.3 } as const;

const CONTROL_ABOVE_GROUND = 0.52;

export type ThemeTokens = Record<string, Lch>;

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** OKLCH to linear sRGB, unclamped (Ottosson's OKLab matrices). */
export function toLinearRgb(c: Lch): [number, number, number] {
  const hr = (c.h * Math.PI) / 180;
  const a = c.c * Math.cos(hr);
  const b = c.c * Math.sin(hr);
  const l = (c.l + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (c.l - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (c.l - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
}

export function inGamut(c: Lch): boolean {
  return toLinearRgb(c).every((v) => v >= -0.0005 && v <= 1.0005);
}

/** Reduce chroma in 0.005 steps until inside sRGB. */
function fit(c: Lch): Lch {
  let out = { ...c };
  while (!inGamut(out) && out.c > 0) out = { ...out, c: Math.max(0, out.c - 0.005) };
  return out;
}

/** A little more chroma in the mid-tones, where a cast is felt least. */
function neutral(base: Lch, l: number): Lch {
  const mid = 1 - Math.abs(2 * l - 1);
  return { l, c: base.c * (1 + 0.6 * mid), h: base.h };
}

/** sRGB hex to OKLCH, exact enough that `css` of the result rounds back to the same hex. */
export function oklchOfHex(hex: string): Lch & { hex: string } {
  const n = parseInt(hex.slice(1), 16);
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => {
    const c = v / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const L = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
  const A = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const B = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  const h = ((Math.atan2(B, A) * 180) / Math.PI + 360) % 360;
  return { l: L, c: Math.hypot(A, B), h, hex: hex.toLowerCase() };
}

/**
 * Vendor hue per model, the second model of a vendor a lighter step: Fable 5.2, Opus 5.5,
 * GPT 6.2 Astra, GPT 6.2 Sol, GPT 6 Luna, GPT 6.1 Terra. Each is 3:1 or more on the panel.
 */
export const ENTRY_HEX = [
  '#e9a68c',
  '#d97757',
  '#a9beff',
  '#7a9dff',
  '#a9beff',
  '#7a9dff',
] as const;
export const ENTRY_TONES: readonly (Lch & { hex: string })[] = ENTRY_HEX.map(oklchOfHex);

export function deriveTheme(input: ThemeInputs = THEME): ThemeTokens {
  const { base, accent } = input;
  const k = Math.max(1, input.contrast);
  const g = base.l;
  const t: ThemeTokens = {};
  for (const [name, dl] of Object.entries(ELEVATION)) t[name] = neutral(base, g + dl);
  // More contrast lifts the hairline like an ink.
  const hair = { ...oklchOfHex(HAIRLINE_HEX), c: 0, h: 0 };
  const line = k === 1 ? hair : { l: 1 - (1 - hair.l) / Math.sqrt(k), c: 0, h: 0 };
  t.rule = line;
  t.edge = line;
  t.control = neutral(base, clamp(g + CONTROL_ABOVE_GROUND * k, 0, 0.9));
  for (const [name, d] of Object.entries(INK)) t[name] = neutral(base, 1 - d / k);
  t.overlay = { ...t.sunk!, a: 0.92 };
  t.scrim = { ...t.sunk!, a: 0.6 };

  t.accent = fit(accent);
  t['accent-hover'] = fit({ l: accent.l + 0.05, c: accent.c * 0.75, h: accent.h + 6 });
  t['on-accent'] = { l: 0.2, c: accent.c * 0.1875, h: accent.h };
  t['accent-press'] = fit({ l: accent.l - 0.05, c: accent.c, h: accent.h - 2 });

  // A color given as a hex stays that hex at contrast 1.
  const lift = (s: Lch & { hex?: string }): Lch =>
    k === 1 && s.hex ? s : fit({ ...strip(s), l: 1 - (1 - s.l) / Math.sqrt(k) });
  const danger = lift(SEMANTIC.danger);
  t.danger = danger;
  t['danger-fill'] = fit({ l: SEMANTIC.danger.l - 0.13, c: SEMANTIC.danger.c, h: danger.h + 2 });
  t['danger-soft'] = { ...t['danger-fill'], a: 0.12 };
  t['on-danger'] = { l: 0.99, c: 0, h: 0 };
  const caution = lift(SEMANTIC.caution);
  t.caution = caution;
  t['on-caution'] = { l: 0.2, c: 0.03, h: caution.h };
  t['timing-fastest'] = lift(SEMANTIC.fastest);
  t['timing-fastest-fill'] = fit({
    l: SEMANTIC.fastest.l - 0.18,
    c: SEMANTIC.fastest.c + 0.02,
    h: SEMANTIC.fastest.h,
  });
  t['on-timing-fastest'] = { l: 0.99, c: 0, h: 0 };
  t['timing-personal'] = lift(SEMANTIC.personal);
  t['series-1'] = { ...t['ink-2']! };
  t['series-2'] = lift(SEMANTIC.series2);
  ENTRY_TONES.forEach((e, i) => (t[`entry-${i + 1}`] = lift(e)));
  // Read by canvas-side code; no layer casts a shadow.
  t.shade = { l: 0, c: 0, h: 0 };
  return t;
}

/** Drop the source hex once math has moved the color. */
const strip = ({ hex: _h, ...c }: Lch & { hex?: string }): Lch => c;

const num = (v: number, d: number) => {
  const s = v.toFixed(d).replace(/0+$/, '').replace(/\.$/, '');
  return s === '-0' ? '0' : s;
};

export function css(c: Lch & { hex?: string }): string {
  const a = c.a !== undefined && c.a < 1 ? ` / ${num(c.a, 2)}` : '';
  // Enough precision to round back to the source hex.
  if (c.hex) return `oklch(${num(c.l, 4)} ${num(c.c, 4)} ${num(c.h, 2)}${a})`;
  return `oklch(${num(c.l, 3)} ${num(c.c, 4)} ${num(c.h, 1)}${a})`;
}

/** Token order and group headings. */
const GROUPS: [string, string[]][] = [
  [
    'Neutrals by elevation, then hairlines, then the three text levels',
    [
      'ground',
      'sunk',
      'panel',
      'raised',
      'pressed',
      'rule',
      'edge',
      'control',
      'ink',
      'ink-2',
      'ink-3',
      'overlay',
      'scrim',
    ],
  ],
  ['The accent and its states', ['accent', 'accent-hover', 'accent-press', 'on-accent']],
  ['Meanings', ['danger', 'danger-fill', 'danger-soft', 'on-danger', 'caution', 'on-caution']],
  [
    'Timing and chart series',
    [
      'timing-fastest',
      'timing-fastest-fill',
      'on-timing-fastest',
      'timing-personal',
      'series-1',
      'series-2',
    ],
  ],
  [
    'The entries, one tone per model',
    ['entry-1', 'entry-2', 'entry-3', 'entry-4', 'entry-5', 'entry-6'],
  ],
];

function declarations(t: ThemeTokens, indent: string): string[] {
  const out: string[] = [];
  for (const [title, names] of GROUPS) {
    out.push(`${indent}/* ${title}. */`);
    for (const n of names) out.push(`${indent}--${n}: ${css(t[n]!)};`);
  }
  out.push(`${indent}/* Elevation: none; floating layers rest on a fill step and the hairline. */`);
  out.push(`${indent}--shadow-float: none;`);
  out.push(`${indent}--shadow-overlay: none;`);
  return out;
}

export const GENERATED_BEGIN =
  '/* @generated theme: scripts/gen-tokens.ts from src/lib/theme.ts. Do not edit by hand. */';
export const GENERATED_END = '/* @end generated theme */';

/** The default look, then only what more contrast changes. */
export function themeCss(input: ThemeInputs = THEME, high = HIGH_CONTRAST): string {
  const base = deriveTheme(input);
  const more = deriveTheme({ ...input, contrast: high });
  const changed = Object.keys(more).filter((n) => css(more[n]!) !== css(base[n]!));
  const moreLines = declarations(more, '    ').filter((line) => {
    const m = /^\s*--([a-z0-9-]+):/.exec(line);
    return m ? changed.includes(m[1]!) : false;
  });
  return [
    GENERATED_BEGIN,
    ':root {',
    ...declarations(base, '  '),
    '}',
    `/* More contrast: the same derivation at contrast ${high}. */`,
    '@media (prefers-contrast: more) {',
    '  :root {',
    ...moreLines,
    '  }',
    '}',
    GENERATED_END,
  ].join('\n');
}
