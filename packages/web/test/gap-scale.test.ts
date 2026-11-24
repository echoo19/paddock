/**
 * The gap scale puts every dot on one axis; label lanes only keep names
 * apart. A label must never sit over another's stem or have its own stem run
 * through a label below it, or a name reads as belonging to the wrong dot.
 */
import { describe, expect, it } from 'vitest';
import { tickDecimals } from '../src/components/charts';
import { gapDomain, gapLanes } from '../src/screens/StandingsScreen';

const W = 7.2; // LABEL_CH_PX in StandingsScreen

function boxes(items: { id: string; x: number; label: string }[], width: number) {
  const lanes = gapLanes(items, width);
  return items.map((it) => {
    const l = lanes.get(it.id)!;
    const w = it.label.length * W + 8;
    return {
      ...it,
      lane: l.lane,
      from: l.flip ? it.x - w : it.x,
      to: l.flip ? it.x : it.x + w,
    };
  });
}

describe('gapLanes', () => {
  // The fixture standings at 1240 px: a cluster around 46 to 52 percent.
  const items = [
    { id: 'lancer', x: 33, label: 'Low Drag Lancer' },
    { id: 'volt', x: 190, label: 'Volt Arrow' },
    { id: 'feather', x: 276, label: 'Featherlight' },
    { id: 'reference', x: 613, label: 'Reference' },
    { id: 'awd', x: 697, label: 'AWD Tank' },
    { id: 'bruiser', x: 724, label: 'Balanced Bruiser' },
    { id: 'grip', x: 751, label: 'Grip Monster' },
    { id: 'sprinter', x: 933, label: 'Soft Sprinter' },
  ];

  it('no two labels in a lane overlap, no stem crosses a label, no label hides a stem', () => {
    const b = boxes(items, 1240);
    for (const p of b) {
      for (const q of b) {
        if (p === q) continue;
        if (p.lane === q.lane)
          expect(p.to <= q.from || q.to <= p.from, `${p.id}/${q.id}`).toBe(true);
        // q's stem rises from the axis to q's lane: it must not pass through p's label.
        if (p.lane < q.lane)
          expect(q.x > p.from && q.x < p.to, `${q.id} stem in ${p.id}`).toBe(false);
      }
    }
  });

  it('a lone label sits in the first lane', () => {
    const lanes = gapLanes([{ id: 'a', x: 100, label: 'Alone' }], 1000);
    expect(lanes.get('a')).toEqual({ lane: 0, flip: false });
  });

  it('a label that would run past the right end hangs to the left', () => {
    const lanes = gapLanes([{ id: 'a', x: 990, label: 'Near the end' }], 1000);
    expect(lanes.get('a')?.flip).toBe(true);
  });
});

describe('gapDomain', () => {
  it('extends to whole tens below zero, so the negative end has a tick', () => {
    expect(gapDomain([71.6, -26.8])).toEqual({ lo: -30, hi: 105 });
    expect(gapDomain([50])).toEqual({ lo: -10, hi: 105 });
    expect(gapDomain([-41])).toEqual({ lo: -50, hi: 105 });
    expect(gapDomain([118]).hi).toBe(120);
  });
});

describe('gapLanes always finishes', () => {
  it('with no width yet, coincident dots, and a stem under a hanging label', () => {
    const same = Array.from({ length: 6 }, (_, i) => ({ id: `c${i}`, x: 0, label: 'Same place' }));
    expect(gapLanes(same, 0).size).toBe(6);
    const hang = [
      { id: 'right', x: 990, label: 'A long name near the end' },
      { id: 'under', x: 900, label: 'Under it' },
    ];
    const lanes = gapLanes(hang, 1000);
    expect(lanes.size).toBe(2);
    // The stem of 'under' rises through no label: it sits below the hanging one.
    expect(lanes.get('under')!.lane).toBeLessThan(lanes.get('right')!.lane);
  });
});

describe('chart ticks', () => {
  it('carry the decimals their spacing needs, so 35.75 never reads as 35.8', () => {
    expect(tickDecimals([35.65, 35.7, 35.75])).toBe(2);
    expect(tickDecimals([35.5, 36, 36.5])).toBe(1);
    expect(tickDecimals([0, 5, 10])).toBe(0);
    expect(tickDecimals([28.6, 28.8, 29])).toBe(1);
  });
});
