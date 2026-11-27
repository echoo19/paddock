import type { Design, Ruleset, ValidationResult } from '@paddock/shared';

export function simVersion(): string;
export function validate(design: unknown, ruleset: Ruleset): ValidationResult;
export class Rng {
  constructor(seed: number);
  next(): number;
  range(lo: number, hi: number): number;
  int(lo: number, hi: number): number;
  pick<T>(items: T[]): T;
}
export function redlineKph(ruleset: Ruleset, engineTier: number, overallRatio: number): number;
export function drawDesign(rng: Rng, ruleset: Ruleset, gearing?: 'uniform' | 'sensible'): Design;
export function randomDesigns(
  seed: number,
  count: number,
  ruleset: Ruleset,
  options?: { gearing?: 'uniform' | 'sensible'; minCost?: number },
): { designs: Design[]; refused: number };
