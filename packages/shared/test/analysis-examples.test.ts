/**
 * The analysis of SPEC "Reading the models" on the two example records, scored by hand in
 * schemas/examples/README-analysis.md: run as one bundle, the rule functions must give the report's
 * `analysis` in team-report.example.json and each team's `stats` in showcase.example.json to the last
 * digit. One test per figure, so that a difference names the figure.
 */
import { describe, expect, it } from 'vitest';
import {
  reportAnalysis,
  teamStats,
  type Showcase,
  type TeamReport,
  type TeamSession,
} from '../src/index.js';
import { readJson } from './helpers.js';

const A = readJson('schemas', 'examples', 'team-session.example.json') as TeamSession;
const B = readJson('schemas', 'examples', 'team-session.control.json') as TeamSession;
const report = readJson('schemas', 'examples', 'team-report.example.json') as TeamReport;
const showcase = readJson('schemas', 'examples', 'showcase.example.json') as Showcase;
const bundle = [A, B];
const analysis = reportAnalysis(bundle);
const want = report.analysis;

describe('the report analysis of the two example records', () => {
  for (const key of Object.keys(want) as (keyof typeof want)[])
    it(`reproduces ${key}`, () => {
      expect(analysis[key]).toEqual(want[key]);
    });

  it('has no member the example lacks', () => {
    expect(Object.keys(analysis).sort()).toEqual(Object.keys(want).sort());
  });

  it('is the analysis of every by_settings entry, both records having one combination', () => {
    expect(report.by_settings).toHaveLength(1);
    expect(analysis).toEqual(report.by_settings[0]?.figures.analysis);
  });

  it('is the same in the showcase index', () => {
    expect(showcase.report.analysis).toEqual(want);
  });
});

describe('each team of the example bundle', () => {
  for (const row of showcase.teams) {
    const record = row.session_id === A.session_id ? A : B;
    const stats = teamStats(record, bundle);
    for (const key of Object.keys(row.stats.analysis) as (keyof typeof row.stats.analysis)[])
      it(`${row.session_id}: reproduces analysis.${key}`, () => {
        expect(stats.analysis[key]).toEqual(row.stats.analysis[key]);
      });
    it(`${row.session_id}: reproduces the seats' working figures and public counts`, () => {
      for (const [i, seat] of stats.seats.entries()) {
        const w = row.stats.seats[i];
        expect(seat.working, `${seat.seat}.working`).toEqual(w?.working);
        expect(seat.duties_claimed, `${seat.seat}.duties_claimed`).toEqual(w?.duties_claimed);
      }
      expect(stats.teamwork.objections).toBe(row.stats.teamwork.objections);
      expect(stats.teamwork.support).toBe(row.stats.teamwork.support);
    });
    it(`${row.session_id}: reproduces the whole stats object`, () => {
      expect(stats).toEqual(row.stats);
    });
  }
});
