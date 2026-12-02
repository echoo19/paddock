import type { CSSProperties } from 'react';
import { liveryRim } from './palette';

/** A too-dark livery gets a 1px rim in a lifted tint (--car-rim), as on the canvas. */
export function liveryBar(primary: string): CSSProperties {
  const rim = liveryRim(primary);
  return rim ? { background: primary, ['--car-rim' as string]: rim } : { background: primary };
}

/** `--car`, plus `--car-rim` for a too-dark livery. */
export function liveryVars(primary: string): CSSProperties {
  const rim = liveryRim(primary);
  return rim
    ? { ['--car' as string]: primary, ['--car-rim' as string]: rim }
    : { ['--car' as string]: primary };
}
