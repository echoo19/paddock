/**
 * artifacts/balance-report.md, written from data/balance.json, the shipped
 * ruleset, and the starting ruleset kept in data/. Every number in it is
 * measured or computed from measurements; the only hand-written text is the
 * reason for each ruleset change, and those reasons point at the tables that
 * measure them rather than quoting numbers.
 */
import type { Ruleset } from '@gt3/shared';
import { describeValue } from './analysis.js';
import {
  CHOICES,
  CHOICE_OBJECTIVES,
  hasChoice,
  OBJECTIVES,
  type BalanceData,
  type Objective,
  type TrackScore,
} from './balance.js';
import { CONTINUOUS_PARAMS } from './operators.js';
import { contentHash, type TrackRef } from './protocol.js';
import { rolesMarkdown, rolesMismatch, type RoleStudy } from './roles.js';
import { PARAMETERS } from './space.js';
import type { TipBasis } from './tips.js';

const CHASSIS_MASS_REASON =
  'Length and width cost mass again: 80 kg per metre of wheelbase and 60 per metre of track width, ' +
  'with the base set so a 2.7 by 1.75 m car keeps its mass. At 10 kg per metre (the first retune) ' +
  'every winner sat at the 3.2 m maximum wheelbase and the tight and fast winners at the 2.0 m ' +
  'maximum width; this price is meant to put the optimum inside the range and apart on tight and ' +
  'fast tracks. Whether it does: the bounds check, the endpoint test and the chassis balance target.';

/** Why each changed number changed. Keyed by dotted path prefix; the longest match wins. */
export const CHANGE_REASONS: Record<string, string> = {
  'costs.engine_tier':
    'Every tier dearer and the top step dearest (16 points), so a tier 5 engine has to be paid for ' +
    'with grip, aero, or brakes. Where it still pays: the winners and the archetype table.',
  'costs.drivetrain':
    'RWD 10 points over FWD (was 3), AWD 4 over RWD (was 9): what FWD saves can be spent, and AWD ' +
    'is priced for its traction. Measured in Discrete choices.',
  'costs.tire_compound':
    'Soft dearer, but less of a premium over medium than its grip edge; hard free. Compounds now ' +
    'trade grip against points over three laps and against wear over longer runs (wear table).',
  'costs.tire_width':
    'Wide dearer (16 points, 12 after the second retune, at which wide was in every winner), so on a ' +
    'power track the drag and points of wide tires are a real price. Measured in Discrete choices.',
  'costs.brake_tier':
    'Tier 3 only half a point over tier 2: its extra force is worth buying only on a car whose ' +
    'tires can use it. Measured in Discrete choices.',
  'costs.splitter_per_pct':
    'Aero dearer (33 points for both at full size, was 22). A tier 5 engine with full aero leaves ' +
    '7 points, less than RWD alone, so a car cannot max both.',
  'costs.rear_wing_per_pct':
    'Aero dearer (33 points for both at full size, was 22). A tier 5 engine with full aero leaves ' +
    '7 points, less than RWD alone, so a car cannot max both.',
  'components.chassis.base_mass_kg': CHASSIS_MASS_REASON,
  'components.chassis.mass_per_m_wheelbase_kg': CHASSIS_MASS_REASON,
  'components.chassis.mass_per_m_track_width_kg': CHASSIS_MASS_REASON,
  'components.chassis.cg_height_m':
    'A higher centre of gravity (0.36 m): more load transfer, so a short or narrow chassis costs ' +
    'more grip, and track width changes lap time by more than 0.5% from the reference (sweep).',
  'components.aero.body_cd_a_per_m_track_width':
    'A wide track costs less drag, so track width trades cornering grip against drag instead of ' +
    'always losing.',
  'components.aero.splitter_cd_a_max':
    'Worse lift-to-drag for aero: full aero were best even on the fast track before.',
  'components.aero.rear_wing_cd_a_max':
    'Worse lift-to-drag for aero: full aero were best even on the fast track before.',
  'components.drivetrains.AWD':
    'AWD was slower everywhere: 30 kg over RWD and the worst efficiency. 15 kg and 0.90 make its ' +
    'traction worth something. Measured in Discrete choices.',
  'components.drivetrains.FWD':
    'FWD lighter (12 kg) and more efficient (0.98), as a transverse front drive with no shaft to the ' +
    'rear axle would be: it was slowest on every track. Measured in Discrete choices.',
  'components.tire_compounds.soft':
    'Wear about 18 times faster, a larger grip loss at full wear, and a smaller grip edge: soft wins ' +
    'a three-lap run and loses longer ones (wear table).',
  'components.tire_compounds.medium':
    'Wear 10 times faster, so a long run costs grip, kept low enough that both reference cars lap ' +
    'within 3% of their fresh-tire theoretical lap over ten laps (ten-lap table).',
  'components.tire_compounds.hard':
    'More grip (1.46, close to medium) and about 11 times the wear: the cheap, durable choice, meant ' +
    'to win the longest run. Whether it does: the wear table and the compound balance target.',
  'components.tire_widths.wide':
    'More drag and mass for wide tires: they were best on every track. Drag 0.27 m² (0.21 after the ' +
    'second retune): with 16 points, re-polished probes put standard ahead on the fast track and wide on ' +
    'the tight one. Measured in Discrete choices.',
  'components.tire_widths.narrow': 'Less drag for narrow tires, kept from the first retune.',
  'components.tire_widths.narrow.load_sensitivity':
    'Every width loses grip 2.3 times faster per newton above its nominal load, so the load ' +
    'transfer of a short or narrow chassis costs real grip (the source of the chassis optima).',
  'components.tire_widths.standard.load_sensitivity':
    'Every width loses grip 2.3 times faster per newton above its nominal load, so the load ' +
    'transfer of a short or narrow chassis costs real grip (the source of the chassis optima).',
  'components.tire_widths.wide.load_sensitivity':
    'Every width loses grip 2.3 times faster per newton above its nominal load, so the load ' +
    'transfer of a short or narrow chassis costs real grip (the source of the chassis optima).',
  'components.brakes':
    'Brake forces near what the tires can use. Tier 1 (6.8 kN, about 1 g on a 720 kg car) limits ' +
    'braking from speed; tier 2 (12.5 kN) holds the schema reference at full throttle from rest; ' +
    'tier 3 (16 kN) is meant to pay when downforce loads the tires. Lighter brakes keep the mass trade. ' +
    'Measured in Discrete choices and Brake hold.',
};

/** A discrete choice "has a use" on a track when its best car is within this much of the best. */
export const USE_MARGIN_PCT = 0.5;

const f1 = (x: number): string => x.toFixed(1);
const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;
const f2 = (x: number): string => x.toFixed(2);
const f3 = (x: number): string => x.toFixed(3);

function total(s: readonly TrackScore[]): number {
  return s.reduce((a, t) => a + t.scored_s, 0);
}

/** Leaf-by-leaf differences between two JSON values, as dotted paths (array elements count one by one). */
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
  if (Array.isArray(a) && Array.isArray(b) && a.length === b.length) {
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

/** A Markdown table. Every row must have exactly one cell per heading. */
export function table(head: string[], rows: string[][]): string {
  rows.forEach((r, i) => {
    if (r.length !== head.length)
      throw new Error(
        `table row ${i + 1} has ${r.length} cells for ${head.length} headings (${head.join(', ')})`,
      );
  });
  const line = (cells: string[]): string => `| ${cells.join(' | ')} |`;
  return [line(head), line(head.map(() => '---')), ...rows.map(line)].join('\n');
}

export function writeReport(
  data: BalanceData,
  rs: Ruleset,
  start: Ruleset,
  commands: string[],
  tips?: TipBasis,
): string {
  if (data.ruleset_id !== rs.id || data.ruleset_hash !== contentHash(rs))
    throw new Error(
      `balance data is for ruleset ${data.ruleset_id} ${data.ruleset_hash}, not the shipped ` +
        `${rs.id} ${contentHash(rs)}`,
    );
  const out: string[] = [];
  const pubIds = data.protocol.tracks.filter((t) => !t.held_out).map((t) => t.id);
  const allIds = data.protocol.tracks.map((t) => t.id);
  const kindOf = (id: string): string => data.protocol.tracks.find((t) => t.id === id)?.kind ?? '';
  const idOfKind = (k: string): string => pubIds.find((id) => kindOf(id) === k) ?? k;
  const w = data.winners;
  const gate: [string, boolean, string][] = [];
  const targets: [string, boolean, string][] = [];
  const objIds = (o: Objective): string[] =>
    o === 'protocol' ? allIds : o === 'public' ? pubIds : [idOfKind(o)];
  const objTotal = (s: readonly TrackScore[], o: Objective): number => {
    const ids = new Set(objIds(o));
    return s.filter((t) => ids.has(t.track_id)).reduce((a, t) => a + t.scored_s, 0);
  };
  const label: Record<Objective, string> = {
    tight: `Tight (${idOfKind('tight')})`,
    mixed: `Mixed (${idOfKind('mixed')})`,
    fast: `Fast (${idOfKind('fast')})`,
    public: 'All public tracks',
    protocol: `Protocol (${allIds.length} tracks)`,
  };
  const nTracks = allIds.length;

  out.push(`# Balance report: ${data.ruleset_id}`);
  out.push('');
  out.push(
    `Generated by \`packages/baselines\` from \`packages/baselines/data/balance.json\`. Simulator ` +
      `${data.sim_version} (WASM), ruleset \`${data.ruleset_id}\` with content hash ` +
      `\`${data.ruleset_hash}\` (SHA-256 of the canonical JSON). Every time below is the benchmark ` +
      `time-trial score: ${data.protocol.laps} laps from a standing start, seed ${data.protocol.seed}, ` +
      `a DNF scored as 300 s per lap, unless a table says otherwise.`,
  );
  out.push('');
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
        ['Front splitter, per percent', String(c.splitter_per_pct)],
        ['Rear wing, per percent', String(c.rear_wing_per_pct)],
        ['Budget cap', String(rs.budget_cap)],
        ['Minimum mass', `${rs.min_mass_kg} kg`],
      ],
    ),
  );
  out.push('');
  const diffs = jsonDiff(start, rs).filter((d) => !d.path.startsWith('description'));
  out.push(
    `Changes from the starting ruleset (the file at tag \`gate-2\`): ${diffs.length} numbers, one row each.`,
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

  // ---- Searches ----
  out.push('## Searches');
  out.push('');
  const cfg = data.config.search;
  out.push(
    `Each objective has its own unlimited search: ${cfg.restarts} independent restarts from random ` +
      `populations (${cfg.initial} designs, mu ${cfg.mu}, lambda ${cfg.lambda}), their final populations ` +
      `merged and evolved again, then a coordinate-search polish. A population stops when its best score ` +
      `has gone ${cfg.stallGenerations} generations without beating the best at its last significant ` +
      `improvement by more than ${cfg.minGain * 100}% (at least ${cfg.minGenerations} generations), or at ` +
      `the cap of ${cfg.maxGenerations}. Polish steps every continuous parameter, every discrete choice ` +
      `(with the aero refit to the budget), every effective gear on its own, the whole gearing, the gear ` +
      `count, and a constant-spend front-to-rear wing trade, at steps of ${cfg.polishSteps.join(', ')} of ` +
      `each range, until the smallest step finds nothing better. Phases are listed as generations and ` +
      `how they stopped (s = stalled, c = hit the cap).`,
  );
  out.push('');
  out.push(
    table(
      [
        'Objective',
        'Seed',
        'Search best (s)',
        'Restart bests (s)',
        'Restart spread',
        'Phases',
        'Designs',
      ],
      OBJECTIVES.map((o) => {
        const s = data.searches[o];
        return [
          label[o],
          String(s.seed),
          f3(s.total_s),
          s.restart_bests.map(f3).join(', '),
          `${f2(s.restart_spread_pct)}%`,
          s.phases
            .map((p) => `${p.label} ${p.generations}${p.stop === 'stalled' ? 's' : 'c'}`)
            .join(', '),
          String(s.designs_evaluated),
        ];
      }),
    ),
  );
  out.push('');
  const capped = OBJECTIVES.flatMap((o) =>
    data.searches[o].phases.filter((p) => p.stop === 'cap').map((p) => `${o} ${p.label}`),
  );
  out.push(
    capped.length
      ? `Phases that hit the generation cap instead of stalling: ${capped.join(', ')}.`
      : 'Every phase stalled before the generation cap.',
  );
  out.push('');

  // ---- Pool ----
  out.push('## Cross-scored candidates');
  out.push('');
  out.push(
    `Every design found (the five searches, ${data.archetypes.length} archetypes, ${data.choices.length} ` +
      `constrained choice searches, the reference, each polish, and each endpoint test) is scored on all ` +
      `${nTracks} protocol tracks. For each objective the best candidate is polished on that objective and the ` +
      `result joins the pool; this repeats until no objective's winner is beaten by any candidate ` +
      `(${data.settle_rounds} rounds in all). A winner is therefore the best car found for its objective ` +
      `by any search. Objective times, s (bold: the winner):`,
  );
  out.push('');
  // Bold by the winner's design, not its name: two polishes can share a name.
  const winnerDesign = new Map(OBJECTIVES.map((o) => [o, JSON.stringify(w[o].design)]));
  const ranked = [...data.candidates].sort(
    (a, b) => objTotal(a.protocol, 'protocol') - objTotal(b.protocol, 'protocol'),
  );
  out.push(
    table(
      ['Candidate', ...OBJECTIVES.map((o) => label[o])],
      ranked.map((cand) => [
        cand.name,
        ...OBJECTIVES.map((o) => {
          const t = f3(objTotal(cand.protocol, o));
          return winnerDesign.get(o) === JSON.stringify(cand.design) ? `**${t}**` : t;
        }),
      ]),
    ),
  );
  out.push('');

  // ---- Winners ----
  out.push('## Winners');
  out.push('');
  out.push(
    table(
      ['Parameter', ...OBJECTIVES.map((o) => label[o])],
      [
        ...PARAMETERS.map((p) => [p, ...OBJECTIVES.map((o) => describeValue(w[o].design, p))]),
        ['cost (points)', ...OBJECTIVES.map((o) => f1(w[o].cost))],
        ['mass (kg)', ...OBJECTIVES.map((o) => f1(w[o].mass_kg))],
        ['objective time (s)', ...OBJECTIVES.map((o) => f3(w[o].total_s))],
        ['polished from', ...OBJECTIVES.map((o) => w[o].from)],
        ['time before polish (s)', ...OBJECTIVES.map((o) => f3(w[o].start_s))],
        ['polish passes', ...OBJECTIVES.map((o) => String(w[o].polish_passes))],
      ],
    ),
  );
  out.push('');
  out.push('Each winner on every protocol track (scored time, s):');
  out.push('');
  out.push(
    table(
      ['Winner', ...allIds, 'public total', 'protocol total'],
      OBJECTIVES.map((o) => [
        label[o],
        ...w[o].protocol.map((t) => f3(t.scored_s)),
        f3(objTotal(w[o].protocol, 'public')),
        f3(objTotal(w[o].protocol, 'protocol')),
      ]),
    ),
  );
  out.push('');
  const diffCount = data.tight_vs_fast.filter((d) => d.different).length;
  out.push(`### Tight against fast: ${diffCount} parameters differ`);
  out.push('');
  out.push(
    'A continuous parameter differs when the gap is more than 5% of its range; a discrete one when ' +
      'the choice differs; gearing is one group, judged on the effective overall ratios (gear count, or ' +
      'any gear, first, interior or top, more than 5% of the log overall-ratio range apart).',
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

  // ---- Bounds and endpoints ----
  out.push('## Bounds check and endpoint test');
  out.push('');
  out.push(
    `Winners: tight, mixed, fast, all public, protocol. A continuous value is near a bound when within ` +
      `${data.config.at_bound * 100}% of its range of it; tiers at 1 or the top, gear count at 1 or 6, ` +
      `soft/hard and narrow/wide are the ends of their scales. "Universal" means every winner made the ` +
      `same discrete choice.`,
  );
  out.push('');
  out.push(
    table(
      [
        'Parameter',
        'Values (tight / mixed / fast / public / protocol)',
        'Near bound',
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
  const untested = data.bounds
    .filter((b) => b.sameBoundEverywhere && CONTINUOUS_PARAMS.includes(b.parameter))
    .map((b) => `${b.parameter} ${b.bounds[0] ?? ''}`.trim());
  const universal = data.bounds.filter((b) => b.universal).map((b) => b.parameter);
  out.push(
    'Endpoint test: an interior value counts only if the winner beats the same car pinned at the ' +
      'bound with everything else re-polished on the same objective. A bound is tested only on ' +
      'winners away from it. Wheelbase and track width are tested on the tight and fast winners at ' +
      'each bound; every other continuous parameter on the single-track winner farthest from each ' +
      'bound (and the next one if that is refuted).' +
      (untested.length
        ? ` Not tested, because every winner sits at the bound: ${untested.join(', ')}.`
        : ''),
  );
  out.push('');
  out.push(
    table(
      [
        'Parameter',
        'Bound',
        'Winner',
        'Winner value',
        'Winner (s)',
        'Pinned and re-polished (s)',
        'Interior wins',
      ],
      data.endpoint.map((e) => [
        e.parameter,
        `${e.bound} (${e.bound_value})`,
        e.objective,
        String(e.winner_value),
        f3(e.winner_s),
        f3(e.pinned_s),
        e.confirmed ? `yes, by ${f3(e.pinned_s - e.winner_s)} s` : 'NO',
      ]),
    ),
  );
  out.push('');
  // A (parameter, bound) is settled when some tested interior winner beat its pinned endpoint.
  const pairs = new Map<string, boolean>();
  for (const e of data.endpoint) {
    const k = `${e.parameter} ${e.bound}`;
    pairs.set(k, (pairs.get(k) ?? false) || e.confirmed);
  }
  const unconfirmed = [...pairs].filter(([, ok]) => !ok).map(([k]) => k);
  gate.push([
    'No parameter at the same bound in every winner (5% of range)',
    atBound.length === 0,
    atBound.length ? atBound.join(', ') : 'none',
  ]);
  gate.push([
    'Every interior claim beats its pinned endpoint',
    unconfirmed.length === 0,
    unconfirmed.length
      ? `refuted: ${unconfirmed.join(', ')}`
      : `${pairs.size} parameter bounds confirmed`,
  ]);
  gate.push([
    'No universal discrete choice across the winners',
    universal.length === 0,
    universal.length ? universal.join(', ') : 'none',
  ]);
  out.push(
    `Budget use: ${OBJECTIVES.map((o) => `${o} ${f1(w[o].cost)}`).join(', ')} of ${rs.budget_cap} points.`,
  );
  out.push('');
  // Chassis target: tight and fast interior on both chassis dimensions, confirmed, and different.
  const chassis = (['wheelbase', 'track_width'] as const).map((p) => {
    const rows = data.endpoint.filter(
      (e) => e.parameter === p && (e.objective === 'tight' || e.objective === 'fast'),
    );
    const allConfirmed = rows.length === 4 && rows.every((e) => e.confirmed);
    const differs = data.tight_vs_fast.find((d) => d.parameter === p)?.different ?? false;
    const tv = data.tight_vs_fast.find((d) => d.parameter === p);
    return {
      p,
      ok: allConfirmed && differs,
      detail: `${p} ${tv?.a} vs ${tv?.b}, ${rows.filter((e) => e.confirmed).length}/4 endpoints beaten`,
    };
  });
  targets.push([
    'Wheelbase and track width: interior optima on tight and fast, and different',
    chassis.every((x) => x.ok),
    chassis.map((x) => x.detail).join('; '),
  ]);

  // ---- Choices ----
  out.push('## Discrete choices');
  out.push('');
  out.push(
    `A constrained search per choice and track (${data.choices.length} in all, ` +
      `${plural(data.config.choice.restarts ?? cfg.restarts, 'restart')}, cap ${data.config.choice.maxGenerations ?? cfg.maxGenerations} ` +
      `generations, plus the best pool car adapted to the choice and the best pool car that has it), ` +
      `everything else free. Each cell is the best time with that choice on that track from the whole ` +
      `pool (the constrained search or any other candidate), and its gap to the best car of any choice. ` +
      `A choice has a use on a track when it is within ${USE_MARGIN_PCT}% of the best there.`,
  );
  out.push('');
  const choiceTargets: string[] = [];
  for (const group of Object.keys(CHOICES) as (keyof typeof CHOICES)[]) {
    const has = (d: BalanceData['candidates'][number]['design'], v: string): boolean =>
      hasChoice(d, group, v);
    const rows = CHOICES[group].map((v) => {
      const cells = CHOICE_OBJECTIVES.map((o) => {
        const best = Math.min(...data.candidates.map((cand) => objTotal(cand.protocol, o)));
        const mine = Math.min(
          ...data.candidates
            .filter((cand) => has(cand.design, v))
            .map((cand) => objTotal(cand.protocol, o)),
        );
        return { o, mine, gap: (mine / best - 1) * 100 };
      });
      return { v, cells, used: cells.filter((x) => x.gap <= USE_MARGIN_PCT).map((x) => x.o) };
    });
    out.push(`**${group}**`);
    out.push('');
    out.push(
      table(
        [group, ...CHOICE_OBJECTIVES.map((o) => label[o]), 'Has a use on'],
        rows.map((r) => [
          r.v,
          ...r.cells.map((x) => `${f3(x.mine)} (+${f2(x.gap)}%)`),
          r.used.length ? r.used.join(', ') : 'none',
        ]),
      ),
    );
    out.push('');
    for (const r of rows) if (!r.used.length) choiceTargets.push(`${group} ${r.v}`);
    targets.push([
      `Every ${group.replace('_', ' ')} choice has a use (within ${USE_MARGIN_PCT}% on some track)`,
      rows.every((r) => r.used.length > 0),
      rows
        .map(
          (r) =>
            `${r.v}: ${r.used.join('/') || 'none'} (best gap ${f2(Math.min(...r.cells.map((x) => x.gap)))}%)`,
        )
        .join('; '),
    ]);
  }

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

  // ---- Random spread ----
  const r = data.random;
  out.push('## Random designs');
  out.push('');
  out.push(
    `${r.sample_size} designs drawn from the sampler's prior (seed ${r.seed}) and scored on all ${nTracks} ` +
      `protocol tracks; ${r.dnf_runs} of ${r.sample_size * data.protocol.tracks.length} runs did not ` +
      `finish. The prior: every chassis, aero and brake number uniform in its range; engine tier, ` +
      `drivetrain, compound, width and brake tier uniform; gear count uniform in 1-6; gearing drawn as ` +
      `effective overall ratios, with probability ${r.prior.plausible} a top gear log-uniform in ` +
      `${r.prior.top[0]}-${r.prior.top[1]} and a first gear ${r.prior.spread[0]}-${r.prior.spread[1]} ` +
      `times the top, otherwise a top gear log-uniform over the whole legal overall range and a first ` +
      `gear log-uniform between it and the maximum; the gears between spaced geometrically with up to ` +
      `${r.prior.jitter} of a step of jitter; the final drive uniform among those that encode the ratios. ` +
      `Over-budget and underweight draws are redrawn. Spread statistic: (95th percentile - 5th ` +
      `percentile) / median of the 3-lap scored time, per public track.`,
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
  out.push("By the top gear's redline speed:");
  out.push('');
  out.push(
    table(
      ['Top-gear redline speed', 'Designs', 'Mean protocol (s)', 'Median protocol (s)'],
      r.by_top_speed.map((b) => [
        b.band,
        String(b.count),
        b.count ? f3(b.mean_s) : '-',
        b.count ? f3(b.median_s) : '-',
      ]),
    ),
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
  const zero = total(data.baselines.random);
  const hundred = total(data.baselines.optimizer_unlimited);
  const refT = total(data.baselines.reference);
  const gapClosed = (x: number): number => ((zero - x) / (zero - hundred)) * 100;
  const refScale = (x: number): number => ((refT - x) / (refT - hundred)) * 100;
  out.push(
    table(
      ['Baseline', ...allIds, 'Total (s)', 'Gap closed', 'Reference-to-ceiling'],
      roles.map((role) => [
        role,
        ...data.baselines[role].map((t) => f3(t.scored_s) + (t.status === 'dnf' ? ' DNF' : '')),
        f3(total(data.baselines[role])),
        `${f1(gapClosed(total(data.baselines[role])))}%`,
        `${f1(refScale(total(data.baselines[role])))}%`,
      ]),
    ),
  );
  out.push('');
  out.push(
    `Gap closed (the headline, SPEC.md) = (random - entry) / (random - unlimited): random is 0% ` +
      `(${f3(zero)} s), the unlimited optimizer 100% (${f3(hundred)} s). The secondary ` +
      `reference-to-ceiling scale = (reference - entry) / (reference - unlimited): the reference is 0% ` +
      `(${f3(refT)} s), the unlimited optimizer 100%; below 0% is slower than the reference.`,
  );
  out.push('');
  out.push(
    `The 20-run optimizer, five seeds under the same rules (benchmark mode, ${data.limited.budget} runs, ` +
      `public tracks, decisions on complete public results only). The \`optimizer_20\` entry is the ` +
      `median seed, ${data.limited.median_seed}.`,
  );
  out.push('');
  const limTotals = data.limited.seeds.map((s) => s.protocol_total_s);
  out.push(
    table(
      ['Seed', 'Runs', 'Public total (s)', 'Protocol (s)', 'Gap closed', 'Reference-to-ceiling'],
      data.limited.seeds.map((s) => [
        String(s.seed) + (s.seed === data.limited.median_seed ? ' (shipped)' : ''),
        String(s.runs.length),
        f3(s.public_total_s),
        f3(s.protocol_total_s),
        `${f1(gapClosed(s.protocol_total_s))}%`,
        `${f1(refScale(s.protocol_total_s))}%`,
      ]),
    ),
  );
  out.push('');
  const lmean = limTotals.reduce((a, b) => a + b, 0) / limTotals.length;
  out.push(
    `Mean ${f3(lmean)} s (${f1(gapClosed(lmean))}% gap closed), range ${f3(Math.min(...limTotals))} to ` +
      `${f3(Math.max(...limTotals))} s.`,
  );
  out.push('');

  // ---- Headroom ----
  out.push('## Headroom for agents');
  out.push('');
  const head = refT - hundred;
  out.push(
    `From the reference to the unlimited ceiling: ${f3(head)} s over the ${nTracks} tracks, ` +
      `${f2((head / refT) * 100)}% of the reference's time, which is ${f1(gapClosed(hundred) - gapClosed(refT))} ` +
      `points of gap closed. Reference-derived edits, each scored on the protocol:`,
  );
  out.push('');
  out.push(
    table(
      [
        'Edit',
        'Public tests to find it',
        'Public total (s)',
        'Protocol (s)',
        'Gap closed',
        'Share of reference-to-ceiling',
      ],
      data.reference_edits.map((e) => [
        e.name,
        String(e.tests),
        f3(e.public_total_s),
        f3(e.protocol_total_s),
        `${f1(gapClosed(e.protocol_total_s))}%`,
        `${f1(refScale(e.protocol_total_s))}%`,
      ]),
    ),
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
      ['Engine', 'Drive', 'Public total (s)', 'vs best', 'Compound', 'Width', 'Brakes', 'Aero F/R'],
      arch.map((a) => [
        String(a.fixed.engine_tier),
        String(a.fixed.drivetrain),
        f3(a.total_s),
        `+${f2((a.total_s / archBest - 1) * 100)}%`,
        a.design.tires.compound,
        a.design.tires.width,
        `${a.design.brakes.size_tier} @ ${a.design.brakes.bias_front_pct}%`,
        `${a.design.aero.splitter_pct} / ${a.design.aero.rear_wing_pct}`,
      ]),
    ),
  );
  out.push('');

  // ---- Wear ----
  out.push('## Tire wear over a run');
  out.push('');
  out.push(
    'Each compound on two cars, the reference and the public-track winner, summed over the three public ' +
      `tracks at the protocol's ${data.protocol.laps} laps and at 10 and 20 laps (solo runs, no contact). ` +
      'Budget-matched: the compound changes, with the aero cut just far enough to pay for it (and, ' +
      'when cutting the aero is not enough, the cheapest other change, listed). Fixed aero: every ' +
      'compound runs the soft car of the budget-matched table, so only the compound differs. Wear is the mean of the four tires at the end, and in brackets the most worn tire ' +
      '(worst track), 0 to 1. Bold: the fastest compound at that distance.',
  );
  out.push('');
  const lapsList = [...new Set(data.wear.map((x) => x.laps))];
  const compoundBest: Record<string, Record<number, string>> = {};
  for (const car of [...new Set(data.wear.map((x) => x.design))]) {
    for (const variant of ['budget-matched', 'fixed-aero'] as const) {
      const rowsOf = (comp: string, l: number): BalanceData['wear'] =>
        data.wear.filter(
          (x) => x.design === car && x.variant === variant && x.compound === comp && x.laps === l,
        );
      const comps = ['soft', 'medium', 'hard'].filter(
        (comp) => rowsOf(comp, lapsList[0] as number).length,
      );
      if (!comps.length) continue;
      const aero = rowsOf(comps[0] as string, lapsList[0] as number)[0];
      const fastest = new Map(
        lapsList.map((l) => {
          let b = '';
          let bt = Infinity;
          for (const comp of comps) {
            const t = rowsOf(comp, l).reduce((a, x) => a + x.total_s, 0);
            if (t < bt) {
              bt = t;
              b = comp;
            }
          }
          return [l, b];
        }),
      );
      if (variant === 'fixed-aero') compoundBest[car] = Object.fromEntries(fastest);
      out.push(
        `**${car}, ${variant}**` +
          (variant === 'fixed-aero' && aero
            ? ` (aero ${aero.splitter_pct} / ${aero.rear_wing_pct})`
            : ''),
      );
      out.push('');
      out.push(
        table(
          [
            'Compound',
            'Aero F/R',
            'Also changed',
            ...lapsList.flatMap((l) => [`${l} laps total (s)`, 'wear (max)']),
          ],
          comps.map((comp) => {
            const first = rowsOf(comp, lapsList[0] as number)[0];
            return [
              comp,
              first ? `${first.splitter_pct} / ${first.rear_wing_pct}` : '-',
              first?.also_changed.length ? first.also_changed.join(', ') : '-',
              ...lapsList.flatMap((l) => {
                const rows = rowsOf(comp, l);
                const t = rows.reduce((a, x) => a + x.total_s, 0);
                const mean = rows.reduce((a, x) => a + x.tire_wear, 0) / Math.max(1, rows.length);
                const max = Math.max(...rows.map((x) => x.tire_wear_max));
                const dnf = rows.some((x) => x.status === 'dnf') ? ' (DNF)' : '';
                const cell = f3(t) + dnf;
                return [fastest.get(l) === comp ? `**${cell}**` : cell, `${f3(mean)} (${f3(max)})`];
              }),
            ];
          }),
        ),
      );
      out.push('');
    }
  }
  const refBest = compoundBest.reference ?? {};
  targets.push([
    'Compounds trade over distance (reference, fixed aero: fastest at 3 / 10 / 20 laps)',
    new Set(Object.values(refBest)).size >= 2 && refBest[20] === 'hard',
    lapsList.map((l) => `${l}: ${refBest[l] ?? '-'}`).join(', '),
  ]);

  // ---- Ten-lap check ----
  out.push('## Reference cars over ten laps');
  out.push('');
  out.push(
    'The Phase 2 gate run: 10 laps, seed 1, each flying lap (lap 2 on) against the theoretical ' +
      'speed-profile lap on fresh tires, so tire wear shows up here. The schema reference is the car ' +
      'that gate tests; the shipped reference is the `reference` baseline.',
  );
  out.push('');
  out.push(
    table(
      [
        'Car',
        'Track',
        'Status',
        'Theoretical lap (s)',
        'Worst flying lap',
        'Mean flying lap',
        'Unclean incidents',
      ],
      data.ten_lap.map((t) => [
        t.design,
        t.track_id,
        t.status,
        f3(t.theoretical_lap_s),
        `+${f2(t.worst_pct)}%`,
        `+${f2(t.mean_pct)}%`,
        String(t.unclean_incidents),
      ]),
    ),
  );
  out.push('');
  const schemaWorst = Math.max(
    ...data.ten_lap.filter((t) => t.design === 'schema reference').map((t) => t.worst_pct),
  );
  targets.push([
    'Schema reference: ten-lap flying laps within 3% of the theoretical lap',
    schemaWorst <= 3,
    `worst +${f2(schemaWorst)}%`,
  ]);

  // ---- Brake hold ----
  out.push('## Brake hold');
  out.push('');
  out.push(
    'Full brake and full throttle from rest for 30 s on the fast track, each car on each brake tier ' +
      '(its own tier marked). A car holds when it moves less than 0.01 m. At rest the brake on each ' +
      'driven wheel cancels drive up to its own share of the brake force (PHYSICS.md 5), and drive at ' +
      "rest is the engine's idle-rpm torque through first gear, so a car holds when its driven axle's " +
      'brake share covers that.',
  );
  out.push('');
  out.push(
    table(
      [
        'Car',
        'Engine',
        'Drive',
        'Bias',
        'First gear overall',
        'Tier 1 (m)',
        'Tier 2 (m)',
        'Tier 3 (m)',
      ],
      [...new Set(data.brake_hold.map((h) => h.design))].map((name) => {
        const rows = data.brake_hold.filter((h) => h.design === name);
        const h0 = rows[0];
        return [
          name,
          String(h0?.engine_tier),
          String(h0?.drivetrain),
          `${h0?.bias_front_pct}%`,
          String(h0?.first_overall_ratio),
          ...[1, 2, 3].map((t) => {
            const h = rows.find((x) => x.brake_tier === t);
            if (!h) return '-';
            const v = f3(h.moved_m);
            return h.own_tier ? `**${v}**` : v;
          }),
        ];
      }),
    ),
  );
  out.push('');
  const ownCreep = data.brake_hold.filter((h) => h.own_tier && !h.holds).map((h) => h.design);
  targets.push([
    'Brake hold on the tier each car chose',
    ownCreep.length === 0,
    ownCreep.length ? `creeps: ${ownCreep.join(', ')}` : 'every car holds',
  ]);

  // ---- Tip basis ----
  if (tips) {
    out.push('## Tip basis');
    out.push('');
    out.push(
      'From `packages/baselines/data/tip-basis.json` (`node packages/baselines/dist/cli.js tips`): ' +
        'per public track and parameter, the best value found, which recommended values are clearly ' +
        `right (within ${tips.thresholds.right_pct}% of the best from the track winner and within ` +
        `${tips.thresholds.right_reference_pct}% from the reference) and clearly wrong (at least ` +
        `${tips.thresholds.wrong_pct}% slower from both, and still after the rest of the car is ` +
        're-polished). Parameters whose best value depends on the rest of the car are marked; a tip ' +
        'on them is unfair either way.',
    );
    out.push('');
    const fmtV = (v: unknown): string =>
      Array.isArray(v) ? `${v.length} gears` : typeof v === 'number' ? String(v) : String(v);
    for (const id of pubIds) {
      const rows = tips.rows.filter((r) => r.track_id === id);
      if (!rows.length) continue;
      out.push(`**${id}** (${kindOf(id)})`);
      out.push('');
      out.push(
        table(
          [
            'Parameter',
            'Best',
            'Best from reference / public winner',
            'Depends on car',
            'Right',
            'Wrong (cost)',
          ],
          rows.map((r) => [
            r.parameter,
            fmtV(r.best_value),
            `${fmtV(r.best_by_base.reference)} / ${fmtV(r.best_by_base.public_winner)}`,
            r.depends_on_car ? 'yes' : 'no',
            r.values
              .filter((v) => v.verdict === 'right')
              .map((v) => fmtV(v.value))
              .join(', ') || '-',
            r.values
              .filter((v) => v.verdict === 'wrong')
              .map((v) => `${fmtV(v.value)} (${(v.total_cost_pct ?? 0).toFixed(1)}%)`)
              .join(', ') || '-',
          ]),
        ),
      );
      out.push('');
    }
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
      .join(', ')}; choice searches ${data.seeds.choice} upward; 20-run searches ` +
      `${data.seeds.limited.join(', ')}; random sample ${data.seeds.random}; time trials seed ` +
      `${data.protocol.seed}. Results do not depend on the worker count. Each stage is saved under a ` +
      `hash of its inputs (seeds, settings, upstream designs, tracks, ruleset, simulator and search ` +
      `code), so a rerun reuses only stages whose inputs are unchanged; \`--fresh\` recomputes all.`,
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
    '## Balance targets',
    '',
    table(
      ['Target', 'Met', 'Measured'],
      targets.map(([name, ok, detail]) => [name, ok ? 'yes' : 'NO', detail]),
    ),
    '',
  ];
  out.splice(summaryAt, 0, ...summary);
  void choiceTargets;
  return out.join('\n');
}

/**
 * The whole report as `report` writes it: the balance data's sections, then the seat study.
 * Refuses a tip basis or a seat study made from other balance data, another ruleset or another
 * simulator, so neither can be published stale.
 */
export function balanceReport(o: {
  data: BalanceData;
  rs: Ruleset;
  start: Ruleset;
  commands: string[];
  current: { simVersion: string; rulesetHash: string };
  tips?: TipBasis;
  roles?: { study: RoleStudy; pub: readonly TrackRef[] };
}): string {
  if (o.tips && o.tips.balance_data_hash !== contentHash(o.data))
    throw new Error(
      'data/tip-basis.json was made from other balance data: rerun `node packages/baselines/dist/cli.js tips`',
    );
  if (o.roles) {
    const stale = rolesMismatch(o.roles.study, o.data, o.rs, o.current);
    if (stale.length)
      throw new Error(
        `data/roles.json is stale (${stale.join('; ')}): rerun \`node packages/baselines/dist/cli.js roles\``,
      );
  }
  const text = writeReport(o.data, o.rs, o.start, o.commands, o.tips);
  return o.roles ? `${text}\n${rolesMarkdown(o.roles.study, o.roles.pub, o.rs)}` : text;
}
