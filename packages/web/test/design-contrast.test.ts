/**
 * Contrast of every text and control pair, computed from the derived theme
 * (src/lib/theme.ts, which tokens.css is held to by test/theme.test.ts), at
 * the product's contrast and at the high-contrast setting: WCAG 2 relative
 * luminance, translucent fills composited over what they sit on. DESIGN.md
 * sections 2.1 and 14 and the "not done until" list. The conversion is this
 * file's own, so the derivation is checked by a second implementation.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { deriveTheme, HIGH_CONTRAST, THEME, type ThemeTokens } from '../src/lib/theme';
import { ROLE_OKLCH, ROLES } from '../src/lib/car-change';

type Rgb = [number, number, number];
interface Color {
  rgb: Rgb; // linear sRGB
  alpha: number;
  inGamut: boolean;
}

function oklch(L: number, C: number, h: number, alpha = 1): Color {
  const hr = (h * Math.PI) / 180;
  const a = C * Math.cos(hr);
  const b = C * Math.sin(hr);
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const rgb: Rgb = [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
  const inGamut = rgb.every((v) => v >= -0.001 && v <= 1.001);
  return { rgb: rgb.map((v) => Math.min(1, Math.max(0, v))) as Rgb, alpha, inGamut };
}

let colors = new Map<string, Color>();
function use(t: ThemeTokens) {
  colors = new Map(
    Object.entries(t).map(([n, c]) => [`--${n}`, oklch(c.l, c.c, c.h, c.a ?? 1)] as const),
  );
}

function get(name: string): Color {
  const c = colors.get(name);
  if (!c) throw new Error(`no color token ${name}`);
  return c;
}

/** A translucent color painted over an opaque one. */
function over(top: Color, under: Color): Color {
  return {
    rgb: top.rgb.map((v, i) => v * top.alpha + under.rgb[i]! * (1 - top.alpha)) as Rgb,
    alpha: 1,
    inGamut: true,
  };
}

const lum = (c: Color) => 0.2126 * c.rgb[0] + 0.7152 * c.rgb[1] + 0.0722 * c.rgb[2];
function ratio(fg: Color, bg: Color): number {
  const f = fg.alpha < 1 ? over(fg, bg) : fg;
  const [hi, lo] = [lum(f), lum(bg)].sort((a, b) => b - a) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

/** Everything text sits on, the broadcast overlay composited over the sunk canvas surround. */
const grounds = (): [string, Color][] => [
  ['--ground', get('--ground')],
  ['--sunk', get('--sunk')],
  ['--panel', get('--panel')],
  ['--raised', get('--raised')],
  ['--pressed', get('--pressed')],
  ['overlay on sunk', over(get('--overlay'), get('--sunk'))],
];

const SETTINGS: [string, number][] = [
  ['the product', THEME.contrast],
  ['more contrast', HIGH_CONTRAST],
];

for (const [setting, contrast] of SETTINGS)
  describe(`design contrast, ${setting}`, () => {
    use(deriveTheme({ ...THEME, contrast }));
    const snapshot = colors;
    beforeEach(() => {
      colors = snapshot;
    });

    it('every color token is inside the sRGB gamut', () => {
      const out = [...colors].filter(([, c]) => !c.inGamut).map(([n]) => n);
      expect(out).toEqual([]);
    });

    it('text inks are at least 4.5:1 on every surface', () => {
      const fails: string[] = [];
      for (const ink of [
        '--ink',
        '--ink-2',
        '--ink-3',
        '--accent',
        '--danger',
        '--caution',
        '--timing-fastest',
        '--timing-personal',
        '--series-1',
        '--series-2',
      ]) {
        for (const [name, bg] of grounds()) {
          const r = ratio(get(ink), bg);
          if (r < 4.5) fails.push(`${ink} on ${name}: ${r.toFixed(2)}`);
        }
      }
      expect(fails).toEqual([]);
    });

    it('ink on filled controls is at least 4.5:1', () => {
      const pairs: [string, string][] = [
        ['--on-accent', '--accent'],
        ['--on-accent', '--accent-hover'],
        ['--on-accent', '--accent-press'],
        ['--on-danger', '--danger-fill'],
        ['--on-timing-fastest', '--timing-fastest-fill'],
        ['--on-caution', '--caution'], // the track-limits tag
        ['--sunk', '--ink'], // the car-label position box
      ];
      for (const [fg, bg] of pairs) {
        expect(ratio(get(fg), get(bg)), `${fg} on ${bg}`).toBeGreaterThanOrEqual(4.5);
      }
    });

    it('the integrity banner reads at 4.5:1 on its tinted ground', () => {
      const banner = over(get('--danger-soft'), get('--ground'));
      for (const ink of ['--ink', '--ink-2', '--ink-3', '--danger'])
        expect(ratio(get(ink), banner), ink).toBeGreaterThanOrEqual(4.5);
    });

    it("the rationale audit's effect scale marks are at least 3:1 on the panel", () => {
      // The measured bar (ink, ink 2 within noise, danger contradicted), the
      // prediction notch and whole-step ring (ink 2), the noise band's sides
      // (ink 3) and the axis (control), on the panel and on the band's fill.
      for (const mark of ['--ink', '--ink-2', '--ink-3', '--danger', '--control']) {
        expect(ratio(get(mark), get('--panel')), `${mark} on --panel`).toBeGreaterThanOrEqual(3);
      }
      for (const mark of ['--ink', '--ink-2', '--danger']) {
        expect(ratio(get(mark), get('--edge')), `${mark} on the band`).toBeGreaterThanOrEqual(3);
      }
    });

    it('control edges and the focus ring are at least 3:1', () => {
      for (const [name, bg] of grounds().filter(([n]) => n !== '--pressed')) {
        expect(ratio(get('--control'), bg), `--control on ${name}`).toBeGreaterThanOrEqual(3);
        expect(ratio(get('--accent'), bg), `focus ring on ${name}`).toBeGreaterThanOrEqual(3);
      }
    });

    it('neutrals stay near-achromatic asphalt, not blue-black', () => {
      const t = deriveTheme({ ...THEME, contrast });
      for (const n of [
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
      ]) {
        expect(t[n]!.c, n).toBeLessThanOrEqual(0.008);
        expect(t[n]!.h > 200 && t[n]!.h < 290, `${n} hue ${t[n]!.h} reads blue`).toBe(false);
      }
    });

    it('every seat color reads as a mark, at least 3:1 on every surface', () => {
      for (const r of ROLES) {
        const c = ROLE_OKLCH[r];
        for (const [name, bg] of grounds())
          expect(ratio(oklch(c.l, c.c, c.h), bg), `${r} on ${name}`).toBeGreaterThanOrEqual(3);
      }
    });

    it('surfaces step up by elevation from jet black: sunk is the ground, then panel, raised, pressed', () => {
      // Nothing is darker than black (the design pass), so the wells are the ground itself.
      expect(lum(get('--sunk'))).toBe(lum(get('--ground')));
      expect(lum(get('--ground'))).toBe(0);
      const order = ['--ground', '--panel', '--raised', '--pressed'];
      for (let i = 1; i < order.length; i++)
        expect(lum(get(order[i]!)), order[i]).toBeGreaterThan(lum(get(order[i - 1]!)));
    });

    it('two text levels: ink, and one grey for everything secondary (ink 3 is the same grey)', () => {
      // More contrast lifts every ink toward white, so its step is closer; it stays ordered.
      const step = contrast === THEME.contrast ? 1.3 : 1.1;
      const g = get('--panel');
      expect(ratio(get('--ink'), g)).toBeGreaterThan(ratio(get('--ink-2'), g) * step);
      expect(ratio(get('--ink-3'), g)).toBe(ratio(get('--ink-2'), g));
    });
  });

describe('the high-contrast setting', () => {
  it('raises the contrast of every text ink and line on every surface, ink 3 to at least 7:1', () => {
    use(deriveTheme(THEME));
    const before = new Map(colors);
    use(deriveTheme({ ...THEME, contrast: HIGH_CONTRAST }));
    for (const ink of [
      '--ink-2',
      '--ink-3',
      '--rule',
      '--edge',
      '--control',
      '--danger',
      '--caution',
    ]) {
      for (const [name, bg] of grounds()) {
        colors = before;
        const was = ratio(get(ink), bg);
        use(deriveTheme({ ...THEME, contrast: HIGH_CONTRAST }));
        expect(ratio(get(ink), bg), `${ink} on ${name}`).toBeGreaterThan(was);
      }
    }
    for (const [name, bg] of grounds())
      expect(ratio(get('--ink-3'), bg), `--ink-3 on ${name}`).toBeGreaterThanOrEqual(7);
  });
});
