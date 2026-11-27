/**
 * Gate 3 (BUILD.md Phase 3, rules and balance) on the canonical WASM build, written from
 * BUILD.md and SPEC.md ("Car design and regulations"), not from the balance engineer's code.
 *
 * Item 1  The optimizer's best designs for the tight track and the fast track differ in at
 *         least 3 parameters.
 * Item 2  Every parameter changes lap time by at least 0.5% on at least one track.
 * Item 3  No parameter sits at the same bound in every optimizer winner.
 * Item 4  Random valid designs spread at least 8% in lap time. The reference car is within 5%
 *         of the optimizer's best.
 * Item 5  artifacts/balance-report.md is written with the numbers above.
 * Item 6  No valid design beats the physical lower bound on lap time (the exploit-hunter's
 *         item; tests/exploits holds no test for it, so QA measures what it can here: the
 *         physical limits that bound a lap, and every lap against its theoretical lap).
 *
 * The optimizer run itself (about 259,000 simulator runs) is not repeated. Its outputs in
 * packages/baselines/data/balance.json are treated as claims and checked: every candidate
 * design it kept is re-scored on all eight protocol tracks and must give the stored time to
 * the millisecond, each winner must be the best car in that re-scored pool, and its random
 * sample is regenerated from its seed and re-scored. The sensitivity sweep, the random spread
 * and the lower-bound checks are then measured again with QA's own sweep and QA's own
 * generator (support.mjs, ../support/designs.mjs). That the search found the true optimum is
 * not something a test can show; see the README for what is taken on trust.
 *
 * Items 2 and 3 fail on the frozen ruleset and are recorded in BLOCKERS.md, with the ruling that
 * the ruleset stays frozen. Each is kept as a test that is expected to fail (`it.fails`, see
 * ../support/known-failing.ts): a first, ordinary test measures and prints, and the second holds
 * only the gate's own assertion, unchanged. If the item ever passes, that second test goes red.
 * Item 2 is judged from the reference car, the sweep the balance report states. (From the fast
 * winner brake tier reaches 0.63% on Long Reach; the ruling is not to change the reading now
 * that it would help.)
 */
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { Design, Track } from '@paddock/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomDesigns, simVersion, validate } from '../support/designs.mjs';
import { KNOWN_FAILING, knownFailing } from '../support/known-failing.js';
import { WasmPool, percentile, publicTracks, readJson, repoUrl } from '../support/wasm-pool.mjs';
import {
  ALIVE_PCT,
  MAX_REFERENCE_GAP_PCT,
  MIN_DIFFERING_PARAMETERS,
  MIN_RANDOM_SPREAD_PCT,
  PARAMETERS,
  REPORT_PATH,
  aliveness,
  boundOf,
  contentHash,
  differs,
  dragLimitedKph,
  gripLimitG,
  loadBalance,
  protocolTracks,
  ruleset,
  runSweeps,
  score,
  type Score,
  type SweepRow,
} from './support.mjs';

const data = loadBalance();
const pub = publicTracks();
const OBJECTIVES = ['tight', 'mixed', 'fast', 'public', 'protocol'] as const;
const TRACK_OF = { tight: 'copper-quay', mixed: 'hollow-ridge', fast: 'long-reach' } as const;
const shippedReference = readJson<{ design: Design }>(
  'packages/baselines/entries/reference.json',
).design;
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
const r3 = (x: number) => Number(x.toFixed(3));

let pool: WasmPool;
let protocol: Track[];
/** Every run made by this file, for the lower-bound checks of item 6. */
const allRuns: { what: string; track: string; design: Design; s: Score }[] = [];

beforeAll(async () => {
  pool = new WasmPool();
  protocol = await protocolTracks(pool);
});
afterAll(async () => {
  await pool?.close();
});

async function scored(what: string, design: Design, track: Track): Promise<Score> {
  const s = await score(pool, design, track);
  allRuns.push({ what, track: track.id, design, s });
  return s;
}

const once = <T>(fn: () => Promise<T>) => {
  let p: Promise<T> | undefined;
  return () => (p ??= fn());
};

/** Every candidate of the balance run on every protocol track, re-scored. */
const rescoredPool = once(() =>
  Promise.all(
    data.candidates.map(async (c) => ({
      name: c.name,
      design: c.design,
      stored: c.protocol,
      scores: await Promise.all(protocol.map((t) => scored(`candidate ${c.name}`, c.design, t))),
    })),
  ),
);

function objectiveTracks(o: (typeof OBJECTIVES)[number]): string[] {
  if (o === 'public') return pub.map((t) => t.id);
  if (o === 'protocol') return protocol.map((t) => t.id);
  return [TRACK_OF[o]];
}

const shippedSweep = once(() => runSweeps(pool, data.sensitivity.base, pub));

const reportSample = once(async () => {
  const sampler = (await import(new URL('packages/baselines/dist/sampler.js', repoUrl).href)) as {
    randomDesigns: (seed: number, count: number, rs: typeof ruleset) => Design[];
  };
  const designs = sampler.randomDesigns(data.random.seed, data.random.sample_size, ruleset);
  const rows = await Promise.all(
    designs.map((d) => Promise.all(pub.map((t) => scored('report sample', d, t)))),
  );
  return { designs, rows };
});

const spread = (times: number[]) => {
  const [p5, p50, p95] = [5, 50, 95].map((p) => percentile(times, p)) as [number, number, number];
  return { p5, p50, p95, spread_pct: (100 * (p95 - p5)) / p50 };
};

// ---------------------------------------------------------------------------------------------
// Markdown tables of the balance report
// ---------------------------------------------------------------------------------------------

const reportText = () => readFileSync(fileURLToPath(new URL(REPORT_PATH, repoUrl)), 'utf8');

/** The table that follows a heading, as rows of cell text. */
function tableAfter(text: string, heading: string): string[][] {
  const at = text.indexOf(heading);
  if (at < 0) throw new Error(`balance report: no "${heading}"`);
  const lines = text.slice(at).split('\n');
  const start = lines.findIndex((l) => l.startsWith('|'));
  const rows: string[][] = [];
  for (let i = start; i < lines.length && lines[i]!.startsWith('|'); i++) {
    rows.push(
      lines[i]!.slice(1, -1)
        .split('|')
        .map((c) => c.trim().replaceAll('**', '')),
    );
  }
  return rows.filter((r) => !r.every((c) => /^-+:?$/.test(c)));
}

describe('gate 3: where the balance data comes from', () => {
  it('was computed with the simulator, ruleset and tracks in this checkout', () => {
    expect(data.sim_version).toBe(simVersion());
    expect(data.ruleset_id).toBe(ruleset.id);
    expect(data.ruleset_hash).toBe(contentHash(ruleset));
    expect(data.protocol.tracks.map((t) => t.id)).toEqual(protocol.map((t) => t.id));
    expect(data.protocol.tracks.map((t) => t.hash)).toEqual(protocol.map((t) => contentHash(t)));
    expect(data.protocol.tracks.filter((t) => !t.held_out).map((t) => t.kind)).toEqual([
      'tight',
      'mixed',
      'fast',
    ]);
  });

  it('every candidate design re-scores to its stored time on all eight protocol tracks', async () => {
    const rows = await rescoredPool();
    const differing: string[] = [];
    for (const c of rows) {
      c.scores.forEach((s, i) => {
        const st = c.stored[i]!;
        if (s.scored_s !== st.scored_s || s.status !== st.status) {
          differing.push(
            `${c.name} on ${st.track_id}: ${s.scored_s} ${s.status}, stored ${st.scored_s}`,
          );
        }
      });
    }
    console.log(
      `gate 3: ${rows.length} candidates x ${protocol.length} tracks re-scored, ${differing.length} differ from balance.json`,
    );
    expect(rows.length).toBeGreaterThanOrEqual(5);
    expect(differing).toEqual([]);
  }, 1_800_000);

  it('each winner is a legal car and the best candidate for its objective', async () => {
    const rows = await rescoredPool();
    for (const o of OBJECTIVES) {
      const ids = objectiveTracks(o);
      const total = (c: (typeof rows)[number]) =>
        sum(c.scores.filter((_, i) => ids.includes(protocol[i]!.id)).map((s) => s.scored_s));
      const best = rows.reduce((a, b) => (total(b) < total(a) - 1e-9 ? b : a));
      const w = data.winners[o];
      const v = validate(w.design, ruleset);
      console.log(
        `gate 3 winner ${o}: stored ${w.total_s} s (${w.name}), best of the re-scored pool ${total(best).toFixed(3)} s (${best.name}), ` +
          `cost ${v.cost.total.toFixed(3)}, mass ${v.mass_kg} kg`,
      );
      expect(v.valid, `${o} winner is legal`).toBe(true);
      expect(v.cost.total).toBeLessThanOrEqual(ruleset.budget_cap);
      expect(r3(total(best))).toBe(w.total_s);
      expect(best.design).toEqual(w.design);
    }
  }, 1_800_000);
});

describe('gate 3 item 1: tight and fast winners differ in at least 3 parameters', () => {
  it('counts the parameters that differ', () => {
    const [tight, fast] = [data.winners.tight.design, data.winners.fast.design];
    const differing = PARAMETERS.filter((p) => differs(p, tight, fast));
    console.log(
      `gate 3 item 1: ${differing.length} of ${PARAMETERS.length} differ: ` +
        differing.map((p) => `${p.name} (${p.get(tight)} / ${p.get(fast)})`).join(', '),
    );
    expect(PARAMETERS).toHaveLength(13);
    expect(differing.length).toBeGreaterThanOrEqual(MIN_DIFFERING_PARAMETERS);
  });
});

describe('gate 3 item 2: every parameter changes lap time by at least 0.5% on some track', () => {
  const print = (base: string, rows: SweepRow[]) => {
    for (const a of aliveness(rows)) {
      const detail = rows
        .filter((r) => r.parameter === a.parameter)
        .map(
          (r) =>
            `${r.name} ${r.tracks.map((t) => `${t.change_pct.toFixed(2)}`).join('/')}` +
            (r.refused ? ` (${r.refused} illegal points left out)` : ''),
        )
        .join('; ');
      console.log(
        `gate 3 item 2 from the ${base}: ${a.parameter} ${a.largest_pct.toFixed(3)}%${a.alive ? '' : ' DEAD'} [${detail}]`,
      );
    }
  };

  it('sweeps every parameter from the reference car (the sweep the balance report states)', async () => {
    const rows = await shippedSweep();
    print('reference car', rows);
    const measured = aliveness(rows);
    expect(measured.map((a) => a.parameter)).toEqual(PARAMETERS.map((p) => p.name));
    for (const a of measured) expect(Number.isFinite(a.largest_pct), a.parameter).toBe(true);
    // No point of the sweep is a car that fails to finish: a DNF would count as a huge change.
    expect(rows.flatMap((r) => r.tracks.map((t) => t.dnf))).toEqual(
      rows.flatMap((r) => r.tracks.map(() => 0)),
    );
  }, 1_800_000);

  it.fails(
    knownFailing(
      'gate 3 item 2',
      `from the reference car every parameter moves lap time by at least 0.5% on some track; measured ${KNOWN_FAILING.gate3Item2}`,
    ),
    async () => {
      const dead = aliveness(await shippedSweep()).filter((a) => !a.alive);
      expect(
        dead.map((a) => `${a.parameter}: ${a.largest_pct.toFixed(3)}% (needs ${ALIVE_PCT}%)`),
        'parameters that move lap time by less than 0.5% on every public track',
      ).toEqual([]);
    },
    1_800_000,
  );

  it('reproduces the stored sweep point for point where the values coincide', async () => {
    const rows = await shippedSweep();
    let points = 0;
    const differing: string[] = [];
    for (const stored of data.sensitivity.rows) {
      const mine = rows.find((r) => r.name === stored.name);
      if (!mine) continue;
      for (const t of stored.times) {
        const mt = mine.tracks.find((x) => x.track_id === t.track_id)!;
        stored.values.forEach((v, i) => {
          const j = mine.labels.indexOf(String(v));
          if (j < 0) return;
          points += 1;
          if (mt.times[j] !== t.scored_s[i]) {
            differing.push(
              `${stored.name} ${v} on ${t.track_id}: ${mt.times[j]} vs ${t.scored_s[i]}`,
            );
          }
        });
      }
    }
    console.log(`gate 3 item 2: ${points} stored sweep points re-run, ${differing.length} differ`);
    expect(points).toBeGreaterThan(250);
    expect(differing).toEqual([]);
  }, 1_800_000);
});

describe('gate 3 item 3: no parameter sits at the same bound in every optimizer winner', () => {
  const table = () => {
    const designs = OBJECTIVES.map((o) => data.winners[o].design);
    return PARAMETERS.map((p) => {
      const bounds = designs.map((d) => boundOf(p, d));
      const values = designs.map((d) => p.get(d));
      return {
        name: p.name,
        values,
        bounds,
        same: bounds[0] !== null && bounds.every((b) => b === bounds[0]),
        universal: p.kind !== 'continuous' && values.every((v) => v === values[0]),
      };
    });
  };

  it('tabulates every parameter over the five winners', () => {
    const rows = table();
    for (const r of rows) {
      console.log(
        `gate 3 item 3 ${r.name}: ${r.values.join(' / ')} | bounds ${r.bounds.map((b) => b ?? '-').join(' / ')}` +
          `${r.same ? ' | SAME BOUND IN EVERY WINNER' : ''}${r.universal ? ' | same choice in every winner' : ''}`,
      );
    }
    expect(rows.map((r) => r.name)).toEqual(PARAMETERS.map((p) => p.name));
    for (const r of rows) expect(r.values, r.name).toHaveLength(OBJECTIVES.length);
  });

  it.fails(
    knownFailing(
      'gate 3 item 3',
      `no parameter sits at the same bound in every optimizer winner; measured ${KNOWN_FAILING.gate3Item3}`,
    ),
    () => {
      expect(
        table()
          .filter((r) => r.same)
          .map((r) => `${r.name} at its ${r.bounds[0]} in every winner`),
        'parameters at the same bound in every winner',
      ).toEqual([]);
    },
  );
});

describe('gate 3 item 4: random designs spread at least 8%, the reference is within 5% of the best', () => {
  it("QA's own random valid designs spread at least 8% on every public track", async () => {
    // Sensible gearing and at least 80 of 100 points spent: a narrower, harder sample than a
    // uniform draw, so the spread is not just cars stuck in one short gear.
    const { designs, refused } = randomDesigns(3304, 200, ruleset, {
      gearing: 'sensible',
      minCost: 80,
    });
    const rows = await Promise.all(
      designs.map((d) => Promise.all(pub.map((t) => scored('QA random', d, t)))),
    );
    pub.forEach((t, i) => {
      const col = rows.map((r) => r[i]!);
      const s = spread(col.map((c) => c.scored_s));
      console.log(
        `gate 3 item 4 QA sample ${t.id}: ${designs.length} designs (${refused} draws refused), ` +
          `${col.filter((c) => c.status !== 'finished').length} dnf, P5 ${s.p5.toFixed(3)} median ${s.p50.toFixed(3)} ` +
          `P95 ${s.p95.toFixed(3)}, spread ${s.spread_pct.toFixed(1)}%`,
      );
      expect(s.spread_pct, t.id).toBeGreaterThanOrEqual(MIN_RANDOM_SPREAD_PCT);
    });
  }, 1_800_000);

  it("the report's own sample regenerates from its seed and re-scores to its percentiles", async () => {
    const { designs, rows } = await reportSample();
    expect(designs).toHaveLength(data.random.sample_size);
    expect(designs[data.random.chosen_index]).toEqual(data.random.chosen_design);
    for (const d of designs) expect(validate(d, ruleset).valid).toBe(true);
    pub.forEach((t, i) => {
      const s = spread(rows.map((r) => r[i]!.scored_s));
      const stored = data.random.spread.find((x) => x.track_id === t.id)!;
      console.log(
        `gate 3 item 4 report sample ${t.id}: P5 ${s.p5.toFixed(3)} median ${s.p50.toFixed(3)} P95 ${s.p95.toFixed(3)} ` +
          `spread ${s.spread_pct.toFixed(2)}% (stored ${stored.spread_pct.toFixed(2)}%)`,
      );
      // Percentiles of the same thousand times: equal up to float rounding of the interpolation.
      expect(Math.abs(s.p5 - stored.p5)).toBeLessThan(1e-6);
      expect(Math.abs(s.p50 - stored.p50)).toBeLessThan(1e-6);
      expect(Math.abs(s.p95 - stored.p95)).toBeLessThan(1e-6);
      expect(s.spread_pct).toBeGreaterThanOrEqual(MIN_RANDOM_SPREAD_PCT);
    });
  }, 3_600_000);

  it('the reference car is within 5% of the best car over the public tracks', async () => {
    expect(data.reference.design).toEqual(shippedReference);
    const rows = await rescoredPool();
    const publicTotal = (scores: Score[]) =>
      sum(scores.filter((_, i) => i < pub.length).map((s) => s.scored_s));
    const best = Math.min(...rows.map((c) => publicTotal(c.scores)));
    const ref = sum(
      await Promise.all(
        pub.map(async (t) => (await scored('reference', shippedReference, t)).scored_s),
      ),
    );
    const gap = 100 * (ref / best - 1);
    const perTrack = await Promise.all(
      pub.map(async (t, i) => {
        const mine = (await score(pool, shippedReference, t)).scored_s;
        const trackBest = Math.min(...rows.map((c) => c.scores[i]!.scored_s));
        return `${t.id} ${(100 * (mine / trackBest - 1)).toFixed(3)}%`;
      }),
    );
    console.log(
      `gate 3 item 4 reference: ${ref.toFixed(3)} s over the public tracks, best car ${best.toFixed(3)} s, ` +
        `gap ${gap.toFixed(3)}%; against each track's own best car: ${perTrack.join(', ')}`,
    );
    expect(protocol.slice(0, pub.length).map((t) => t.id)).toEqual(pub.map((t) => t.id));
    expect(gap).toBeGreaterThan(0);
    expect(gap).toBeLessThanOrEqual(MAX_REFERENCE_GAP_PCT);
  }, 1_800_000);
});

describe('gate 3 item 5: artifacts/balance-report.md is written with these numbers', () => {
  it('exists and names the simulator and ruleset it was made from', () => {
    expect(existsSync(new URL(REPORT_PATH, repoUrl))).toBe(true);
    const text = reportText();
    expect(text).toContain(`Simulator ${simVersion()}`);
    expect(text).toContain(contentHash(ruleset));
  });

  it('states the tight against fast count and each winner as measured here', async () => {
    const text = reportText();
    const [tight, fast] = [data.winners.tight.design, data.winners.fast.design];
    const count = PARAMETERS.filter((p) => differs(p, tight, fast)).length;
    expect(text).toContain(`### Tight against fast: ${count} parameters differ`);
    const table = tableAfter(text, '## Winners');
    const times = table.find((r) => r[0] === 'objective time (s)')!;
    const rows = await rescoredPool();
    OBJECTIVES.forEach((o, i) => {
      const ids = objectiveTracks(o);
      const best = Math.min(
        ...rows.map((c) =>
          sum(c.scores.filter((_, k) => ids.includes(protocol[k]!.id)).map((s) => s.scored_s)),
        ),
      );
      expect(times[i + 1], o).toBe(best.toFixed(3));
    });
  }, 1_800_000);

  it('states the sensitivity of every parameter as measured here', async () => {
    const table = tableAfter(reportText(), '## Sensitivity').slice(1);
    const rows = await shippedSweep();
    const names = new Set(table.map((r) => r[0]!.split(':')[0]!));
    for (const p of PARAMETERS) expect(names.has(p.name), `${p.name} in the report`).toBe(true);
    let compared = 0;
    for (const r of table) {
      const mine = rows.find((m) => m.name === r[0]);
      if (!mine) continue;
      // The report's gearing rows sweep different points than QA's, so only rows with the same
      // name (the eleven-point and whole-scale sweeps) are compared.
      mine.tracks.forEach((t, i) =>
        expect(r[i + 1], `${r[0]} ${t.track_id}`).toBe(t.change_pct.toFixed(2)),
      );
      compared += 1;
    }
    expect(compared).toBeGreaterThanOrEqual(12);
  }, 1_800_000);

  it('states the bound check, the random spread and the reference gap as measured here', async () => {
    const text = reportText();
    const bounds = tableAfter(text, '## Bounds check and endpoint test').slice(1);
    const designs = OBJECTIVES.map((o) => data.winners[o].design);
    for (const p of PARAMETERS.filter((x) => x.kind === 'continuous')) {
      const row = bounds.find((r) => r[0] === p.name)!;
      const same = designs.every(
        (d) => boundOf(p, d) !== null && boundOf(p, d) === boundOf(p, designs[0]!),
      );
      expect(row[3], `${p.name} same bound in all`).toBe(same ? 'YES' : 'no');
    }
    const random = tableAfter(text, '## Random designs').slice(1);
    const { rows } = await reportSample();
    pub.forEach((t, i) => {
      const s = spread(rows.map((r) => r[i]!.scored_s));
      const row = random.find((r) => r[0] === t.id)!;
      expect(row.slice(1, 5)).toEqual([
        s.p5.toFixed(3),
        s.p50.toFixed(3),
        s.p95.toFixed(3),
        s.spread_pct.toFixed(1),
      ]);
    });
    const ref = sum(
      await Promise.all(pub.map(async (t) => (await score(pool, shippedReference, t)).scored_s)),
    );
    const best = data.winners.public.total_s;
    expect(text).toContain(
      `reference ${ref.toFixed(3)} s, optimizer best ${best.toFixed(3)} s, gap ${(100 * (ref / best - 1)).toFixed(2)}%`,
    );
  }, 3_600_000);

  it('its gate summary does not claim an item that fails here', async () => {
    const summary = tableAfter(reportText(), '## Gate summary').slice(1);
    const met = (label: string) => summary.find((r) => r[0]!.startsWith(label))![1];
    const designs = OBJECTIVES.map((o) => data.winners[o].design);
    const sameBound = PARAMETERS.some((p) => {
      const b = designs.map((d) => boundOf(p, d));
      return b[0] !== null && b.every((x) => x === b[0]);
    });
    const dead = aliveness(await shippedSweep()).some((a) => !a.alive);
    expect(met('No parameter at the same bound in every winner')).toBe(sameBound ? 'NO' : 'yes');
    expect(met('Every parameter changes lap time by at least 0.5%')).toBe(dead ? 'NO' : 'yes');
    expect(met('Tight and fast winners differ')).toBe('yes');
    expect(met('Random designs spread')).toBe('yes');
    expect(met('Reference within 5%')).toBe('yes');
  }, 1_800_000);
});

describe('gate 3 item 6: no valid design beats the physical lower bound on lap time', () => {
  // The gate names no bound, and no test in tests/exploits covers this item. QA checks, over
  // every time trial this file made (the candidate pool on eight tracks, the report's 1000
  // random designs and QA's 200 on the public tracks, the reference):
  //
  // - the physical limits that bound a lap, each a closed form from the ruleset: top speed
  //   against the drag-limited speed, and peak cornering, acceleration and braking against the
  //   most the tires can do (support.mjs). No tolerance: a car over one of these broke physics.
  // - every clean lap against the car's own theoretical lap. That number is the driver's plan,
  //   not a bound: on the frozen ruleset a few random designs lap up to 0.13% under it on the
  //   public tracks (and many, by up to 7.5%, on a tight oval that is not a public track; see
  //   tight-oval.mjs). So the count is printed, and the assertion is a tripwire of QA's choosing
  //   at 0.5%, the size this gate treats as a real change in lap time.
  const TRIPWIRE_PCT = 0.5;

  it('no car exceeds its drag-limited top speed or the grip of its tires', async () => {
    await rescoredPool();
    await reportSample();
    expect(allRuns.length).toBeGreaterThan(3000);
    const over: string[] = [];
    const closest = { top_kph: Infinity, lateral: 0, accel: 0, braking: 0 };
    for (const run of allRuns) {
      const top = dragLimitedKph(run.design);
      const { grip_g, drag_g } = gripLimitG(run.design);
      closest.top_kph = Math.min(closest.top_kph, top - run.s.top_speed_kph);
      if (run.s.top_speed_kph > top) {
        over.push(
          `${run.what} on ${run.track}: ${run.s.top_speed_kph} km/h, drag limit ${top.toFixed(2)}`,
        );
      }
      // Grass drags on a sliding wheel, which is not tire grip, so runs with an excursion
      // are judged on top speed only.
      if (run.s.excursions > 0) continue;
      const ratios = {
        lateral: run.s.peak.lateral_g / grip_g,
        accel: run.s.peak.accel_g / grip_g,
        braking: run.s.peak.braking_g / (grip_g + drag_g),
      };
      for (const key of ['lateral', 'accel', 'braking'] as const) {
        closest[key] = Math.max(closest[key], ratios[key]);
        if (ratios[key] > 1) {
          over.push(
            `${run.what} on ${run.track}: peak ${key} at ${ratios[key].toFixed(3)} of the tire limit`,
          );
        }
      }
    }
    console.log(
      `gate 3 item 6 physical limits over ${allRuns.length} time trials: closest top speed ${closest.top_kph.toFixed(2)} km/h under the drag limit; ` +
        `largest share of the tire limit: cornering ${closest.lateral.toFixed(3)}, acceleration ${closest.accel.toFixed(3)}, braking ${closest.braking.toFixed(3)}`,
    );
    expect(over.slice(0, 20), 'runs over a physical limit').toEqual([]);
  }, 3_600_000);

  it('no clean lap is more than 0.5% quicker than the car own theoretical lap', async () => {
    await rescoredPool();
    await reportSample();
    const under: { text: string; margin: number }[] = [];
    let smallest = Infinity;
    let laps = 0;
    for (const run of allRuns) {
      run.s.lap_times_s.forEach((lap, i) => {
        if (run.s.lap_penalties_s[i] !== 0) return;
        laps += 1;
        const margin = 100 * (lap / run.s.theoretical_lap_s - 1);
        smallest = Math.min(smallest, margin);
        if (margin < 0) {
          under.push({
            margin,
            text: `${run.what} on ${run.track}: lap ${i + 1} ${lap} s, theoretical ${run.s.theoretical_lap_s} s (${margin.toFixed(3)}%)`,
          });
        }
      });
    }
    under.sort((a, b) => a.margin - b.margin);
    console.log(
      `gate 3 item 6 laps: ${laps} clean laps in ${allRuns.length} time trials; ${under.length} are quicker than the car own theoretical lap, ` +
        `the furthest by ${Math.abs(Math.min(0, smallest)).toFixed(3)}%` +
        under
          .slice(0, 5)
          .map((u) => `\n  ${u.text}`)
          .join(''),
    );
    expect(laps).toBeGreaterThan(9000);
    expect(
      under.filter((u) => u.margin < -TRIPWIRE_PCT).map((u) => u.text),
      'clean laps more than 0.5% under the theoretical lap',
    ).toEqual([]);
  }, 3_600_000);
});
