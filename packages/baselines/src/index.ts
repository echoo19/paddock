/**
 * @paddock/baselines: the evaluation harness, the random-design sampler, the
 * evolutionary optimizer, the sensitivity sweep, and the four baseline
 * entries (reference, random, optimizer_20, optimizer_unlimited).
 */
import type { Design } from '@paddock/shared';
import { REFERENCE_DESIGN } from './reference.js';

export { Evaluator, defaultCacheDir, type EvalTask, type DesignScore } from './harness.js';
export { randomDesign, randomDesigns } from './sampler.js';
export { optimizeLimited, optimizeUnlimited, neighbours } from './optimizer.js';
export { sensitivity } from './sensitivity.js';
export { buildEntries, ROLES } from './entries.js';
export { REFERENCE_DESIGN, REFERENCE_NOTES } from './reference.js';
export * from './space.js';
export { Rng } from './rng.js';
export { scoredTime, type RunResult } from './run.js';

/** The hand-tuned reference car, a fresh copy. */
export function loadReferenceDesign(): Design {
  return structuredClone(REFERENCE_DESIGN);
}
