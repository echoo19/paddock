// Lists the `it.fails` tests at the end of a run. Vitest reports a known failure as a pass, so
// without this a green run would hide them.
import type { Reporter, TestModule } from 'vitest/node';

export default class KnownFailingReporter implements Reporter {
  onTestRunEnd(testModules: ReadonlyArray<TestModule>): void {
    const rows: string[] = [];
    let stillFailing = 0;
    for (const module of testModules) {
      for (const test of module.children.allTests()) {
        if (!test.options.fails) continue;
        const state = test.result().state;
        // For a test marked `fails`, "passed" means its assertion failed.
        if (state === 'passed') stillFailing += 1;
        const outcome =
          state === 'passed'
            ? 'still failing, as recorded'
            : state === 'failed'
              ? 'NOW PASSING (or broken): the finding may be fixed'
              : `not run (${state})`;
        rows.push(`  - [${outcome}] ${test.fullName}`);
      }
    }
    if (rows.length === 0) return;
    console.log(
      `\nKnown-failing gate items in this run: ${rows.length} marked, ${stillFailing} still failing as recorded.\n` +
        `A green run does not mean these gate items pass.\n` +
        rows.join('\n') +
        '\n',
    );
  }
}
