/**
 * Whether two tests ran the same effective car: the same design state with the same change undone,
 * or none (review 30). A revert test runs the car with an earlier change taken out, a different car
 * from a plain test at the same state. The statistics compare tests this way (`reportChecks` in
 * @gt3/shared); until shared exports the comparison this is its one copy, so the swap is one import.
 */
import type { TeamTest } from '@gt3/shared';

type Car = Pick<TeamTest, 'design_state' | 'reverted_change'>;

export const sameCar = (a: Car, b: Car): boolean =>
  a.design_state === b.design_state && (a.reverted_change ?? null) === (b.reverted_change ?? null);

/** The same effective car on the same track: a repeat of the test. */
export const sameRun = (a: Car & Pick<TeamTest, 'track_id'>, b: Car & Pick<TeamTest, 'track_id'>) =>
  a.track_id === b.track_id && sameCar(a, b);
