/**
 * schemas/examples/README-driving.md: the driving example's figures, worked out by hand there, must be what
 * the rule functions give from the record, and the example team document what the exporter's functions
 * make of it.
 */
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  agentWorking,
  drivingBlock,
  drivingByModel,
  drivingSummary,
  radioFigures,
  redactNearSeatCodesIn,
  spreadOf,
  teamAgents,
  type ShowcaseTeam,
  type TeamSession,
} from '../src/index.js';
import { readJson } from './helpers.js';

const record = readJson('schemas', 'examples', 'team-session.driving.json') as TeamSession;
const doc = readJson('schemas', 'examples', 'showcase-team.driving.json') as ShowcaseTeam;
const B = readJson('schemas', 'examples', 'team-session.control.json') as TeamSession;
const sha256 = (t: string) => createHash('sha256').update(t).digest('hex');
const driving = record.driving!;

describe('the spread rule', () => {
  it('takes the median of an even count as the mean of the middle two, and p90 by nearest rank', () => {
    expect(spreadOf([])).toEqual({ n: 0, median_s: null, p90_s: null, longest_s: null });
    expect(spreadOf([5])).toEqual({ n: 1, median_s: 5, p90_s: 5, longest_s: 5 });
    expect(spreadOf([3, 1, 2])).toEqual({ n: 3, median_s: 2, p90_s: 3, longest_s: 3 });
    // Ten values: ceil(0.9 * 10) = 9th.
    expect(spreadOf([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]).p90_s).toBe(9);
    // Eleven: ceil(9.9) = 10th.
    expect(spreadOf([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]).p90_s).toBe(10);
  });
});

describe('the driving example', () => {
  it('is example B with the drive added and nothing else changed', () => {
    const {
      driving: _d,
      driver_calls: _c,
      config: { driver: _x, driver_deadline_s: _y, ...config },
      ...rest
    } = record;
    const { config: bConfig, ...bRest } = B;
    expect(rest).toEqual(bRest);
    expect(config).toEqual(bConfig);
  });

  it('gives the radio figures worked out by hand', () => {
    expect(driving.radio.map((c) => [c.latency_s, c.lag_s])).toEqual([
      [null, null],
      [2.401, 2.401],
      [6.117, 6.117],
      [3.003, 3.403],
      [11.513, 11.913],
    ]);
    expect(driving.radio.map((c) => c.effect_t_s)).toEqual([
      3.204167, 12.404167, 56.120833, 93.404167, 161.916667,
    ]);
    const figures = {
      calls: 5,
      calls_per_lap: 1,
      latency_s: { n: 4, median_s: 4.56, p90_s: 11.513, longest_s: 11.513 },
      lag_s: { n: 4, median_s: 4.76, p90_s: 11.913, longest_s: 11.913 },
    };
    expect(radioFigures(driving.radio, driving.race!.laps)).toEqual(figures);
    expect(driving.result!.radio).toEqual(figures);
  });

  it('has runs whose totals are their laps, as worked out by hand', () => {
    const r = driving.result!;
    expect([r.driven.total_time_s, r.network.total_time_s, r.standard.total_time_s]).toEqual([
      204.181, 205.022, 204.591,
    ]);
    for (const run of [r.driven, r.network, r.standard]) {
      const sum = Math.round(run.laps_s.reduce((a, b) => a + b, 0) * 1000) / 1000;
      expect(sum + run.penalty_s).toBe(run.total_time_s);
      expect(run.best_lap_s).toBe(Math.min(...run.laps_s));
    }
    expect(r.end_s).toBe(r.driven.total_time_s);
  });

  it('gives the model view worked out by hand', () => {
    expect(drivingSummary(driving)).toEqual({
      state: 'finished',
      model: 'sample-model-a',
      driven_s: 204.181,
      network_s: 205.022,
      standard_s: 204.591,
      position: 3,
      calls: 5,
      latency_median_s: 4.56,
    });
    const by = drivingByModel([record])!.by_model;
    expect(by).toHaveLength(1);
    expect(by[0]).toMatchObject({
      model: 'sample-model-a',
      sessions: 1,
      finished: 1,
      not_driven: 0,
      reasoning: [
        {
          session_id: record.session_id,
          driven_minus_network_s: -0.841,
          driven_minus_standard_s: -0.41,
        },
      ],
      radio: {
        calls: 5,
        mean_calls_per_lap: 1,
        latency_s: { n: 4, median_s: 4.56, p90_s: 11.513, longest_s: 11.513 },
        lag_s: { n: 4, median_s: 4.76, p90_s: 11.913, longest_s: 11.913 },
      },
    });
    expect(by[0]!.runs.driven).toEqual({
      n: 1,
      mean_total_s: 204.181,
      mean_position: 3,
      finished: 1,
      crashes: { contact: 1, spin: 0, off_track: 0, penalty: 0, retired: 0 },
      mean_tire_wear_pct: { front: 18.42, rear: 23.906 },
    });
    // A set of sessions with no driver has no driving figures at all.
    expect(drivingByModel([B])).toBeUndefined();
  });

  it('is what the exporter makes of it: the block, and the driver as the last agent', () => {
    const runId = `drive_${record.session_id}`;
    expect(doc.driving).toEqual(
      drivingBlock(driving, { run_id: runId, file: `data/replay-${runId}.js` }),
    );
    expect(doc.agents).toEqual(teamAgents(record, { scrub: redactNearSeatCodesIn, sha256 }));
    const driver = doc.agents.at(-1)!;
    expect(driver).toMatchObject({ agent: 'driver', model: 'sample-model-a', turns: [] });
    expect(driver.steps).toHaveLength(14);
    expect(driver.steps.map((s) => s.tool)).toEqual([
      'join_drive',
      'practice',
      'practice',
      'start_race',
      'radio',
      'race_status',
      'radio',
      'race_status',
      'radio',
      'race_status',
      'radio',
      'race_status',
      'radio',
      'race_status',
    ]);
    expect(agentWorking(record, 'driver').working.calls).toMatchObject({ join: 1, inquiry: 13 });
    // B's own team document has no driver.
    expect(
      teamAgents(B, { scrub: redactNearSeatCodesIn, sha256 }).map((a) => a.agent),
    ).not.toContain('driver');
  });
});
