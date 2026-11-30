/**
 * The cars of both bundles in their entries' tones (DESIGN.md section 19.9): the leaderboard marks
 * an entry in its tone, so the car on the track takes the same tone and a reader can tie a car to
 * its row. Two cars of one entry stay apart by a lightness step of the tone; the team's own
 * secondary livery colour stays on the car as a second cue. A car without a known entry keeps its
 * livery. Only the bundles do this; the app's broadcast look keeps every team's own livery.
 */
import type { Design, Replay } from '@gt3/shared';
import type { ChangeStep } from '../lib/car-change';
import { ENTRY_HEX } from '../lib/theme';
import { hexToRgb, oklchToRgb, rgbToHex, rgbToOklch } from '../pixel/color';

/** The neutral the reference row's network is drawn in: a light grey, no hue. */
export const REFERENCE_LIVERY = '#d4d4d4';

/** The lightness steps the second, third, ... car of one entry take, in OKLCH lightness. */
const STEPS = [0, 0.13, -0.12, 0.22, -0.2, 0.06, -0.06];

/** An entry tone (1 to 6) as a hex, or null for an unknown model. */
export function toneHex(tone: number | null): string | null {
  if (tone === null) return null;
  return ENTRY_HEX[tone - 1] ?? null;
}

/** A tone moved by `dl` in OKLCH lightness, kept off the asphalt's black and the paper's white. */
export function stepHex(hex: string, dl: number): string {
  if (dl === 0) return hex.toLowerCase();
  const c = rgbToOklch(hexToRgb(hex));
  const l = Math.min(0.9, Math.max(0.42, c.l + dl));
  return rgbToHex(oklchToRgb({ ...c, l }));
}

/**
 * Each car's colour, by its key: its entry's tone, the second and later cars of a tone (in the
 * order given, which is the leaderboard's) a lightness step apart. A car whose tone is null is left
 * out, and keeps its own livery.
 */
export function toneLiveries(
  cars: readonly { key: string; tone: number | null }[],
): Map<string, string> {
  const seen = new Map<number, number>();
  const out = new Map<string, string>();
  for (const c of cars) {
    const hex = toneHex(c.tone);
    if (hex === null || c.tone === null) continue;
    const k = seen.get(c.tone) ?? 0;
    seen.set(c.tone, k + 1);
    out.set(c.key, stepHex(hex, STEPS[k % STEPS.length]!));
  }
  return out;
}

/** A design painted `primary`, everything else as it was. */
export function tintDesign(design: Design, primary: string): Design {
  return { ...design, cosmetic: { ...(design.cosmetic ?? {}), primary_color: primary } };
}

/** A replay whose cars named in `colors` (by car id) are painted their colour. */
export function tintReplay(replay: Replay, colors: ReadonlyMap<string, string>): Replay {
  if (colors.size === 0) return replay;
  return {
    ...replay,
    cars: replay.cars.map((c) => {
      const hex = colors.get(c.car_id);
      return hex ? { ...c, design: tintDesign(c.design, hex) } : c;
    }),
  };
}

/** A build's steps painted one colour (the team's entry tone), or as they were for none. */
export function tintSteps(steps: readonly ChangeStep[], primary: string | null): ChangeStep[] {
  if (primary === null) return [...steps];
  return steps.map((s) => ({ ...s, design: tintDesign(s.design, primary) }));
}
