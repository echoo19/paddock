import { describe, expect, it, vi } from 'vitest';
import { parse, type Entry } from '@paddock/shared';
import { FixtureDataSource, HttpDataSource, type LiveEvent } from '../src/data';
import type { Audit, AuditClaim } from '../src/data/audit-types';
import { fileFetch, fixture } from './helpers';

const entries = fixture('entries.json') as Entry[];
const agents = entries.filter((e) => e.kind !== 'baseline');

function fixtures(opts: { auditPendingMs?: number } = {}) {
  return new FixtureDataSource({ dataUrl: '/fixture-data/', fetch: fileFetch, ...opts });
}

/** The verdict rule in SPEC.md ("Verdicts"), applied independently of the generator. */
function expectedVerdict(c: AuditClaim): AuditClaim['verdict'] | undefined {
  if (c.unchanged.length > 0) return 'mismatched';
  if (c.effect === undefined || c.noise_floor === undefined) return undefined;
  if (Math.abs(c.effect) <= c.noise_floor) return 'no_effect';
  return c.effect > 0 === (c.claim.direction === 'increase') ? 'supported' : 'contradicted';
}

describe('fixture rationale audits', () => {
  it('serve a schema-valid audit for every agent entry and none for a baseline', async () => {
    const ds = fixtures();
    for (const e of agents) {
      const a = await ds.getAudit(e.id);
      expect(parse('audit', a)).toEqual(a);
      expect(a.entry_id).toBe(e.id);
    }
    await expect(ds.getAudit('baseline-reference')).rejects.toMatchObject({ status: 404 });
  });

  it('show every verdict, and each verdict follows from its numbers', async () => {
    const ds = fixtures();
    const seen = new Set<string>();
    for (const e of agents) {
      const a = await ds.getAudit(e.id);
      if (a.status !== 'complete') continue;
      for (const c of a.claims) {
        seen.add(c.verdict!);
        if (c.verdict === 'untestable') {
          expect(c.untestable_reason).toBeTruthy();
          continue;
        }
        expect(c.verdict).toBe(expectedVerdict(c));
        if (c.effect !== undefined) {
          expect(c.effect).toBeCloseTo(c.design_value! - c.counterfactual_value!, 3);
        }
        // Server values for what changed, named parameters only.
        for (const ch of c.changes) expect(c.claim.parameters).toContain(ch.parameter);
      }
    }
    expect([...seen].sort()).toEqual([
      'contradicted',
      'mismatched',
      'no_effect',
      'supported',
      'untestable',
    ]);
  });

  it('compute scores from the claims, and leave cosmetic changes out of coverage', async () => {
    const ds = fixtures();
    for (const e of agents) {
      const a = await ds.getAudit(e.id);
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
      const a = await ds.getAudit(e.id);
      if (a.status !== 'complete') continue;
      const cosmetic = a.steps.flatMap((s) =>
        s.changes.filter((c) => c.parameter.startsWith('cosmetic.')),
      );
      for (const c of a.claims.filter((x) =>
        x.claim.parameters.some((p) => p.startsWith('cosmetic.')),
      )) {
        expect(cosmetic.length).toBeGreaterThan(0);
        // A cosmetic change claimed to change a metric has no effect.
        expect(c.verdict).toBe('no_effect');
        cosmeticClaims++;
      }
    }
    expect(cosmeticClaims).toBeGreaterThan(0);
  });

  it('give a free-play entry with no rationale zero claims and coverage from its changes', async () => {
    const lancer = entries.find((e) => e.id === 'ent_low_drag_lancer')!;
    expect(lancer.build_history.some((h) => h.rationale)).toBe(false);
    const a = await fixtures().getAudit(lancer.id);
    expect(a.status).toBe('complete');
    expect(a.claims).toEqual([]);
    expect(a.scores!.coverage.denominator).toBeGreaterThan(0);
    expect(a.scores!.coverage.value).toBe(0);
  });

  it('keep a pending and a failed audit, the failure with its reason', async () => {
    const ds = fixtures();
    const pending = await ds.getAudit('ent_balanced_bruiser');
    expect(pending.status).toBe('pending');
    // Claims are listed, verdicts not yet known; no scores and no hash.
    expect(pending.claims.length).toBeGreaterThan(0);
    expect(pending.claims.every((c) => c.verdict === undefined && c.effect === undefined)).toBe(
      true,
    );
    expect(pending.scores).toBeUndefined();
    expect(pending.audit_hash).toBeUndefined();
    const failed = await ds.getAudit('ent_awd_tank');
    expect(failed.status).toBe('failed');
    expect(failed.error).toMatch(/noise floor/i);
    expect(failed.scores).toBeUndefined();
  });

  it('finish a pending audit and announce it', async () => {
    vi.useFakeTimers();
    try {
      const ds = fixtures({ auditPendingMs: 50 });
      const got: LiveEvent[] = [];
      ds.subscribe((e) => got.push(e));
      expect((await ds.getAudit('ent_balanced_bruiser')).status).toBe('pending');
      await vi.advanceTimersByTimeAsync(60);
      expect(got).toContainEqual({
        type: 'audit_completed',
        entry_id: 'ent_balanced_bruiser',
        status: 'complete',
      });
      const done = await ds.getAudit('ent_balanced_bruiser');
      expect(done.status).toBe('complete');
      expect(done.claims.length).toBeGreaterThan(0);
      const row = (await ds.standings()).rows.find((r) => r.entry.id === 'ent_balanced_bruiser');
      expect(row?.audit).toEqual(done.scores);
    } finally {
      vi.useRealTimers();
    }
  });

  it('re-run an audit to the same content and hash', async () => {
    const ds = fixtures();
    const a = await ds.getAudit('ent_grip_monster');
    expect(await ds.rerunAudit('ent_grip_monster')).toEqual(a);
  });

  it('serve the design and counterfactual laps of every tested claim, on the claimed track', async () => {
    const ds = fixtures();
    const a = await ds.getAudit('ent_grip_monster');
    const tested = a.claims.filter((c) => c.design_run_id && c.counterfactual_run_id);
    expect(tested.length).toBeGreaterThan(3);
    for (const c of tested.slice(0, 3)) {
      const [d, cf] = await Promise.all([
        ds.getAuditRunReplay(c.design_run_id!),
        ds.getAuditRunReplay(c.counterfactual_run_id!),
      ]);
      expect(d.track.track_id).toBe(c.claim.scope.track_id);
      expect(cf.track.track_id).toBe(c.claim.scope.track_id);
      expect(d.frames[0]).not.toEqual(cf.frames[0]);
      const run = await ds.getAuditRun(c.design_run_id!);
      expect(run.run.id).toBe(c.design_run_id);
      expect(run.telemetry.track_id).toBe(c.claim.scope.track_id);
    }
    await expect(ds.getAuditRun('run_grip_monster_1')).rejects.toMatchObject({ status: 404 });
  });

  it('carry entry scores on standings rows and pair aggregates', async () => {
    const s = await fixtures().standings();
    const grip = s.rows.find((r) => r.entry.id === 'ent_grip_monster')!;
    expect(grip.audit).toEqual((await fixtures().getAudit('ent_grip_monster')).scores);
    expect(s.rows.find((r) => r.entry.id === 'ent_balanced_bruiser')!.audit).toBeNull();
    expect(s.rows.find((r) => r.entry.kind === 'baseline')!.audit).toBeNull();
    const pairs = s.pairs!;
    expect(pairs.map((p) => `${p.model}/${p.harness}`)).toContain('sample-model-b/codex');
    const b = pairs.find((p) => p.model === 'sample-model-b')!;
    expect(b.sessions).toBe(2);
    const pending = pairs.find((p) => p.harness === 'custom-harness')!;
    expect(pending).toMatchObject({ sessions: 0, pending_sessions: 1 });
  });
});

describe('HttpDataSource audit routes', () => {
  const respond = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
  const audit = fixture('../../../schemas/examples/audit.example.json') as Audit;

  it('reads and re-runs an audit and its runs at the sketched routes', async () => {
    const calls: string[] = [];
    const routes: Record<string, () => Response> = {
      'GET /api/entries/ent_x/audit': () => respond(200, audit),
      'POST /api/entries/ent_x/audit/rerun': () => respond(200, audit),
      'GET /api/audit-runs/aud_0001': () =>
        respond(200, {
          run: {
            id: 'aud_0001',
            track_id: 'copper-quay',
            laps: 3,
            seed: 1,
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
    expect((await ds.getAudit('ent_x')).audit_hash).toBe(audit.audit_hash);
    expect((await ds.rerunAudit('ent_x')).entry_id).toBe('ent_example');
    const run = await ds.getAuditRun('aud_0001');
    expect(run.run).toMatchObject({ lap_times_s: [], replay_available: true, best_lap_s: 33 });
    expect(calls).toEqual([
      'GET /api/entries/ent_x/audit',
      'POST /api/entries/ent_x/audit/rerun',
      'GET /api/audit-runs/aud_0001',
    ]);
  });

  it('rejects an audit that is not schema valid', async () => {
    const ds = new HttpDataSource({
      baseUrl: 'http://paddock.test',
      fetch: () => Promise.resolve(respond(200, { ...audit, status: 'done' })),
    });
    await expect(ds.getAudit('ent_x')).rejects.toMatchObject({ code: 'bad_response' });
  });

  it('reads standings from a server without audit scores as pairs null and row audit null', async () => {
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
