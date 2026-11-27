/** CLI: pnpm --filter @paddock/web fixtures:data. See fixture-data.ts. */
import { generateFixtureData } from './fixture-data';

const r = generateFixtureData();
console.log(
  r.written
    ? `fixture data: wrote ${r.runs} test runs and standings in ${r.ms ?? 0} ms (${r.dir})`
    : `fixture data: up to date (${r.dir})`,
);
