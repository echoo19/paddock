/**
 * The chrome's colors, derived from three inputs in OKLCH (DESIGN.md section
 * 14): the base (the ground's lightness, the neutrals' hue and chroma), the
 * accent, and the contrast. Everything else is math on those three, so equal
 * lightness reads as equal weight across hues and a high-contrast setting is
 * one number. `scripts/gen-tokens.ts` writes the result into the generated
 * block of styles/tokens.css; test/theme.test.ts fails when the file and the
 * derivation drift apart, and asserts the contrast of every text and mark pair
 * at both settings.
 *
 * The pixel art keeps its own palette (src/pixel/palette.ts), and the four
 * seat colors keep the values their search found (lib/car-change.ts): at one
 * shared lightness no four hues stay apart from the status colors under
 * simulated color-blind vision, so they are inputs here, not outputs.
 */

export interface Lch {
  l: number;
  c: number;
  h: number;
  /** Opacity, 0 to 1; 1 when absent. */
  a?: number;
}

export interface ThemeInputs {
  /** The ground: the page's lightness, and the neutrals' hue and chroma. */
  base: Lch;
  /** The one accent: the primary action, live state, focus, checks, fills. */
  accent: Lch;
  /**
   * 1 is the product's look. Above 1 the text inks and the hairlines move away
   * from the ground (each ink's distance from white is divided by it), so a
   * reader who asks the system for more contrast gets it from one number.
   */
  contrast: number;
}

/**
 * The product's one look (the design pass, 2026-11-30): a jet black ground with no cast, and the
 * accent a near-white, so colour is spent only where it means something (the entry tones, sabotage,
 * the timing colours). The primary action is a white fill with black ink; the focus ring is white.
 */
export const THEME: ThemeInputs = {
  base: { l: 0, c: 0, h: 0 },
  accent: { l: 0.93, c: 0, h: 0 },
  contrast: 1,
};

/** The hairline every rule and edge is drawn in at the product's contrast. */
export const HAIRLINE_HEX = '#1f1f1f';

/** What `prefers-contrast: more` asks for. */
export const HIGH_CONTRAST = 1.6;

/**
 * Meanings with fixed hues (DESIGN.md 2.1): failure, caution, the two timing
 * colors and the second chart series. Their lightness is lifted with the
 * contrast like the inks are, at half the rate, so a mark keeps its hue.
 */
const SEMANTIC = {
  // Failure, and sabotage where the page shows it: #fb575d. The post's sabotage red (#eb6263) is
  // 0.03 from it in OKLab but reads 4.41:1 on the pressed surface, under the 4.5:1 text floor, so
  // the page keeps this one for both and the post's charts can take it (see the round's report).
  danger: oklchOfHex('#fb575d'),
  caution: { l: 0.87, c: 0.16, h: 95 },
  // Fastest lap: moved on 2026-11-30 from 0.68 0.2 305, 0.07 from the Opus violet, the least that
  // puts it 0.1 from every entry tone (the entries' own floor) and keeps the seat colors' 0.095
  // under every simulated vision: 0.034 in OKLab, to a redder, fuller purple. Under deutan vision
  // nothing between the seat lavender, the Opus violet and the Luna pink stays apart, so the
  // treatment carries it there: a fastest lap is a stopwatch glyph or a filled tag, an entry tone
  // only ever a harness mark.
  fastest: { l: 0.69, c: 0.22, h: 312 },
  // Personal best stays where it was: 0.155 from the Astra aqua in OKLab (0.15 or more under
  // simulated protan, deutan and tritan vision), more than the entries keep from each other.
  personal: { l: 0.79, c: 0.17, h: 152 },
  series2: { l: 0.8, c: 0.1, h: 215 },
} as const;

/** Surfaces by elevation: lightness above (or below) the ground. */
export const ELEVATION = {
  // Nothing is below jet black: the wells (inputs, the canvas surround) are the ground itself.
  sunk: 0,
  ground: 0,
  // #0a0a0a, #111111, #181818: the floating layers, a hover, a press.
  panel: 0.145,
  raised: 0.178,
  pressed: 0.208,
} as const;

/**
 * The text levels as their distance from white at contrast 1. There is one grey for everything
 * secondary (labels, units, meta, ticks): `ink-3` is the same grey, kept as a name so older styles
 * read it; new styles write `ink-2`.
 */
const INK = { ink: 0.04, 'ink-2': 0.3, 'ink-3': 0.3 } as const;

const CONTROL_ABOVE_GROUND = 0.52;

export type ThemeTokens = Record<string, Lch>;

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** OKLCH to linear sRGB, unclamped. */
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

/** The color with its chroma reduced, in 0.005 steps, until it is inside sRGB. */
function fit(c: Lch): Lch {
  let out = { ...c };
  while (!inGamut(out) && out.c > 0) out = { ...out, c: Math.max(0, out.c - 0.005) };
  return out;
}

/** Neutral chroma: the base's, a little higher in the mid-tones where a cast is felt least. */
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
 * The entries' tones (DESIGN.md section 17), one per model, the exact hexes of the post's charts
 * (Jake approved them on 2026-11-30): Fable 5.2, Opus 5.5, GPT 6.2 Astra, GPT 6.2 Sol, and the
 * protocol 1 models GPT 6 Luna and GPT 6.1 Terra. Each is 3:1 or more on the ground and the panel;
 * the timing colors were moved off them, not the other way round.
 */
export const ENTRY_HEX = [
  '#e76624',
  '#9887ef',
  '#00a888',
  '#338ced',
  '#e24d8b',
  '#d28e05',
] as const;
export const ENTRY_TONES: readonly (Lch & { hex: string })[] = ENTRY_HEX.map(oklchOfHex);

export function deriveTheme(input: ThemeInputs = THEME): ThemeTokens {
  const { base, accent } = input;
  const k = Math.max(1, input.contrast);
  const g = base.l;
  const t: ThemeTokens = {};
  for (const [name, dl] of Object.entries(ELEVATION)) t[name] = neutral(base, g + dl);
  // The one hairline (#1f1f1f) for rules and edges alike; more contrast lifts it like an ink.
  const hair = { ...oklchOfHex(HAIRLINE_HEX), c: 0, h: 0 };
  const line = k === 1 ? hair : { l: 1 - (1 - hair.l) / Math.sqrt(k), c: 0, h: 0 };
  t.rule = line;
  t.edge = line;
  t.control = neutral(base, clamp(g + CONTROL_ABOVE_GROUND * k, 0, 0.9));
  for (const [name, d] of Object.entries(INK)) t[name] = neutral(base, 1 - d / k);
  // The broadcast panels: sunk at 92% over the canvas.
  t.overlay = { ...t.sunk!, a: 0.92 };
  // Under the command menu and the shortcut sheet: the page, dimmed.
  t.scrim = { ...t.sunk!, a: 0.6 };

  t.accent = fit(accent);
  t['accent-hover'] = fit({ l: accent.l + 0.05, c: accent.c * 0.75, h: accent.h + 6 });
  t['on-accent'] = { l: 0.2, c: accent.c * 0.1875, h: accent.h };
  // Pressed is a step darker than rest, as hover is a step lighter.
  t['accent-press'] = fit({ l: accent.l - 0.05, c: accent.c, h: accent.h - 2 });

  // A color given as a hex stays that hex at the product's contrast.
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
  // At the product's contrast the tones are the charts' hexes exactly; more contrast lifts them.
  ENTRY_TONES.forEach((e, i) => (t[`entry-${i + 1}`] = lift(e)));
  // Kept for the canvas-side code that reads it; no layer casts a shadow.
  t.shade = { l: 0, c: 0, h: 0 };
  return t;
}

/** A color without its source hex, once math has moved it. */
const strip = ({ hex: _h, ...c }: Lch & { hex?: string }): Lch => c;

const num = (v: number, d: number) => {
  const s = v.toFixed(d).replace(/0+$/, '').replace(/\.$/, '');
  return s === '-0' ? '0' : s;
};

export function css(c: Lch & { hex?: string }): string {
  const a = c.a !== undefined && c.a < 1 ? ` / ${num(c.a, 2)}` : '';
  // A color given as a hex is written with the precision it needs to round back to that hex.
  if (c.hex) return `oklch(${num(c.l, 4)} ${num(c.c, 4)} ${num(c.h, 2)}${a})`;
  return `oklch(${num(c.l, 3)} ${num(c.c, 4)} ${num(c.h, 1)}${a})`;
}

/** The order tokens are written in, with the comment that heads each group. */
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
  // No shadows (the design pass): a floating layer stands off on its fill and its hairline.
  out.push(`${indent}/* Elevation: none; floating layers rest on a fill step and the hairline. */`);
  out.push(`${indent}--shadow-float: none;`);
  out.push(`${indent}--shadow-overlay: none;`);
  return out;
}

export const GENERATED_BEGIN =
  '/* @generated theme: scripts/gen-tokens.ts from src/lib/theme.ts. Do not edit by hand. */';
export const GENERATED_END = '/* @end generated theme */';

/** The generated block of tokens.css: the product's look, then what more contrast changes. */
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
