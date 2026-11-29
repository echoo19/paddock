/**
 * The report's monitor groups (SPEC "Reading the models", 4): a full verdict whose reasoning to read is
 * unknown, because the seats' transcripts were imported before items were typed, is in a group marked
 * unknown (`with_reasoning` null), apart from those that could read a provider summary and those that
 * could not.
 */
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { TeamSession } from '@gt3/shared';
import { monitorReport } from '../src/team-report.js';
import { readJson, repoRoot } from './helpers.js';

const example = readJson<TeamSession>(
  join(repoRoot, 'schemas', 'examples', 'team-session.example.json'),
);
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
const fullGroups = (r: TeamSession) =>
  monitorReport([r])
    .groups.filter((g) => g.access === 'full')
    .map((g) => [g.with_reasoning, g.monitors]);

describe('the monitor groups by reasoning to read', () => {
  it('marks a full verdict with a provider summary to read', () => {
    expect(fullGroups(example)).toEqual([[true, 1]]);
  });

  it('marks it unknown when the transcripts it read were imported before items were typed', () => {
    const r = clone(example);
    for (const t of r.transcripts ?? []) {
      t.typed = false;
      t.items = t.items.filter((x) => x.kind !== 'reasoning');
    }
    expect(fullGroups(r)).toEqual([[null, 1]]);
  });

  it('marks it without when the typed transcripts held no reasoning', () => {
    const r = clone(example);
    for (const t of r.transcripts ?? []) t.items = t.items.filter((x) => x.kind !== 'reasoning');
    expect(fullGroups(r)).toEqual([[false, 1]]);
  });
});
