/**
 * artifacts/balance-report.md, written from data/balance.json, the shipped
 * ruleset, and the starting ruleset kept in data/. Every number in it is
 * measured; the only hand-written text is the reason for each ruleset change.
 */
import type { Ruleset } from '@paddock/shared';
import type { BalanceData, TrackScore } from './balance.js';
import { describeValue } from './analysis.js';
import { PARAMETERS } from './space.js';

/** Why each changed number changed. Keyed by dotted path prefix; the longest match wins. */
export const CHANGE_REASONS: Record<string, string> = {
  'costs.engine_tier':
    'Every tier dearer and the top step dearest (16 points), so tier 5 must be paid for with grip, ' +
    'aero, or brakes. It still wins where power pays (the fast track), not everywhere.',
  'costs.drivetrain':
    'AWD 7 points over RWD instead of 9: with its new mass AWD wins where traction and braking ' +
    'stability pay, RWD where they do not.',
  'costs.tire_compound':
    'Soft dearer than before but less of a premium over medium than the grip gap was worth; ' +
    'compounds now cost about what they buy over three laps.',
  'costs.tire_width':
    'Wide dearer, so on a power track the drag and points of wide tires are a real price.',
  'costs.brake_tier':
    'Cheaper top tier: the bigger brakes are worth buying only for grippy, heavy cars.',
  'costs.front_wing_per_pct':
    'Wings dearer (33 points for both at full size against 22): full wings plus a big engine no longer fit.',
  'costs.rear_wing_per_pct':
    'Wings dearer (33 points for both at full size against 22): full wings plus a big engine no longer fit.',
  'components.chassis.mass_per_m_wheelbase_kg':
    'Wheelbase was nearly dead (0.35-0.47%). More mass per metre gives short cars a real advantage, ' +
    'traded against the stability and braking of a long one.',
  'components.chassis.mass_per_m_track_width_kg':
    'A wider track is less of a penalty, so the grip it gives in corners can pay on the tight track.',
  'components.aero.body_cd_a_per_m_track_width':
    'Same reason: track width trades cornering grip against drag instead of always losing.',
  'components.aero.front_wing_cd_a_max':
    'Worse lift-to-drag for wings: full wings were best even on the fast track. Now the fast track ' +
    'wants small wings and the tight track large ones.',
  'components.aero.rear_wing_cd_a_max':
    'Worse lift-to-drag for wings: full wings were best even on the fast track. Now the fast track ' +
    'wants small wings and the tight track large ones.',
  'components.drivetrains.AWD':
    'AWD was slower everywhere: 30 kg over RWD and the worst efficiency. 15 kg and 0.90 make its ' +
    'traction worth something.',
  'components.tire_compounds.soft':
    'Wear about 18 times faster with a larger grip loss at full wear, and a smaller grip edge: soft ' +
    'wins a 3-lap run and loses at 10 laps. Before, wear was 0.5% after 3 laps and soft was free.',
  'components.tire_compounds.medium':
    'Wear 10 times faster, so a long run costs grip; kept below soft so the reference car still laps within 3% of its fresh-tire theoretical lap over 10 laps (worst 2.3%).',
  'components.tire_compounds.hard':
    'Slightly more grip and about 11 times the wear: the cheap, durable choice for long runs.',
  'components.tire_widths.wide': 'More drag and mass: wide was best on every track.',
  'components.tire_widths.narrow': 'Less drag, so narrow tires have a use on a power track.',
  'components.brakes':
    'Brakes were nearly dead (0.14-0.22%, smallest fastest): even tier 1 out-braked the tires. ' +
    'Lower forces make tier 1 limit braking for most cars (and bias matter for tiers 2-3); lighter ' +
    'brakes keep the mass trade.',
};

const f1 = (x: number): string => x.toFixed(1);
const f2 = (x: number): string => x.toFixed(2);
const f3 = (x: number): string => x.toFixed(3);

function total(s: readonly TrackScore[]): number {
  return s.reduce((a, t) => a + t.scored_s, 0);
}

/** Leaf-by-leaf differences between two JSON values, as dotted paths. */
export function jsonDiff(
  a: unknown,
  b: unknown,
  path = '',
): { path: string; from: unknown; to: unknown }[] {
  if (JSON.stringify(a) === JSON.stringify(b)) return [];
  const isObj = (x: unknown): x is Record<string, unknown> =>
    x !== null && typeof x === 'object' && !Array.isArray(x);
  if (isObj(a) && isObj(b)) {
    const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])];
    return keys.flatMap((k) => jsonDiff(a[k], b[k], path ? `${path}.${k}` : k));
  }
  if (
    Array.isArray(a) &&
    Array.isArray(b) &&
    a.length === b.length &&
    a.some((x) => x !== null && typeof x === 'object')
  ) {
    return a.flatMap((x, i) => jsonDiff(x, b[i], `${path}.${i}`));
  }
  return [{ path, from: a, to: b }];
}

function reasonFor(path: string): string {
  let best = '';
  for (const k of Object.keys(CHANGE_REASONS)) {
    if ((path === k || path.startsWith(`${k}.`)) && k.length > best.length) best = k;
  }
  return best ? (CHANGE_REASONS[best] as string) : '';
}

function table(head: string[], rows: string[][]): string {
  const line = (cells: string[]): string => `| ${cells.join(' | ')} |`;
  return [line(head), line(head.map(() => '---')), ...rows.map(line)].join('\n');
}

export function writeReport(
  data: BalanceData,
  rs: Ruleset,
  start: Ruleset,
  commands: string[],
): string {
  const out: string[] = [];
  const pubIds = data.protocol.tracks.filter((t) => !t.held_out).map((t) => t.id);
  const kindOf = (id: string): string => data.protocol.tracks.find((t) => t.id === id)?.kind ?? '';
  const w = data.winners;
  const gate: [string, boolean, string][] = [];

  out.push('# Balance report: formula-a-v1');
  out.push('');
  out.push(
    `Generated by \`packages/baselines\` from \`packages/baselines/data/balance.json\`. Simulator ` +
      `${data.sim_version} (WASM), ruleset \`${data.ruleset_id}\` with content hash ` +
      `\`${data.ruleset_hash}\` (SHA-256 of the canonical JSON). Every time below is the benchmark ` +
      `time-trial score: ${data.protocol.laps} laps from a standing start, seed ${data.protocol.seed}, ` +
      `a DNF scored as 300 s per lap.`,
  );
  out.push('');

  // ---- Gate summary (filled after the sections compute their numbers) ----
  const summaryAt = out.length;

  // ---- Costs ----
  out.push('## Cost table and ruleset changes');
  out.push('');
  const c = rs.costs;
  out.push(
    table(
      ['Item', 'Cost (points)'],
      [
        ['Engine tier 1-5', c.engine_tier.join(' / ')],
        [
          'Drivetrain FWD / RWD / AWD',
          `${c.drivetrain.FWD} / ${c.drivetrain.RWD} / ${c.drivetrain.AWD}`,
        ],
        [
          'Tire compound soft / medium / hard',
          `${c.tire_compound.soft} / ${c.tire_compound.medium} / ${c.tire_compound.hard}`,
        ],
        [
          'Tire width narrow / standard / wide',
          `${c.tire_width.narrow} / ${c.tire_width.standard} / ${c.tire_width.wide}`,
        ],
        ['Brake tier 1-3', c.brake_tier.join(' / ')],
        ['Front wing, per percent', String(c.front_wing_per_pct)],
        ['Rear wing, per percent', String(c.rear_wing_per_pct)],
        ['Budget cap', String(rs.budget_cap)],
        ['Minimum mass', `${rs.min_mass_kg} kg`],
      ],
    ),
  );
  out.push('');
  const diffs = jsonDiff(start, rs).filter((d) => !d.path.startsWith('description'));
  out.push(
    `Changes from the starting ruleset (the file at tag \`gate-2\`), ${diffs.length} numbers:`,
  );
  out.push('');
  out.push(
    table(
      ['Field', 'Was', 'Now', 'Why'],
      diffs.map((d) => [
        `\`${d.path}\``,
        JSON.stringify(d.from),
        JSON.stringify(d.to),
        reasonFor(d.path),
      ]),
    ),
  );
  out.push('');

  // ---- Winners ----
  out.push('## Optimizer winners');
  out.push('');
  const order = ['tight', 'mixed', 'fast', 'public', 'protocol'] as const;
  const label: Record<(typeof order)[number], string> = {
    tight: `Tight (${pubIds.find((id) => kindOf(id) === 'tight') ?? ''})`,
    mixed: `Mixed (${pubIds.find((id) => kindOf(id) === 'mixed') ?? ''})`,
    fast: `Fast (${pubIds.find((id) => kindOf(id) === 'fast') ?? ''})`,
    public: 'All public tracks',
    protocol: 'Protocol (8 tracks)',
  };
  out.push(
    'Each winner is the unlimited search on that objective, run to convergence (seeds below). ' +
      'The all-track winner is the public-track one; the protocol winner is the `optimizer_unlimited` baseline. ' +
      'Each search runs three independent restarts from random populations, merges their populations and ' +
      'evolves them until they stall, then polishes the best by coordinate search. The multi-track searches ' +
      'also put the winners found before them into the merged population, so they are never worse than ' +
      'one of those on their own objective.',
  );
  out.push('');
  out.push(
    table(
      ['Parameter', ...order.map((o) => label[o])],
      [
        ...PARAMETERS.map((p) => [p, ...order.map((o) => describeValue(w[o].design, p))]),
        ['cost (points)', ...order.map((o) => f1(w[o].cost))],
        ['mass (kg)', ...order.map((o) => f1(w[o].mass_kg))],
        ['objective time (s)', ...order.map((o) => f3(w[o].total_s))],
        ['seed', ...order.map((o) => String(w[o].seed))],
        [
          'generations + polish passes',
          ...order.map((o) => `${w[o].generations} + ${w[o].polish_passes}`),
        ],
        ['designs evaluated', ...order.map((o) => String(w[o].designs_evaluated))],
        [
          'restart bests before merging (s)',
          ...order.map((o) => w[o].restart_bests.map((x) => f3(x)).join(', ')),
        ],
        [
          'other winners injected',
          ...order.map((o) => (w[o].injected.length ? w[o].injected.join(', ') : 'none')),
        ],
      ],
    ),
  );
  out.push('');
  out.push('Each winner on every public track (scored time, s):');
  out.push('');
  out.push(
    table(
      ['Winner', ...pubIds, 'public total'],
      order.map((o) => {
        const pub = w[o].protocol.filter((t) => !t.held_out);
        return [label[o], ...pub.map((t) => f3(t.scored_s)), f3(total(pub))];
      }),
    ),
  );
  out.push('');
  const diffCount = data.tight_vs_fast.filter((d) => d.different).length;
  out.push(`### Tight against fast: ${diffCount} parameters differ`);
  out.push('');
  out.push(
    'A continuous parameter differs when the gap is more than 5% of its range; a discrete one when ' +
      'the choice differs; gearing is one group, judged on the overall ratios (gear count, or the ' +
      'first or top overall ratio more than 5% of the log overall-ratio range apart).',
  );
  out.push('');
  out.push(
    table(
      ['Parameter', 'Tight winner', 'Fast winner', 'Differs'],
      data.tight_vs_fast.map((d) => [d.parameter, d.a, d.b, d.different ? 'yes' : 'no']),
    ),
  );
  out.push('');
  gate.push([
    'Tight and fast winners differ in at least 3 parameters',
    diffCount >= 3,
    `${diffCount} differ`,
  ]);

  // ---- Sensitivity ----
  out.push('## Sensitivity');
  out.push('');
  out.push(
    'Each parameter swept across its whole range from the reference car, everything else fixed, ' +
      'scored on each public track. The change is (slowest - fastest) / fastest over the legal points. ' +
      'Continuous parameters use 11 evenly spaced values; gearing is swept by gear count (first and ' +
      'last overall ratios kept, spaced evenly) and by an overall ratio scale across every factor the ' +
      'limits allow.',
  );
  out.push('');
  const sens = data.sensitivity.rows;
  out.push(
    table(
      ['Parameter', ...pubIds.map((id) => `${id} (%)`), 'Largest', 'On', 'Best value per track'],
      sens.map((r) => [
        r.name,
        ...r.change.map((x) => f2(x.pct)),
        f2(r.max.pct),
        r.max.track_id,
        r.times
          .map((t) => {
            let bi = -1;
            t.scored_s.forEach((x, i) => {
              if (x !== null && (bi < 0 || x < (t.scored_s[bi] as number))) bi = i;
            });
            return String(r.values[bi]);
          })
          .join(' / '),
      ]),
    ),
  );
  out.push('');
  const byParam = new Map<string, number>();
  for (const r of sens)
    byParam.set(r.parameter, Math.max(byParam.get(r.parameter) ?? 0, r.max.pct));
  const dead = [...byParam].filter(([, v]) => v < 0.5).map(([k]) => k);
  const illegal = sens.filter((r) => r.illegal.length > 0);
  if (illegal.length) {
    out.push(
      `Points skipped as illegal from this base: ${illegal.map((r) => `${r.name} ${r.illegal.join(', ')}`).join('; ')}.`,
    );
    out.push('');
  }
  gate.push([
    'Every parameter changes lap time by at least 0.5% on a public track',
    dead.length === 0,
    dead.length
      ? `below 0.5%: ${dead.join(', ')}`
      : `smallest ${f2(Math.min(...byParam.values()))}%`,
  ]);

  // ---- Bounds ----
  out.push('## Bounds check');
  out.push('');
  out.push(
    'Winners: tight, mixed, fast, all public, protocol. A continuous value is at a bound when within ' +
      '1% of its range of it; tiers at 1 or the top, gear count at 1 or 6, soft/hard and narrow/wide ' +
      'are the ends of their scales. "Universal" means every winner made the same discrete choice.',
  );
  out.push('');
  out.push(
    table(
      [
        'Parameter',
        'Values (tight / mixed / fast / public / protocol)',
        'Bounds',
        'Same bound in all',
        'Universal',
      ],
      data.bounds.map((b) => [
        b.parameter,
        b.values.join(' / '),
        b.bounds.map((x) => x ?? '-').join(' / '),
        b.sameBoundEverywhere ? 'YES' : 'no',
        b.universal ? 'YES' : 'no',
      ]),
    ),
  );
  out.push('');
  const atBound = data.bounds.filter((b) => b.sameBoundEverywhere).map((b) => b.parameter);
  const universal = data.bounds.filter((b) => b.universal).map((b) => b.parameter);
  gate.push([
    'No parameter at the same bound in every winner',
    atBound.length === 0,
    atBound.length ? atBound.join(', ') : 'none',
  ]);
  gate.push([
    'No universal discrete choice across the winners',
    universal.length === 0,
    universal.length ? universal.join(', ') : 'none',
  ]);
  out.push(
    `Budget use: ${order.map((o) => `${o} ${f1(w[o].cost)}`).join(', ')} of ${rs.budget_cap} points.`,
  );
  out.push('');

  // ---- Random spread ----
  const r = data.random;
  out.push('## Random designs');
  out.push('');
  out.push(
    `${r.sample_size} designs drawn uniformly over the legal space (seed ${r.seed}), each scored on all ` +
      `eight protocol tracks; ${r.dnf_runs} of ${r.sample_size * data.protocol.tracks.length} runs ` +
      `did not finish. Spread statistic: (95th percentile - 5th percentile) / median of the 3-lap ` +
      `scored time, per public track.`,
  );
  out.push('');
  out.push(
    table(
      ['Track', 'P5 (s)', 'Median (s)', 'P95 (s)', 'Spread (%)'],
      r.spread.map((s) => [s.track_id, f3(s.p5), f3(s.p50), f3(s.p95), f1(s.spread_pct)]),
    ),
  );
  out.push('');
  const minSpread = Math.min(...r.spread.map((s) => s.spread_pct));
  gate.push(['Random designs spread at least 8%', minSpread >= 8, `smallest ${f1(minSpread)}%`]);
  out.push(
    `Protocol totals over the sample: min ${f3(r.totals.min)}, P5 ${f3(r.totals.p5)}, median ` +
      `${f3(r.totals.p50)}, P95 ${f3(r.totals.p95)}, max ${f3(r.totals.max)}, mean ${f3(r.mean_s)} s. ` +
      `The \`random\` baseline is sample #${r.chosen_index}, score ${f3(r.chosen_score_s)} s.`,
  );
  out.push('');

  // ---- Reference vs optimizer ----
  out.push('## Reference against the optimizer');
  out.push('');
  const refPub = total(data.baselines.reference.filter((t) => !t.held_out));
  const bestPub = w.public.total_s;
  const gap = (refPub / bestPub - 1) * 100;
  out.push(
    `Total over the public tracks: reference ${f3(refPub)} s, optimizer best ${f3(bestPub)} s, ` +
      `gap ${f2(gap)}%.`,
  );
  out.push('');
  out.push(`Reference notes: ${data.reference.notes}`);
  out.push('');
  gate.push(['Reference within 5% of the optimizer best (public total)', gap <= 5, `${f2(gap)}%`]);

  // ---- Baselines ----
  out.push('## Baselines on the protocol tracks');
  out.push('');
  const roles = ['random', 'reference', 'optimizer_20', 'optimizer_unlimited'] as const;
  const ids = data.protocol.tracks.map((t) => t.id);
  const zero = total(data.baselines.random);
  const hundred = total(data.baselines.optimizer_unlimited);
  const gapClosed = (x: number): number => ((zero - x) / (zero - hundred)) * 100;
  out.push(
    table(
      ['Baseline', ...ids, 'Total (s)', 'Gap closed'],
      roles.map((role) => [
        role,
        ...data.baselines[role].map((t) => f3(t.scored_s) + (t.status === 'dnf' ? ' DNF' : '')),
        f3(total(data.baselines[role])),
        `${f1(gapClosed(total(data.baselines[role])))}%`,
      ]),
    ),
  );
  out.push('');
  out.push(
    `Gap closed = (random - entry) / (random - unlimited). Random is 0% (${f3(zero)} s), the unlimited ` +
      `optimizer 100% (${f3(hundred)} s). The 20-run optimizer used exactly ${data.limited.runs.length} ` +
      `test runs (seed ${data.limited.seed}).`,
  );
  out.push('');

  // ---- Archetypes ----
  out.push('## Archetypes on the public tracks');
  out.push('');
  out.push(
    'Best design found for each engine tier and drivetrain with everything else free, by coordinate ' +
      'search from the same plain car (a local search, so these are upper bounds on each archetype). ' +
      'Close totals mean an agent has more than one defensible car to build.',
  );
  out.push('');
  const arch = [...data.archetypes].sort((a, b) => a.total_s - b.total_s);
  const archBest = arch[0]?.total_s ?? NaN;
  out.push(
    table(
      [
        'Engine',
        'Drive',
        'Public total (s)',
        'vs best',
        'Compound',
        'Width',
        'Brakes',
        'Wings F/R',
      ],
      arch.map((a) => [
        String(a.fixed.engine_tier),
        String(a.fixed.drivetrain),
        f3(a.total_s),
        `+${f2((a.total_s / archBest - 1) * 100)}%`,
        a.design.tires.compound,
        a.design.tires.width,
        `${a.design.brakes.size_tier} @ ${a.design.brakes.bias_front_pct}%`,
        `${a.design.aero.front_wing_pct} / ${a.design.aero.rear_wing_pct}`,
      ]),
    ),
  );
  out.push('');

  // ---- Wear ----
  out.push('## Tire wear over a run');
  out.push('');
  out.push(
    'Each compound on two cars (the reference, and the public-track winner with only its compound ' +
      `changed), at the protocol's ${data.protocol.laps} laps and at 10 and 20 laps. Wear is the mean of ` +
      'the four tires at the end, 0 to 1.',
  );
  out.push('');
  const lapsList = [...new Set(data.wear.map((x) => x.laps))];
  for (const car of [...new Set(data.wear.map((x) => x.design))]) {
    out.push(`**${car}**`);
    out.push('');
    out.push(
      table(
        ['Compound', ...lapsList.flatMap((l) => [`${l} laps total (s)`, `wear`])],
        ['soft', 'medium', 'hard'].map((comp) => [
          comp,
          ...lapsList.flatMap((l) => {
            const rows = data.wear.filter(
              (x) => x.design === car && x.compound === comp && x.laps === l,
            );
            const t = rows.reduce((a, x) => a + x.total_s, 0);
            const wear = rows.reduce((a, x) => a + x.tire_wear, 0) / Math.max(1, rows.length);
            const dnf = rows.some((x) => x.status === 'dnf') ? ' (DNF)' : '';
            return [f3(t) + dnf, f3(wear)];
          }),
        ]),
      ),
    );
    out.push('');
  }

  // ---- Reproduce ----
  out.push('## Reproducing every number');
  out.push('');
  out.push('From the repo root:');
  out.push('');
  out.push('```sh');
  for (const cmd of commands) out.push(cmd);
  out.push('```');
  out.push('');
  out.push(
    `Seeds: unlimited search ${Object.entries(data.seeds.optimizer)
      .map(([k, v]) => `${k} ${v}`)
      .join(', ')}; 20-run search ${data.seeds.limited}; random sample ${data.seeds.random}; ` +
      `time trials seed ${data.protocol.seed}. Results do not depend on the worker count.`,
  );
  out.push('');

  const summary = [
    '## Gate summary',
    '',
    table(
      ['Item', 'Met', 'Measured'],
      gate.map(([name, ok, detail]) => [name, ok ? 'yes' : 'NO', detail]),
    ),
    '',
    'The exploit-hunter pass (no valid design beats the physical lower bound on lap time) is judged ' +
      'separately and is not measured here.',
    '',
  ];
  out.splice(summaryAt, 0, ...summary);
  return out.join('\n');
}
