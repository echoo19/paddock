/**
 * @paddock/baselines: reference car, random car, and optimizer. Skeleton for
 * now: the reference design, read from schemas/examples and schema-checked.
 */
import { readFileSync } from 'node:fs';
import { parse, type Design } from '@paddock/shared';

// Same relative path from src/ (tests) and dist/ (built).
const referenceUrl = new URL('../../../schemas/examples/design.reference.json', import.meta.url);

/** The hand-tuned reference car. Throws if the file does not match the design schema. */
export function loadReferenceDesign(): Design {
  return parse('design', JSON.parse(readFileSync(referenceUrl, 'utf8')));
}
