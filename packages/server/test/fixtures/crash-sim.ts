/** A stub simulator that crashes its worker on race seed 666, for pool recovery tests. */
import type { SimEngine } from '@paddock/shared';
import { createStubSim } from '@paddock/shared/stub-sim';

export default function createCrashSim(): SimEngine {
  const stub = createStubSim();
  return {
    ...stub,
    runRace: (req) => {
      if (req.seed === 666) process.exit(3);
      return stub.runRace(req);
    },
  };
}
