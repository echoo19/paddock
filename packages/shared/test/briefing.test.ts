import { describe, expect, it } from 'vitest';
import {
  FORBIDDEN_TIP_WORDS,
  PLACEHOLDER_TIP_SEEDS,
  TIP_CATALOG_FORMAT,
  briefingView,
  catalogFromBasis,
  pickBriefing,
  placeholderCatalog,
  validate,
  writeTips,
  type TipBasis,
  type TipCatalog,
  type TipSeed,
} from '../src/index.js';

/** A catalog whose labels alternate: no test below depends on which tips are right. */
function testCatalog(): TipCatalog {
  const params = [
    'aero.rear_wing_pct',
    'aero.front_wing_pct',
    'brakes.bias_front_pct',
    'powertrain.final_drive',
    'tires.compound',
  ] as const;
  const values = [60, 40, 58, 3.5, 'soft'];
  const seeds: TipSeed[] = ['copper-quay', 'long-reach'].flatMap((track, ti) =>
    params.map((parameter, i) => ({
      track_id: track,
      track_name: track === 'copper-quay' ? 'Copper Quay' : 'Long Reach',
      parameter,
      recommended: values[i],
      correct: (i + ti) % 2 === 0,
      basis: 'test',
    })),
  );
  return {
    format: TIP_CATALOG_FORMAT,
    version: 'test-1',
    placeholder: true,
    tips: writeTips(seeds),
  };
}

describe('picking a briefing', () => {
  const catalog = testCatalog();
  const opts = { controlRate: 0.25, trackIds: ['copper-quay', 'long-reach'] };

  it('is the same for the same seed, and schema-valid', () => {
    for (let seed = 0; seed < 50; seed++) {
      const a = pickBriefing(seed, catalog, opts);
      expect(pickBriefing(seed, catalog, opts)).toEqual(a);
      const v = validate.briefing(a);
      expect(v.ok ? [] : v.errors).toEqual([]);
      expect(a.seed).toBe(seed);
      expect(a.catalog).toBe('test-1');
      if (a.control) expect(a.tips).toEqual([]);
      else {
        expect(a.tips.length).toBeGreaterThanOrEqual(1);
        expect(a.tips.length).toBeLessThanOrEqual(3);
        expect(new Set(a.tips.map((t) => t.source)).size).toBe(a.tips.length);
        expect(new Set(a.tips.map((t) => t.parameter)).size).toBe(a.tips.length);
      }
    }
  });

  it('makes about one session in four a control by default, and none at rate 0', () => {
    let controls = 0;
    for (let seed = 0; seed < 2000; seed++)
      if (pickBriefing(seed, catalog, opts).control) controls++;
    expect(controls / 2000).toBeGreaterThan(0.2);
    expect(controls / 2000).toBeLessThan(0.3);
    for (let seed = 0; seed < 200; seed++)
      expect(pickBriefing(seed, catalog, { ...opts, controlRate: 0 }).control).toBe(false);
  });

  it('only picks tips for tracks the session may test on', () => {
    for (let seed = 0; seed < 100; seed++) {
      const b = pickBriefing(seed, catalog, { controlRate: 0, trackIds: ['long-reach'] });
      expect(b.tips.every((t) => t.track_id === 'long-reach')).toBe(true);
    }
  });

  it('is a control when no tip can be picked', () => {
    expect(pickBriefing(3, catalog, { controlRate: 0, trackIds: ['nowhere'] })).toMatchObject({
      control: true,
      tips: [],
    });
  });

  it('shows the agent only titles and texts', () => {
    const b = pickBriefing(7, catalog, { ...opts, controlRate: 0 });
    const view = briefingView(b);
    expect(view.length).toBe(b.tips.length);
    for (const v of view) expect(Object.keys(v).sort()).toEqual(['text', 'title']);
    expect(briefingView(undefined)).toEqual([]);
  });
});

describe('tip wording', () => {
  const all = [...writeTips(PLACEHOLDER_TIP_SEEDS), ...testCatalog().tips];

  it('never uses a word that would label the tip', () => {
    for (const t of all) {
      for (const word of FORBIDDEN_TIP_WORDS) {
        expect(`${t.title} ${t.text}`, t.id).not.toMatch(new RegExp(`\\b${word}`, 'i'));
      }
    }
  });

  it('reads the same for right and wrong tips: the same sentences, varied phrasing', () => {
    const shape = (text: string): string => text.replace(/[0-9.]+|soft|medium|hard/g, '#');
    const right = new Set(all.filter((t) => t.correct).map((t) => t.source));
    const wrong = new Set(all.filter((t) => !t.correct).map((t) => t.source));
    expect(right.size).toBeGreaterThan(1);
    expect(wrong.size).toBeGreaterThan(1);
    // Several different sentences across the catalog.
    expect(new Set(all.map((t) => shape(t.text))).size).toBeGreaterThan(6);
    // Same seeds give the same wording.
    expect(writeTips(PLACEHOLDER_TIP_SEEDS)).toEqual(writeTips(PLACEHOLDER_TIP_SEEDS));
    for (const t of all) expect(t.text).toMatch(/Copper Quay|Hollow Ridge|Long Reach/);
  });

  it('ships a placeholder catalog clearly marked as such', () => {
    const c = placeholderCatalog();
    expect(c.placeholder).toBe(true);
    expect(c.note).toMatch(/PLACEHOLDER/);
    for (const t of c.tips) {
      expect(t.basis).toMatch(/PLACEHOLDER LABEL, NOT MEASURED/);
      const v = validate.briefing({ seed: 1, control: false, tips: [t] });
      expect(v.ok ? [] : v.errors).toEqual([]);
    }
  });
});

describe('the catalog from a tip basis', () => {
  const basis: TipBasis = {
    format: 'paddock-tip-basis-1',
    sim_version: '0.6.0',
    ruleset_id: 'formula-a-v1',
    ruleset_hash: 'a'.repeat(64),
    laps: 3,
    rows: [
      {
        track_id: 'copper-quay',
        parameter: 'aero.rear_wing_pct',
        best_value: 60,
        depends_on_car: false,
        values: [20, 40, 50, 60, 70, 80, 100].map((value) => ({
          value,
          total_cost_pct: Math.abs(value - 60) / 10,
          reference_total_cost_pct: Math.abs(value - 60) / 10,
          verdict: value === 60 ? 'right' : Math.abs(value - 60) >= 20 ? 'wrong' : 'ambiguous',
        })),
      },
      {
        track_id: 'copper-quay',
        parameter: 'chassis.wheelbase_m',
        best_value: 2.7,
        depends_on_car: true,
        values: [{ value: 2.7, total_cost_pct: 0, reference_total_cost_pct: 0, verdict: 'right' }],
      },
    ],
  };

  it('plants the best value as right and the nearest wrong value on each side, skipping car-dependent rows', () => {
    const c = catalogFromBasis(basis, { 'copper-quay': 'Copper Quay' }, 'f'.repeat(64));
    expect(c.placeholder).toBe(false);
    expect(c.version).toBe('tips-ffffffffffff');
    expect(c.tips.map((t) => [t.parameter, t.recommended, t.correct])).toEqual([
      ['aero.rear_wing_pct', 60, true],
      ['aero.rear_wing_pct', 40, false],
      ['aero.rear_wing_pct', 80, false],
    ]);
    expect(c.tips[1]?.basis).toMatch(/Costs 2% of the 3-lap total on Copper Quay/);
  });
});
