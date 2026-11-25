/**
 * Contrast of every text and control pair, computed from the OKLCH values in
 * styles/tokens.css (WCAG 2 relative luminance, translucent fills composited
 * over what they sit on). DESIGN.md section 2.1 and the "not done until" list.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const tokensCss = readFileSync(
  join(import.meta.dirname, '..', 'src', 'styles', 'tokens.css'),
  'utf8',
);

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

const colors = new Map<string, Color>();
for (const m of tokensCss.matchAll(
  /(--[a-z0-9-]+):\s*oklch\(([\d.]+)\s+([\d.]+)\s+([\d.]+)(?:\s*\/\s*([\d.]+))?\)/g,
)) {
  colors.set(m[1]!, oklch(Number(m[2]), Number(m[3]), Number(m[4]), m[5] ? Number(m[5]) : 1));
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

describe('design contrast', () => {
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

  it('the rationale audit\'s effect scale marks are at least 3:1 on the panel', () => {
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
    const neutrals = tokensCss.matchAll(
      /--(ground|sunk|panel|raised|pressed|rule|edge|control|ink|ink-2|ink-3):\s*oklch\(([\d.]+)\s+([\d.]+)\s+([\d.]+)/g,
    );
    for (const m of neutrals) {
      expect(Number(m[3]), m[1]).toBeLessThanOrEqual(0.008);
      const hue = Number(m[4]);
      expect(hue > 200 && hue < 290, `${m[1]} hue ${hue} reads blue`).toBe(false);
    }
  });

  it('the hierarchy steps are distinct: ink over ink 2 over ink 3', () => {
    const g = get('--panel');
    expect(ratio(get('--ink'), g)).toBeGreaterThan(ratio(get('--ink-2'), g) * 1.3);
    expect(ratio(get('--ink-2'), g)).toBeGreaterThan(ratio(get('--ink-3'), g) * 1.3);
  });
});
