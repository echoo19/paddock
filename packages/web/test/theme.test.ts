/**
 * The theme is three inputs and math (src/lib/theme.ts, DESIGN.md section 14):
 * tokens.css carries exactly what the derivation gives, every derived color is
 * inside sRGB at both settings, and the accent's states follow the accent.
 * The contrast of every pair is test/design-contrast.test.ts.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  css,
  deriveTheme,
  GENERATED_BEGIN,
  GENERATED_END,
  HIGH_CONTRAST,
  inGamut,
  THEME,
  themeCss,
} from '../src/lib/theme';

const tokensCss = readFileSync(
  join(import.meta.dirname, '..', 'src', 'styles', 'tokens.css'),
  'utf8',
);

describe('the derived theme', () => {
  it('tokens.css holds exactly the derivation (run `pnpm --filter @gt3/web tokens` after a change)', () => {
    const start = tokensCss.indexOf(GENERATED_BEGIN);
    const end = tokensCss.indexOf(GENERATED_END) + GENERATED_END.length;
    expect(start).toBeGreaterThanOrEqual(0);
    expect(tokensCss.slice(start, end)).toBe(themeCss());
  });

  it('no color outside the generated block in tokens.css', () => {
    const start = tokensCss.indexOf(GENERATED_BEGIN);
    const end = tokensCss.indexOf(GENERATED_END) + GENERATED_END.length;
    const rest = tokensCss.slice(0, start) + tokensCss.slice(end);
    expect(/oklch\(|#[0-9a-f]{3,8}\b|rgba?\(/i.test(rest.replace(/\/\*[\s\S]*?\*\//g, ''))).toBe(
      false,
    );
  });

  it('every derived color is inside sRGB, at the product contrast and at more contrast', () => {
    for (const contrast of [THEME.contrast, HIGH_CONTRAST]) {
      const t = deriveTheme({ ...THEME, contrast });
      const out = Object.entries(t).filter(([, c]) => !inGamut(c));
      expect(out.map(([n, c]) => `${n} ${css(c)}`)).toEqual([]);
    }
  });

  it('the ground is jet black and every hairline is #1f1f1f (the design pass)', () => {
    expect(tokensCss).toMatch(/--ground: oklch\(0 0 0\);/);
    const t = deriveTheme(THEME);
    expect(css(t.rule!)).toBe(css(t.edge!));
    // #1f1f1f is 31/255 in each channel: OKLab lightness 0.2393.
    expect(t.rule!.l).toBeCloseTo(0.2393, 4);
    expect(t.rule!.c).toBe(0);
  });

  it('changing an input moves what is derived from it, and nothing else', () => {
    const a = deriveTheme(THEME);
    const b = deriveTheme({ ...THEME, accent: { l: 0.72, c: 0.15, h: 250 } });
    // The accent's states follow the accent's hue.
    expect(b.accent!.h).toBe(250);
    expect(b['accent-hover']!.h).toBe(256);
    expect(b['on-accent']!.h).toBe(250);
    // Neutrals and meanings do not.
    for (const n of ['ground', 'panel', 'ink', 'ink-3', 'danger', 'caution'])
      expect(css(b[n]!), n).toBe(css(a[n]!));
    // A lighter base lifts every surface by the same amount.
    const c = deriveTheme({ ...THEME, base: { ...THEME.base, l: THEME.base.l + 0.02 } });
    for (const n of ['sunk', 'ground', 'panel', 'raised', 'pressed'])
      expect(c[n]!.l - a[n]!.l, n).toBeCloseTo(0.02, 6);
  });

  it('more contrast is one number: it changes inks and lines, never the surfaces or the accent', () => {
    const a = deriveTheme(THEME);
    const b = deriveTheme({ ...THEME, contrast: HIGH_CONTRAST });
    for (const n of ['ground', 'sunk', 'panel', 'raised', 'pressed', 'accent', 'on-accent'])
      expect(css(b[n]!), n).toBe(css(a[n]!));
    for (const n of ['ink-2', 'ink-3', 'rule', 'edge', 'control'])
      expect(b[n]!.l, n).toBeGreaterThan(a[n]!.l);
    // The media query carries the high setting.
    expect(tokensCss).toMatch(/@media \(prefers-contrast: more\)/);
  });
});
