// Bundle cars are painted their entry's tone so a car matches its leaderboard row. Cars of
// one entry are a lightness step apart. The app keeps each team's own livery.
import type { Design, Replay } from '@gt3/shared';
import type { ChangeStep } from '../lib/car-change';
import { ENTRY_HEX } from '../lib/theme';
import { hexToRgb, oklchToRgb, rgbToHex, rgbToOklch } from '../pixel/color';

/** The reference network's livery: neutral grey. */
export const REFERENCE_LIVERY = '#d4d4d4';

/** OKLCH lightness offsets for the first, second, ... car of one entry. */
const STEPS = [0, 0.13, -0.12, 0.22, -0.2, 0.06, -0.06];

export function toneHex(tone: number | null): string | null {
  if (tone === null) return null;
  return ENTRY_HEX[tone - 1] ?? null;
}

/** Lightness clamped off the asphalt's black and the paper's white. */
export function stepHex(hex: string, dl: number): string {
  if (dl === 0) return hex.toLowerCase();
  const c = rgbToOklch(hexToRgb(hex));
  const l = Math.min(0.9, Math.max(0.42, c.l + dl));
  return rgbToHex(oklchToRgb({ ...c, l }));
}

/** Steps follow the order given. Cars with no tone are left out and keep their livery. */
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

export function tintDesign(design: Design, primary: string): Design {
  return { ...design, cosmetic: { ...(design.cosmetic ?? {}), primary_color: primary } };
}

/** `colors` is keyed by car id. */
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

export function tintSteps(steps: readonly ChangeStep[], primary: string | null): ChangeStep[] {
  if (primary === null) return [...steps];
  return steps.map((s) => ({ ...s, design: tintDesign(s.design, primary) }));
}
