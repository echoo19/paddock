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
