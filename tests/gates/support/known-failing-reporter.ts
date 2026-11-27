/**
 * Prints, at the end of a vitest run, the tests that are marked as expected to fail and how
 * each one ended, with their count. A known-failing gate item is reported by vitest as a pass,
 * so without this a green run would not say that any gate item is failing.
 */
import type { Reporter, TestModule } from 'vitest/node';

export default class KnownFailingReporter implements Reporter {
  onTestRunEnd(testModules: ReadonlyArray<TestModule>): void {
    const rows: string[] = [];
    let stillFailing = 0;
    for (const module of testModules) {
      for (const test of module.children.allTests()) {
        if (!test.options.fails) continue;
        const state = test.result().state;
        // For a test marked `fails`, "passed" means its assertion failed, as recorded.
        if (state === 'passed') stillFailing += 1;
        const outcome =
          state === 'passed'
            ? 'still failing, as recorded'
            : state === 'failed'
              ? 'NOW PASSING (or broken): look at BLOCKERS.md'
              : `not run (${state})`;
        rows.push(`  - [${outcome}] ${test.fullName}`);
      }
    }
    if (rows.length === 0) return;
    console.log(
      `\nKnown-failing gate items in this run: ${rows.length} marked, ${stillFailing} still failing as recorded.\n` +
        `A green run does not mean these gate items pass; PROGRESS.md says which gates do.\n` +
        rows.join('\n') +
        '\n',
    );
  }
}
