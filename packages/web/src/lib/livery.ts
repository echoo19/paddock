import type { CSSProperties } from 'react';
import { liveryRim } from './palette';

/**
 * The inline style of a livery bar: the car's color, and for a livery too dark
 * to see on the panel a 1px rim in a lifted tint of itself (--car-rim), the
 * same treatment its car gets on the canvas.
 */
export function liveryBar(primary: string): CSSProperties {
  const rim = liveryRim(primary);
  return rim ? { background: primary, ['--car-rim' as string]: rim } : { background: primary };
}

/**
 * The car color as custom properties for a container whose livery marks read
 * `--car` (the entry header's bar, a gap-scale dot, a car label's underline),
 * with `--car-rim` when the livery is too dark for the panel or the asphalt.
 */
export function liveryVars(primary: string): CSSProperties {
  const rim = liveryRim(primary);
  return rim
    ? { ['--car' as string]: primary, ['--car-rim' as string]: rim }
    : { ['--car' as string]: primary };
}
