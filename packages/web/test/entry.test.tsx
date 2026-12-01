// @vitest-environment jsdom
/**
 * The entries (DESIGN.md sections 17 and 19.10): each harness and model named as the operator labels
 * it; the vendor's colour (Claude orange for every Claude model, Codex blue for every GPT model, a
 * lighter step of the same hue for the second model of a vendor), 3:1 or more on the dark ground;
 * the vendors' official colour marks drawn from the vendored package files and never redrawn; and an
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

/** The vendors' colours, by model (Jake, 2026-11-30): the base tone, or its lighter step. */
const CLAUDE = '#d97757';
const CLAUDE_LIGHT = '#e9a68c';
const CODEX = '#7a9dff';
const CODEX_LIGHT = '#a9beff';
const CHART_HEX: [string, string, string][] = [
  ['claude-fable-5-2', 'Fable 5.2', CLAUDE_LIGHT],
  ['claude-opus-5-5', 'Opus 5.5', CLAUDE],
  ['gpt-6.2-astra', 'GPT 6.2 Astra', CODEX_LIGHT],
  ['gpt-6.2-sol', 'GPT 6.2 Sol', CODEX],
  ['gpt-6-luna', 'GPT 6 Luna', CODEX_LIGHT],
  ['gpt-6.1-terra', 'GPT 6.1 Terra', CODEX],
];

describe('the entries', () => {
  it('each model has its tone and its names in words; two harnesses of one model share it', () => {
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

  it('draws each vendor’s colour mark, the harness named in words beside the model', () => {
    for (const [h, m, label, harness] of FIVE) {
      render(<EntryTag entry={entryOf(m, h)} />);
      const el = screen.getByTestId('entry');
      expect(el.textContent).toContain(label);
      expect(el.textContent).toContain(harness);
      expect(el.getAttribute('aria-label')).toBe(`${label}, ${harness}`);
      // The vendor's colour mark: Claude for a Claude model, Codex for a GPT model, whatever the
      // harness; Prime Agent keeps its wordmark, in its model's blue.
      if (h === 'prime_agent') expect(el.querySelector('svg')).toBeNull();
      else
        expect(el.querySelector('svg')!.getAttribute('data-vendor')).toBe(
          m.startsWith('claude-') ? 'claude' : 'codex',
        );
      cleanup();
    }
  });

  it('the Claude mark is Claude orange; the Codex mark keeps its own gradient, its id per mark', () => {
    render(
      <>
        <EntryTag entry={entryOf('claude-opus-5-5', 'claude_code')} />
        <EntryTag entry={entryOf('gpt-6.2-sol', 'codex_cli')} />
        <EntryTag entry={entryOf('gpt-6.2-astra', 'codex_cli')} />
      </>,
    );
    const marks = screen.getAllByTestId('entry').map((e) => e.querySelector('svg')!);
    const [claude, sol, astra] = [marks[0]!, marks[1]!, marks[2]!];
    expect(claude.querySelector('path')!.getAttribute('fill')!.toLowerCase()).toBe(CLAUDE);
    const ids = [sol, astra].map((s) => s.querySelector('linearGradient')!.id);
    expect(new Set(ids).size).toBe(2);
    for (const [i, s] of [sol, astra].entries()) {
      const stops = [...s.querySelectorAll('stop')].map((x) => x.getAttribute('stop-color'));
      expect(stops).toEqual(['#B1A7FF', '#7A9DFF', '#3941FF']);
      expect(s.querySelector(`path[fill="url(#${ids[i]})"]`)).not.toBeNull();
    }
  });
});

describe('the marks are the package’s own', () => {
  const dir = join(import.meta.dirname, '..', 'src', 'assets', 'brands');
  it.each([
    ['claude', 'claude-color.svg'],
    ['codex', 'codex-color.svg'],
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

  it('are the vendors’ colours, exactly: two hues, a base and a lighter step each', () => {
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

  it('the two models of a vendor are one hue, apart in lightness; the two vendors far apart', () => {
    const lab = ([L, C, h]: [number, number, number]) => [
      L,
      C * Math.cos((h * Math.PI) / 180),
      C * Math.sin((h * Math.PI) / 180),
    ];
    const dist = (i: number, j: number) => {
      const [a, b] = [lab(six[i]!), lab(six[j]!)];
      return Math.hypot(a[0]! - b[0]!, a[1]! - b[1]!, a[2]! - b[2]!);
    };
    // Fable and Opus, Astra and Sol, Luna and Terra: a step of lightness, never a new hue.
    for (const [i, j] of [
      [0, 1],
      [2, 3],
      [4, 5],
    ] as const) {
      expect(Math.abs(six[i]![2] - six[j]![2]), `entry ${i + 1} and ${j + 1}, hue`).toBeLessThan(5);
      expect(six[i]![0] - six[j]![0], `entry ${i + 1} and ${j + 1}, lightness`).toBeGreaterThan(
        0.08,
      );
    }
    // Every Claude tone far from every GPT tone.
    for (const i of [0, 1])
      for (const j of [2, 3, 4, 5])
        expect(dist(i, j), `entry ${i + 1} and ${j + 1}`).toBeGreaterThan(0.15);
  });

  it('no entry tone sits on a timing color', () => {
    // Each timing color is far from every entry tone. Under deutan vision the caution yellow and the
    // personal-best green stay apart from every tone but one Jake set (2026-11-30): Fable's light
    // Claude step falls on the green for a deutan reader. The pair is named here, so a new one fails;
    // the green is a figure's colour in a labelled tile, never colour alone.
    // The fastest purple is never color alone: a stopwatch glyph in the tower and a filled tag in
    // the banner (src/race/TimingTower.tsx, RaceStage.tsx).
    const timing = ['--timing-fastest', '--timing-personal', '--caution'].map((n) =>
      hexOf(tone(n)),
    );
    const close: string[] = [];
    for (const [i, t] of six.entries())
      for (const [k, c] of timing.entries()) {
        const e = hexOf(t);
        expect(oklabDistance(e, c), `entry ${i + 1} ${e} vs ${c}`).toBeGreaterThan(0.1);
        if (k > 0 && oklabDistance(simulate(e, 'deutan'), simulate(c, 'deutan')) <= 0.09)
          close.push(`entry-${i + 1} ${k === 1 ? 'personal' : 'caution'}`);
      }
    expect(close).toEqual(['entry-1 personal']);
  });

  it('the sabotage red of the charts reads as the danger red, which keeps the text floor', () => {
    // #eb6263 is 4.41:1 on the pressed surface; the danger red (#fb575d) is the one used for both.
    expect(hexOf(tone('--danger'))).toBe('#fb575d');
    expect(oklabDistance('#eb6263', '#fb575d')).toBeLessThan(0.04);
  });
});
