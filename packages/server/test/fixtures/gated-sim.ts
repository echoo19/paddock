/**
 * A stub simulator whose races wait while the file named by PADDOCK_TEST_GATE
 * exists, so a test can hold work inside the worker pool for as long as it
 * needs. Time trials are not gated.
 */
import { existsSync } from 'node:fs';
import type { SimEngine } from '@paddock/shared';
import { createStubSim } from '@paddock/shared/stub-sim';

export default function createGatedSim(): SimEngine {
  const stub = createStubSim();
  const gate = process.env.PADDOCK_TEST_GATE;
  const pause = new Int32Array(new SharedArrayBuffer(4));
  return {
    ...stub,
    runRace: (req) => {
      const deadline = Date.now() + 120_000;
      while (gate && existsSync(gate) && Date.now() < deadline) Atomics.wait(pause, 0, 0, 20);
      return stub.runRace(req);
    },
  };
}
