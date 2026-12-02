import type { Design } from '@gt3/shared';
import { REFERENCE_DESIGN } from './reference.js';

export { Evaluator, defaultCacheDir, type EvalTask, type DesignScore } from './harness.js';
export { randomDesign, randomDesigns } from './sampler.js';
export { optimizeLimited, optimizeUnlimited, neighbours } from './optimizer.js';
export { sensitivity } from './sensitivity.js';
export { buildEntries, ROLES } from './entries.js';
export { REFERENCE_DESIGN, REFERENCE_NOTES } from './reference.js';
export { KIT_DESIGN, KIT_NOTES, kitCarDesign } from './kit.js';
export {
  bestKnownRecord,
  bestKnownTime,
  type BestKnownQuery,
  type BestKnownRecord,
} from './best-known.js';
export * from './space.js';
export { Rng } from './rng.js';
export { scoredTime, type RunResult } from './run.js';

export function loadReferenceDesign(): Design {
  return structuredClone(REFERENCE_DESIGN);
}
