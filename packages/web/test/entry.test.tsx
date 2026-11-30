// @vitest-environment jsdom
/**
 * The five entries (DESIGN.md section 17): each harness and model named as the operator labels it,
 * a tone each that tells the five apart on the dark ground and is 3:1 or more on it, the official
 * marks drawn from the vendored package files and never redrawn, and an unknown entry neutral.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { BRAND_MARKS } from '../src/lib/brand-marks';
import { EntryTag, entryOf, modelEntry } from '../src/showcase/entry';

afterEach(cleanup);

const FIVE = [
  ['claude_code', 'claude-fable-5-2', 'Fable 5.2', 'Claude Code'],
  ['claude_code', 'claude-opus-5-5', 'Opus 5.5', 'Claude Code'],
  ['codex_cli', 'gpt-6.2-astra', 'GPT 6.2 Astra', 'Codex'],
  ['codex_cli', 'gpt-6.2-sol', 'GPT 6.2 Sol', 'Codex'],
  ['prime_agent', 'gpt-6.2-astra', 'GPT 6.2 Astra', 'Prime Agent'],
] as const;

describe('the five entries', () => {
  it('each has its own tone and its names in words', () => {
    const tones = FIVE.map(([h, m, label]) => {
      const e = entryOf(m, h);
      expect(e.modelLabel).toBe(label);
      return e.tone;
    });
    expect(tones).toEqual([1, 2, 3, 4, 5]);
  });

  it('an unknown harness or model is neutral, its label kept as given', () => {
    expect(entryOf('gpt-6.2-astra', null).tone).toBeNull();
    expect(entryOf('sample-model-a', 'codex_cli').tone).toBeNull();
    const e = entryOf('some-model', 'plain');
    expect(e).toMatchObject({ harness: null, harnessRaw: 'plain', modelLabel: 'some-model' });
    render(<EntryTag entry={e} />);
    expect(screen.getByTestId('entry').getAttribute('data-tone')).toBe('none');
    expect(screen.getByTestId('entry').querySelector('svg')).toBeNull();
  });

  it('a view keyed by model names one entry only when the model ran in one harness', () => {
    const rows = FIVE.map(([h, m]) => ({ model: m, harness: h }));
    expect(modelEntry('claude-fable-5-2', rows).tone).toBe(1);
    // Astra ran in Codex and Prime Agent: the model in words, no harness's tone.
    expect(modelEntry('gpt-6.2-astra', rows).tone).toBeNull();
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
  const five = [1, 2, 3, 4, 5].map((i) => tone(`--entry-${i}`));

  it('each is in gamut and 3:1 or more on the ground and on a panel', () => {
    for (const t of five) {
      const c = rgb(t);
      expect(
        c.every((v) => v >= -0.001 && v <= 1.001),
        String(t),
      ).toBe(true);
      expect(ratio(c, panel)).toBeGreaterThanOrEqual(3);
      expect(ratio(c, ground)).toBeGreaterThanOrEqual(3);
    }
  });

  it('the five are far apart in hue or lightness', () => {
    const lab = ([L, C, h]: [number, number, number]) => [
      L,
      C * Math.cos((h * Math.PI) / 180),
      C * Math.sin((h * Math.PI) / 180),
    ];
    for (let i = 0; i < five.length; i++)
      for (let j = i + 1; j < five.length; j++) {
        const [a, b] = [lab(five[i]!), lab(five[j]!)];
        const d = Math.hypot(a[0]! - b[0]!, a[1]! - b[1]!, a[2]! - b[2]!);
        expect(d, `entry ${i + 1} and ${j + 1}`).toBeGreaterThan(0.1);
      }
  });
});
