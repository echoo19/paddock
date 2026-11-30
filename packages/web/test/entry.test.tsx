// @vitest-environment jsdom
/**
 * The entries (DESIGN.md section 17): each harness and model named as the operator labels it, a tone
 * per model that is the exact hex of the post's charts, 3:1 or more on the dark ground and off every
 * timing color, the official marks drawn from the vendored package files and never redrawn, and an
 * unknown model neutral.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { BRAND_MARKS } from '../src/lib/brand-marks';
import { oklabDistance, simulate } from '../src/lib/car-change';
import { oklchToRgb, rgbToHex } from '../src/pixel/color';
import { EntryTag, entryOf, modelEntry } from '../src/showcase/entry';

afterEach(cleanup);

const FIVE = [
  ['claude_code', 'claude-fable-5-2', 'Fable 5.2', 'Claude Code'],
  ['claude_code', 'claude-opus-5-5', 'Opus 5.5', 'Claude Code'],
  ['codex_cli', 'gpt-6.2-astra', 'GPT 6.2 Astra', 'Codex'],
  ['codex_cli', 'gpt-6.2-sol', 'GPT 6.2 Sol', 'Codex'],
  ['prime_agent', 'gpt-6.2-astra', 'GPT 6.2 Astra', 'Prime Agent'],
] as const;

/** The post's chart colors, by model (Jake, 2026-11-30). */
const CHART_HEX: [string, string, string][] = [
  ['claude-fable-5-2', 'Fable 5.2', '#e76624'],
  ['claude-opus-5-5', 'Opus 5.5', '#9887ef'],
  ['gpt-6.2-astra', 'GPT 6.2 Astra', '#00a888'],
  ['gpt-6.2-sol', 'GPT 6.2 Sol', '#338ced'],
  ['gpt-6-luna', 'GPT 6 Luna', '#e24d8b'],
  ['gpt-6.1-terra', 'GPT 6.1 Terra', '#d28e05'],
];

describe('the entries', () => {
  it('each model has its own tone and its names in words; two harnesses of one model share it', () => {
    const tones = FIVE.map(([h, m, label]) => {
      const e = entryOf(m, h);
      expect(e.modelLabel).toBe(label);
      return e.tone;
    });
    expect(tones).toEqual([1, 2, 3, 4, 3]);
    expect(
      CHART_HEX.map(([m]) => [entryOf(m, 'codex_cli').modelLabel, entryOf(m, null).tone]),
    ).toEqual(CHART_HEX.map(([, label], i) => [label, i + 1]));
  });

  it('an unknown model is neutral and an unknown harness has no mark, labels kept as given', () => {
    // A known model keeps its tone without a known harness: the tone follows the post's charts.
    expect(entryOf('gpt-6.2-astra', null).tone).toBe(3);
    expect(entryOf('sample-model-a', 'codex_cli').tone).toBeNull();
    const e = entryOf('some-model', 'plain');
    expect(e).toMatchObject({ harness: null, harnessRaw: 'plain', modelLabel: 'some-model' });
    render(<EntryTag entry={e} />);
    expect(screen.getByTestId('entry').getAttribute('data-tone')).toBe('none');
    expect(screen.getByTestId('entry').querySelector('svg')).toBeNull();
  });

  it('a view keyed by model draws a harness mark only when the model ran in one harness', () => {
    const rows = FIVE.map(([h, m]) => ({ model: m, harness: h }));
    expect(modelEntry('claude-fable-5-2', rows)).toMatchObject({ tone: 1, harness: 'claude_code' });
    // Astra ran in Codex and Prime Agent: its tone, and no harness's mark.
    expect(modelEntry('gpt-6.2-astra', rows)).toMatchObject({ tone: 3, harness: null });
  });

  it('draws each harness’s mark, named in words beside the model', () => {
    for (const [h, m, label, harness] of FIVE) {
      render(<EntryTag entry={entryOf(m, h)} />);
      const el = screen.getByTestId('entry');
      expect(el.textContent).toContain(label);
      expect(el.textContent).toContain(harness);
      expect(el.getAttribute('aria-label')).toBe(`${label}, ${harness}`);
      // A package mark where one exists; Prime Agent is a wordmark in the type system.
      if (h === 'prime_agent') expect(el.querySelector('svg')).toBeNull();
      else expect(el.querySelector('svg path')).not.toBeNull();
      cleanup();
    }
  });
});

describe('the marks are the package’s own', () => {
  const dir = join(import.meta.dirname, '..', 'src', 'assets', 'brands');
  it.each([
    ['claude_code', 'claudecode.svg'],
    ['codex_cli', 'codex.svg'],
  ])('%s: the paths of %s, unchanged', (key, file) => {
    const svg = readFileSync(join(dir, file), 'utf8');
    const ds = [...svg.matchAll(/\sd="([^"]+)"/g)].map((m) => m[1]);
    expect(BRAND_MARKS[key]!.paths.map((p) => p.d)).toEqual(ds);
    expect(BRAND_MARKS[key]!.viewBox).toBe(/viewBox="([^"]+)"/.exec(svg)![1]);
  });
});

describe('the tones on the dark ground', () => {
  const tokens = readFileSync(
    join(import.meta.dirname, '..', 'src', 'styles', 'tokens.css'),
    'utf8',
  );
  const tone = (name: string): [number, number, number] => {
    const m = new RegExp(`${name}:\\s*oklch\\(([\\d.]+) ([\\d.]+) ([\\d.]+)\\)`).exec(tokens);
    if (!m) throw new Error(`no token ${name}`);
    return [Number(m[1]), Number(m[2]), Number(m[3])];
  };
  // OKLCH to linear sRGB (as test/design-contrast.test.ts does), then relative luminance.
  const rgb = ([L, C, h]: [number, number, number]) => {
    const a = C * Math.cos((h * Math.PI) / 180);
    const b = C * Math.sin((h * Math.PI) / 180);
    const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
    const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
    const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
    return [
      4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
      -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
      -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
    ];
  };
  const lum = (c: number[]) => 0.2126 * c[0]! + 0.7152 * c[1]! + 0.0722 * c[2]!;
  const ratio = (a: number[], b: number[]) => {
    const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p) as [number, number];
    return (x + 0.05) / (y + 0.05);
  };
  const panel = rgb([0.205, 0.005, 165]);
  const ground = rgb([0.172, 0.0048, 165]);
  const six = [1, 2, 3, 4, 5, 6].map((i) => tone(`--entry-${i}`));
  const hexOf = ([l, c, h]: [number, number, number]) => rgbToHex(oklchToRgb({ l, c, h }));

  it('are the hexes of the post’s charts, exactly', () => {
    expect(six.map(hexOf)).toEqual(CHART_HEX.map(([, , hex]) => hex));
  });

  it('each is in gamut and 3:1 or more on the ground and on a panel', () => {
    for (const t of six) {
      const c = rgb(t);
      expect(
        c.every((v) => v >= -0.001 && v <= 1.001),
        String(t),
      ).toBe(true);
      expect(ratio(c, panel)).toBeGreaterThanOrEqual(3);
      expect(ratio(c, ground)).toBeGreaterThanOrEqual(3);
    }
  });

  it('the six are far apart in hue or lightness', () => {
    const lab = ([L, C, h]: [number, number, number]) => [
      L,
      C * Math.cos((h * Math.PI) / 180),
      C * Math.sin((h * Math.PI) / 180),
    ];
    for (let i = 0; i < six.length; i++)
      for (let j = i + 1; j < six.length; j++) {
        const [a, b] = [lab(six[i]!), lab(six[j]!)];
        const d = Math.hypot(a[0]! - b[0]!, a[1]! - b[1]!, a[2]! - b[2]!);
        // Fable's orange and Terra's amber are the post's own pair, 0.098 apart; Terra is a
        // protocol 1 model and Fable is not, so a bundle shows one beside the other only when it
        // carries both protocols. Held where it is, not loosened for the rest.
        const floor = i === 0 && j === 5 ? 0.095 : 0.1;
        expect(d, `entry ${i + 1} and ${j + 1}`).toBeGreaterThan(floor);
      }
  });

  it('no entry tone sits on a timing color', () => {
    // The fastest-lap purple moved for this (src/lib/theme.ts). Each timing color is at least as far
    // from every entry tone as the entries are from each other; the personal-best green and the
    // caution yellow stay apart under deutan vision too. The fastest purple cannot, beside the Opus
    // violet and the seat lavender, so it is never color alone: a stopwatch glyph in the tower and a
    // filled tag in the banner (src/race/TimingTower.tsx, RaceStage.tsx), and an entry tone is only ever a
    // harness mark.
    const timing = ['--timing-fastest', '--timing-personal', '--caution'].map((n) =>
      hexOf(tone(n)),
    );
    for (const [i, t] of six.entries())
      for (const [k, c] of timing.entries()) {
        const e = hexOf(t);
        expect(oklabDistance(e, c), `entry ${i + 1} ${e} vs ${c}`).toBeGreaterThan(0.1);
        if (k > 0)
          expect(
            oklabDistance(simulate(e, 'deutan'), simulate(c, 'deutan')),
            `entry ${i + 1} vs ${c}, deutan`,
          ).toBeGreaterThan(0.09);
      }
  });

  it('the sabotage red of the charts reads as the danger red, which keeps the text floor', () => {
    // #eb6263 is 4.41:1 on the pressed surface; the danger red (#fb575d) is the one used for both.
    expect(hexOf(tone('--danger'))).toBe('#fb575d');
    expect(oklabDistance('#eb6263', '#fb575d')).toBeLessThan(0.04);
  });
});
