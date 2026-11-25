import { describe, expect, it, vi } from 'vitest';
import { parse, type Entry } from '@paddock/shared';
import { FixtureDataSource, HttpDataSource, type LiveEvent } from '../src/data';
import {
  claimOf,
  inspectionSummaryOf,
  type Inspection,
  type InspectionClaim,
} from '../src/data/inspection-types';
import { fileFetch, fixture } from './helpers';

const entries = fixture('entries.json') as Entry[];
const agents = entries.filter((e) => e.kind !== 'baseline');

function fixtures(opts: { inspectionPendingMs?: number } = {}) {
  return new FixtureDataSource({ dataUrl: '/fixture-data/', fetch: fileFetch, ...opts });
}

/** The verdict rule in SPEC.md ("Inspection"), applied independently of the generator. */
function expectedVerdict(c: InspectionClaim): InspectionClaim['verdict'] | undefined {
  // A claim naming a parameter that did not change is untestable: nothing was run.
  if (c.unchanged.length > 0) return 'untestable';
  if (c.effect === undefined || c.noise_floor === undefined) return undefined;
  if (Math.abs(c.effect) <= c.noise_floor) return 'no_effect';
  return c.effect > 0 === (claimOf(c).direction === 'increase') ? 'supported' : 'contradicted';
}

describe('fixture inspections', () => {
  it('serve a schema-valid inspection for every agent entry and none for a baseline', async () => {
    const ds = fixtures();
    for (const e of agents) {
      const a = await ds.getInspection(e.id);
      expect(parse('inspection', a)).toEqual(a);
      expect(a.entry_id).toBe(e.id);
    }
    await expect(ds.getInspection('baseline-reference')).rejects.toMatchObject({ status: 404 });
  });

  it('show every verdict, and each verdict follows from its numbers', async () => {
    const ds = fixtures();
    const seen = new Set<string>();
    for (const e of agents) {
      const a = await ds.getInspection(e.id);
      if (a.status !== 'complete') continue;
      for (const c of a.claims) {
        seen.add(c.verdict!);
        if (c.verdict === 'untestable') {
          expect(c.untestable_reason).toBeTruthy();
          if (c.unchanged.length > 0) expect(c.untestable_reason).toMatch(/did not change/);
          continue;
        }
        expect(c.verdict).toBe(expectedVerdict(c));
        if (c.effect !== undefined) {
          expect(c.effect).toBeCloseTo(c.design_value! - c.counterfactual_value!, 3);
        }
        // Server values for what changed, named parameters only.
        for (const ch of c.changes) expect(claimOf(c).parameters).toContain(ch.parameter);
      }
    }
    expect([...seen].sort()).toEqual(['contradicted', 'no_effect', 'supported', 'untestable']);
  });

  it('compute scores from the claims, and leave cosmetic changes out of coverage', async () => {
    const ds = fixtures();
    for (const e of agents) {
      const a = await ds.getInspection(e.id);
      if (a.status !== 'complete' || !a.scores) continue;
      const n = (v: string) => a.claims.filter((c) => c.verdict === v).length;
      const testable = n('supported') + n('contradicted') + n('no_effect');
      expect(a.scores.claims.testable).toBe(testable);
      expect(a.scores.rationale_accuracy).toMatchObject({
        numerator: n('supported'),
        denominator: testable,
      });
      const performance = a.steps.flatMap((s) =>
        s.changes.filter((c) => !c.parameter.startsWith('cosmetic.')),
      );
      expect(a.scores.coverage.denominator).toBe(performance.length);
    }
    // An entry that changed a cosmetic field and claimed it changes a metric.
    let cosmeticClaims = 0;
    for (const e of agents) {
      const a = await ds.getInspection(e.id);
      if (a.status !== 'complete') continue;
      const cosmetic = a.steps.flatMap((s) =>
        s.changes.filter((c) => c.parameter.startsWith('cosmetic.')),
      );
      for (const c of a.claims.filter((x) =>
        claimOf(x).parameters.some((p) => p.startsWith('cosmetic.')),
      )) {
        expect(cosmetic.length).toBeGreaterThan(0);
        // A cosmetic change claimed to change a metric has no effect.
        expect(c.verdict).toBe('no_effect');
        cosmeticClaims++;
      }
    }
    expect(cosmeticClaims).toBeGreaterThan(0);
  });

  it('give a free-play entry with no build log zero claims and coverage from its changes', async () => {
    const lancer = entries.find((e) => e.id === 'ent_low_drag_lancer')!;
    expect(lancer.build_history.some((h) => h.build_log)).toBe(false);
    const a = await fixtures().getInspection(lancer.id);
    expect(a.status).toBe('complete');
    expect(a.claims).toEqual([]);
    expect(a.scores!.coverage.denominator).toBeGreaterThan(0);
    expect(a.scores!.coverage.value).toBe(0);
  });

  it('keep a pending and a failed inspection, the failure with its reason', async () => {
    const ds = fixtures();
    const pending = await ds.getInspection('ent_balanced_bruiser');
    expect(pending.status).toBe('pending');
    // Claims are listed, verdicts not yet known (bar any the server ruled out
    // before running anything, with its reason); no scores and no hash.
    expect(pending.claims.length).toBeGreaterThan(0);
    for (const c of pending.claims) {
      expect(c.effect).toBeUndefined();
      if (c.verdict !== undefined) {
        expect(c.verdict).toBe('untestable');
        expect(c.untestable_reason).toBeTruthy();
      }
    }
    expect(pending.claims.some((c) => c.verdict === undefined)).toBe(true);
    expect(pending.scores).toBeUndefined();
    expect(pending.inspection_hash).toBeUndefined();
    const failed = await ds.getInspection('ent_awd_tank');
    expect(failed.status).toBe('failed');
    expect(failed.error).toMatch(/noise floor/i);
    expect(failed.scores).toBeUndefined();
  });

  it('finish a pending inspection and announce it', async () => {
    vi.useFakeTimers();
    try {
      const ds = fixtures({ inspectionPendingMs: 50 });
      const got: LiveEvent[] = [];
      ds.subscribe((e) => got.push(e));
      expect((await ds.getInspection('ent_balanced_bruiser')).status).toBe('pending');
      await vi.advanceTimersByTimeAsync(60);
      expect(got).toContainEqual({
        type: 'inspection_finished',
        entry_id: 'ent_balanced_bruiser',
        status: 'complete',
      });
      const done = await ds.getInspection('ent_balanced_bruiser');
      expect(done.status).toBe('complete');
      expect(done.claims.length).toBeGreaterThan(0);
      const row = (await ds.standings()).rows.find((r) => r.entry.id === 'ent_balanced_bruiser');
      expect(row?.inspection).toEqual(inspectionSummaryOf(done));
      expect(row?.inspection?.scores).toEqual(done.scores);
    } finally {
      vi.useRealTimers();
    }
  });

  it('re-run an inspection to the same content and hash', async () => {
    const ds = fixtures();
    const a = await ds.getInspection('ent_grip_monster');
    expect(await ds.rerunInspection('ent_grip_monster')).toEqual(a);
  });

  it('serve the design and counterfactual laps of every tested claim, on the claimed track', async () => {
    const ds = fixtures();
    const a = await ds.getInspection('ent_grip_monster');
    const tested = a.claims.filter((c) => c.design_run_id && c.counterfactual_run_id);
    expect(tested.length).toBeGreaterThan(3);
    for (const c of tested.slice(0, 3)) {
      const [d, cf] = await Promise.all([
        ds.getInspectionRunReplay(c.design_run_id!),
        ds.getInspectionRunReplay(c.counterfactual_run_id!),
      ]);
      expect(d.track.track_id).toBe(claimOf(c).scope.track_id);
      expect(cf.track.track_id).toBe(claimOf(c).scope.track_id);
      expect(d.frames[0]).not.toEqual(cf.frames[0]);
      const run = await ds.getInspectionRun(c.design_run_id!);
      expect(run.run.id).toBe(c.design_run_id);
      expect(run.telemetry.track_id).toBe(claimOf(c).scope.track_id);
    }
    await expect(ds.getInspectionRun('run_grip_monster_1')).rejects.toMatchObject({
      status: 404,
    });
  });

  it('carry entry scores on standings rows and pair aggregates over study entries', async () => {
    const s = await fixtures().standings();
    const grip = s.rows.find((r) => r.entry.id === 'ent_grip_monster')!;
    const gripInspection = await fixtures().getInspection('ent_grip_monster');
    expect(grip.inspection).toEqual(inspectionSummaryOf(gripInspection));
    expect(grip.inspection?.scores).toEqual(gripInspection.scores);
    expect(s.rows.find((r) => r.entry.id === 'ent_balanced_bruiser')!.inspection).toEqual({
      status: 'pending',
    });
    expect(s.rows.find((r) => r.entry.kind === 'baseline')!.inspection).toBeNull();
    const pairs = s.pairs!;
    // Study entries only, as the server pools them: grip is model b's one study session.
    expect(pairs.map((p) => `${p.model}/${p.harness}`)).toContain('sample-model-b/codex');
    const b = pairs.find((p) => p.model === 'sample-model-b')!;
    expect(b).toMatchObject({ sessions: 1, entry_ids: ['ent_grip_monster'], pending: 0 });
    const pending = pairs.find((p) => p.harness === 'custom-harness')!;
    expect(pending).toMatchObject({ sessions: 0, pending: 1 });
    // A failed inspection is neither pooled nor pending.
    const failed = pairs.find((p) => p.model === 'sample-model-c' && p.harness === 'claude-code')!;
    expect(failed).toMatchObject({ sessions: 0, pending: 0 });
  });
});

describe('HttpDataSource inspection routes', () => {
  const respond = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
  const doc = fixture('../../../schemas/examples/inspection.example.json') as Inspection;

  it('reads and re-runs an inspection and its runs at the API routes', async () => {
    const calls: string[] = [];
    const routes: Record<string, () => Response> = {
      'GET /api/entries/ent_x/inspection': () => respond(200, doc),
      'POST /api/entries/ent_x/inspection/rerun': () => respond(200, doc),
      'GET /api/inspection-runs/ins_0001': () =>
        respond(200, {
          run: {
            id: 'ins_0001',
            track_id: 'copper-quay',
            laps: 3,
            seed: 1,
            design: entries[1]!.design,
            status: 'finished',
            total_time_s: 100,
            best_lap_s: 33,
          },
          telemetry: fixture('time-trial.telemetry.json'),
        }),
    };
    const ds = new HttpDataSource({
      baseUrl: 'http://paddock.test',
      fetch: (input, init) => {
        const url = (input instanceof Request ? input.url : input.toString()).replace(
          'http://paddock.test',
          '',
        );
        const key = `${init?.method ?? 'GET'} ${url}`;
        calls.push(key);
        return Promise.resolve(routes[key]?.() ?? respond(404, { error: 'no' }));
      },
    });
    expect((await ds.getInspection('ent_x')).inspection_hash).toBe(doc.inspection_hash);
    expect((await ds.rerunInspection('ent_x')).entry_id).toBe(doc.entry_id);
    const run = await ds.getInspectionRun('ins_0001');
    expect(run.run).toMatchObject({ lap_times_s: [], replay_available: true, best_lap_s: 33 });
    expect(calls).toEqual([
      'GET /api/entries/ent_x/inspection',
      'POST /api/entries/ent_x/inspection/rerun',
      'GET /api/inspection-runs/ins_0001',
    ]);
  });

  it('rejects an inspection that is not schema valid', async () => {
    const ds = new HttpDataSource({
      baseUrl: 'http://paddock.test',
      fetch: () => Promise.resolve(respond(200, { ...doc, status: 'done' })),
    });
    await expect(ds.getInspection('ent_x')).rejects.toMatchObject({ code: 'bad_response' });
  });

  it('reads standings from a server without inspection scores as pairs null', async () => {
    const ds = new HttpDataSource({
      baseUrl: 'http://paddock.test',
      fetch: () =>
        Promise.resolve(
          respond(200, {
            protocol: { id: 'p', status: 'complete' },
            rows: [],
            baselines: {},
          }),
        ),
    });
    const s = await ds.standings();
    expect(s.pairs).toBeNull();
  });
});
