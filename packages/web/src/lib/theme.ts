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

/** The product's one look. */
export const THEME: ThemeInputs = {
  base: { l: 0.172, c: 0.004, h: 165 },
  accent: { l: 0.77, c: 0.16, h: 58 },
  contrast: 1,
};

/** What `prefers-contrast: more` asks for. */
export const HIGH_CONTRAST = 1.6;

/**
 * Meanings with fixed hues (DESIGN.md 2.1): failure, caution, the two timing
 * colors and the second chart series. Their lightness is lifted with the
 * contrast like the inks are, at half the rate, so a mark keeps its hue.
 */
const SEMANTIC = {
  danger: { l: 0.68, c: 0.2, h: 22 },
  caution: { l: 0.87, c: 0.16, h: 95 },
  fastest: { l: 0.68, c: 0.2, h: 305 },
  personal: { l: 0.79, c: 0.17, h: 152 },
  series2: { l: 0.8, c: 0.1, h: 215 },
} as const;

/** Surfaces by elevation: lightness above (or below) the ground. */
export const ELEVATION = {
  sunk: -0.03,
  ground: 0,
  panel: 0.033,
  raised: 0.073,
  pressed: 0.113,
} as const;

/** The three text levels as their distance from white at contrast 1. */
const INK = { ink: 0.04, 'ink-2': 0.18, 'ink-3': 0.31 } as const;

/** Hairlines and control edges as their distance above the panel or the ground at contrast 1. */
const LINES = { rule: 0.065, edge: 0.11 } as const;
const CONTROL_ABOVE_GROUND = 0.373;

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

/**
 * The five entries' tones (DESIGN.md section 17), for each one's harness mark: Claude Code with
 * Fable 5.2, Anthropic's coral; Claude Code with Opus 5.5, Anthropic's sand; Codex with GPT 6.2
 * Astra, OpenAI's teal, kept off the timing green; Codex with GPT 6.2 Sol, a cool blue beside it;
 * Prime Agent with GPT 6.2 Astra, a rose, as Prime Intellect's own palette is monochrome. Each is
 * 3:1 or more on the ground and the panel, and none sits on a timing color.
 */
export const ENTRY_TONES: readonly Lch[] = [
  { l: 0.72, c: 0.13, h: 42 },
  { l: 0.85, c: 0.08, h: 78 },
  { l: 0.76, c: 0.11, h: 190 },
  { l: 0.78, c: 0.1, h: 250 },
  { l: 0.8, c: 0.11, h: 350 },
];

export function deriveTheme(input: ThemeInputs = THEME): ThemeTokens {
  const { base, accent } = input;
  const k = Math.max(1, input.contrast);
  const g = base.l;
  const t: ThemeTokens = {};
  for (const [name, dl] of Object.entries(ELEVATION)) t[name] = neutral(base, g + dl);
  const panel = g + ELEVATION.panel;
  t.rule = neutral(base, panel + LINES.rule * k);
  t.edge = neutral(base, panel + LINES.edge * k);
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

  const lift = (s: Lch): Lch => fit({ ...s, l: 1 - (1 - s.l) / Math.sqrt(k) });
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
  // The shadow under the floating layers is the ground's hue, near black.
  t.shade = { l: 0.08, c: base.c, h: base.h };
  return t;
}

const num = (v: number, d: number) => {
  const s = v.toFixed(d).replace(/0+$/, '').replace(/\.$/, '');
  return s === '-0' ? '0' : s;
};

export function css(c: Lch): string {
  const a = c.a !== undefined && c.a < 1 ? ` / ${num(c.a, 2)}` : '';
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
  ['The five entries', ['entry-1', 'entry-2', 'entry-3', 'entry-4', 'entry-5']],
];

function declarations(t: ThemeTokens, indent: string): string[] {
  const out: string[] = [];
  for (const [title, names] of GROUPS) {
    out.push(`${indent}/* ${title}. */`);
    for (const n of names) out.push(`${indent}--${n}: ${css(t[n]!)};`);
  }
  const shade = t.shade!;
  out.push(`${indent}/* Elevation: floating layers only. */`);
  out.push(`${indent}--shadow-float: 0 8px 24px ${css({ ...shade, a: 0.5 })};`);
  out.push(`${indent}--shadow-overlay: 0 24px 56px ${css({ ...shade, a: 0.6 })};`);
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
