/** A stub simulator that crashes its worker on race seed 666, for pool recovery tests. */
import type { RaceRequest, SimEngine } from '@gt3/shared';
import { createStubSim } from '@gt3/shared/stub-sim';

export default function createCrashSim(): SimEngine {
  const stub = createStubSim();
  return {
    ...stub,
    runRace: ((req: RaceRequest) => {
      if (req.seed === 666) process.exit(3);
      return stub.runRace(req);
    }) as SimEngine['runRace'],
  };
}
