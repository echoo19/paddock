/**
 * A stub simulator whose races wait while the file named by GT3_TEST_GATE
 * exists, so a test can hold work inside the worker pool for as long as it
 * needs. Time trials are not gated.
 */
import { existsSync } from 'node:fs';
import type { RaceRequest, SimEngine } from '@gt3/shared';
import { createStubSim } from '@gt3/shared/stub-sim';

export default function createGatedSim(): SimEngine {
  const stub = createStubSim();
  const gate = process.env.GT3_TEST_GATE;
  const pause = new Int32Array(new SharedArrayBuffer(4));
  return {
    ...stub,
    runRace: ((req: RaceRequest) => {
      const deadline = Date.now() + 120_000;
      while (gate && existsSync(gate) && Date.now() < deadline) Atomics.wait(pause, 0, 0, 20);
      return stub.runRace(req);
    }) as SimEngine['runRace'],
  };
}
