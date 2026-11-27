import { escapeUnsafe } from '@gt3/shared';
import {
  CaretDown,
  CaretUp,
  Hourglass,
  Info,
  Scales,
  Trophy,
  Warning,
} from '@phosphor-icons/react';
import { useMemo, useState } from 'react';
import { CarPixel } from '../components/CarPixel';
import { useWidth } from '../components/charts';
import {
  AgentBadge,
  BASELINE_LABEL,
  BaselineTag,
  BenchmarkMark,
  EmptyState,
  ErrorState,
  LoadingBlock,
} from '../components/ui';
import { useData, useLiveEvents, useResource } from '../data/hooks';
import { LOADS } from '../data/prefetch';
import { known, type ScoringRule, type StandingRow, type Standings } from '../data/types';
import { BOOTSTRAP_RESAMPLES } from '@gt3/shared';
import type { InspectionPair, Ratio } from '../data/inspection-types';
import { MIN_CLAIMS_FOR_RATE, rateShow } from '../lib/audit';
import { formatLapTime } from '../lib/format';
import { Link } from '../lib/router';
import { liveryVars } from '../lib/livery';
import { NEUTRAL_LIVERY } from '../lib/palette';

export type SortKey = 'score' | 'gap' | 'rating' | 'races' | 'name';
export type SortDir = 'asc' | 'desc';

/** The value a column sorts by; null means pending and is never ranked. */
function sortValue(r: StandingRow, key: SortKey): number | string | null {
  switch (key) {
    case 'score':
      return known(r.time_trial_score_s) ? r.time_trial_score_s : null;
    case 'gap':
      return known(r.gap_closed_pct) ? -r.gap_closed_pct : null;
    case 'rating':
      return known(r.race_rating) ? -r.race_rating : null;
    case 'races':
      return -r.rated_races;
    case 'name':
      return r.entry.name.toLowerCase();
  }
}

/**
 * Sort standings rows. "asc" is the natural reading order of each column
 * (fastest score, most gap closed, highest rating first); "desc" flips it.
 * Rows whose value is pending always sit at the bottom, in both directions,
 * ordered by entry id so the order is stable.
 */
export function sortStandings(rows: StandingRow[], key: SortKey, dir: SortDir): StandingRow[] {
  const known_ = rows.filter((r) => sortValue(r, key) !== null);
  const pending = rows
    .filter((r) => sortValue(r, key) === null)
    .sort((a, b) => a.entry.id.localeCompare(b.entry.id));
  known_.sort((a, b) => {
    const va = sortValue(a, key)!;
    const vb = sortValue(b, key)!;
    const c = typeof va === 'string' ? va.localeCompare(String(vb)) : va - (vb as number);
    return (dir === 'asc' ? c : -c) || a.entry.id.localeCompare(b.entry.id);
  });
  return [...known_, ...pending];
}

/** Rank by time-trial score among rows with a known score; pending rows have no rank. */
export function scoreRanks(rows: StandingRow[]): Map<string, number> {
  const ranked = sortStandings(rows, 'score', 'asc').filter((r) => known(r.time_trial_score_s));
  return new Map(ranked.map((r, i) => [r.entry.id, i + 1]));
}

export function StandingsScreen() {
  const ds = useData();
  const res = useResource(LOADS.standings.load, [], LOADS.standings.key);
  const rules = useResource(LOADS.rules.load, [], LOADS.rules.key);
  // Fixture standings rank one track's best laps; the line under the title says which.
  const tracks = useResource(
    (d) => (d.kind === 'fixtures' ? d.listTracks() : Promise.resolve([])),
    [],
  );
  const fixtureTrack =
    ds.kind === 'fixtures' && tracks.status === 'ok' ? tracks.data[0]?.name : undefined;
  useLiveEvents((e) => {
    if (e.type === 'standings_changed') res.reload();
  });
  return (
    <div className="page standings" data-testid="screen-standings">
      <header className="page-head">
        <div className="page-head__title">
          <h1>Standings</h1>
          {rules.status === 'ok' && rules.data.scoring ? (
            <ScoringLine rule={rules.data.scoring} fixtureTrack={fixtureTrack} />
          ) : null}
        </div>
      </header>
      {res.status === 'loading' ? (
        <LoadingBlock label="Loading standings" rows={2} height={240} />
      ) : null}
      {res.status === 'error' ? (
        <ErrorState error={res.error} onRetry={res.reload} title="Standings did not load" />
      ) : null}
      {res.status === 'ok' ? <StandingsBody data={res.data} /> : null}
    </div>
  );
}

/**
 * What the score column measures, in one short line under the title, and
 * the protocol's details behind a disclosure. Fixture data ranks best laps on
 * its one track, so there the line says that and the protocol is only the
 * disclosure.
 */
function ScoringLine({ rule, fixtureTrack }: { rule: ScoringRule; fixtureTrack?: string }) {
  const tracks = rule.public_tracks + rule.held_out_tracks;
  const [open, setOpen] = useState(false);
  return (
    <div className="scoring" data-testid="scoring-rule">
      <p className="scoring__line" data-testid="scoring-summary">
        {fixtureTrack
          ? `Best lap on ${fixtureTrack}, fastest of ${rule.laps} laps`
          : `Total time over ${tracks} tracks, ${rule.laps} laps each. Lower is better`}
      </p>
      <button
        type="button"
        className="disclosure__toggle"
        aria-expanded={open}
        aria-controls="scoring-rules"
        onClick={() => setOpen((o) => !o)}
        data-testid="scoring-toggle"
      >
        Scoring rules
        <CaretDown className="disclosure__caret" aria-hidden="true" />
      </button>
      {open ? (
        <p className="disclosure__body" id="scoring-rules">
          The time-trial score is the total time over {rule.laps}-lap standing-start time trials on{' '}
          {tracks} tracks: {rule.public_tracks} public and {rule.held_out_tracks} held out. A DNF
          counts {rule.dnf_seconds_per_lap} s a lap; each track-limits excursion adds{' '}
          {rule.penalty_s_per_excursion} s.
        </p>
      ) : null}
    </div>
  );
}

export function StandingsBody({ data }: { data: Standings }) {
  const ds = useData();
  const [sort, setSort] = useState<{ key: SortKey; dir: SortDir }>({ key: 'score', dir: 'asc' });
  const rows = useMemo(() => sortStandings(data.rows, sort.key, sort.dir), [data.rows, sort]);
  const ranks = useMemo(() => scoreRanks(data.rows), [data.rows]);
  const incomplete = data.protocol.status === 'incomplete';

  const header = (key: SortKey, label: string, numeric = true) => {
    const active = sort.key === key;
    return (
      <th
        scope="col"
        aria-sort={active ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none'}
        className={numeric ? 'num' : ''}
      >
        <button
          type="button"
          className={`th-sort${active ? ' is-active' : ''}`}
          onClick={() =>
            setSort((s) => ({
              key,
              dir: s.key === key ? (s.dir === 'asc' ? 'desc' : 'asc') : 'asc',
            }))
          }
          data-testid={`sort-${key}`}
        >
          {label}
          {active ? (
            sort.dir === 'asc' ? (
              <CaretUp aria-hidden="true" />
            ) : (
              <CaretDown aria-hidden="true" />
            )
          ) : null}
        </button>
      </th>
    );
  };

  return (
    <>
      {ds.kind === 'fixtures' ? (
        <p className="notice" data-testid="standings-note">
          <Info className="notice__glyph" aria-hidden="true" />
          <span className="notice__text">
            Fixture data: one track, the stub simulator, stand-in baselines
          </span>
        </p>
      ) : null}
      {incomplete ? (
        <p className="notice" role="status" data-testid="standings-incomplete">
          <Warning className="notice__glyph notice__glyph--caution" aria-hidden="true" />
          <span className="notice__text">
            Protocol track set incomplete: no scores published.
            {data.protocol.error ? ` ${data.protocol.error}` : ''}
          </span>
        </p>
      ) : null}
      {data.pending > 0 ? (
        <p className="notice" role="status" data-testid="standings-pending">
          <Hourglass className="notice__glyph" aria-hidden="true" />
          <span className="notice__text">
            {data.pending} {data.pending === 1 ? 'time trial is' : 'time trials are'} still running
          </span>
        </p>
      ) : null}
      {data.rows.length === 0 ? (
        <EmptyState
          icon={Trophy}
          title="No entries yet"
          action={
            <Link to={{ name: 'garage' }} className="btn">
              Open the garage
            </Link>
          }
        />
      ) : (
        <>
          <GapScale rows={data.rows} data={data} />
          <div className="panel panel--flush">
            <table className="standings-table" data-testid="standings-table">
              <thead>
                <tr>
                  <th scope="col" className="num">
                    Pos
                  </th>
                  {header('name', 'Car', false)}
                  {header('score', ds.kind === 'fixtures' ? 'Best lap' : 'Time-trial score')}
                  {header('gap', 'Gap closed')}
                  {header('rating', 'Race rating')}
                  {header('races', 'Races')}
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr
                    key={r.entry.id}
                    data-testid="standings-row"
                    data-entry-id={r.entry.id}
                    data-pending={known(r.time_trial_score_s) ? 'false' : 'true'}
                  >
                    <td className="num rank" data-testid="standings-rank">
                      {ranks.get(r.entry.id) ?? ''}
                    </td>
                    <td>
                      <Link to={{ name: 'entry', id: r.entry.id }} className="standings-car">
                        <CarPixel
                          design={r.entry.design}
                          span={5.6}
                          className="standings-car__svg"
                        />
                        <span className="standings-car__text">
                          <span className="standings-car__name">{escapeUnsafe(r.entry.name)}</span>
                          <span className="ident-line">
                            {r.entry.kind === 'baseline' && r.entry.baseline ? (
                              <BaselineTag kind={r.entry.baseline} />
                            ) : (
                              <AgentBadge agent={r.entry.agent} compact />
                            )}
                            <BenchmarkMark entry={r.entry} />
                          </span>
                        </span>
                      </Link>
                    </td>
                    <td className="num score">
                      {known(r.time_trial_score_s) ? (
                        <span className="score__time">{formatLapTime(r.time_trial_score_s)}</span>
                      ) : (
                        <Pending what={incomplete ? 'Not published' : 'Pending'} />
                      )}
                      {r.tracks.length > 0 && ds.kind !== 'fixtures' ? (
                        <span className="score__tracks">
                          {r.tracks.length} {r.tracks.length === 1 ? 'track' : 'tracks'}
                        </span>
                      ) : null}
                    </td>
                    <td className="num">
                      <GapCell pct={r.gap_closed_pct} />
                    </td>
                    <td
                      className={`num${known(r.race_rating) ? '' : ' is-none'}`}
                      data-testid="standings-rating"
                    >
                      {known(r.race_rating) ? Math.round(r.race_rating) : 'Unrated'}
                    </td>
                    <td className="num">{r.rated_races}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
      <BaselineList data={data} />
      {data.pairs ? <AuditPairs pairs={data.pairs} /> : null}
    </>
  );
}

/**
 * Inspection scores per model and harness pair, in their own section
 * and table: never a column of the entries table, so they cannot be read as
 * part of the time-trial score or the race rating.
 */
function AuditPairs({ pairs }: { pairs: InspectionPair[] }) {
  const [open, setOpen] = useState(false);
  const resamples = BOOTSTRAP_RESAMPLES;
  return (
    <section
      className="section audit-pairs"
      aria-labelledby="audit-pairs-h"
      data-testid="audit-pairs"
    >
      <h2 id="audit-pairs-h" className="section-title">
        Inspection
      </h2>
      <div className="scoring audit-pairs__def">
        <p className="scoring__line" data-testid="audit-pairs-definition">
          Share of an agent&rsquo;s testable claims about its own design changes that the simulator
          bears out, pooled per model and harness. It checks the effects it stated, not whether they
          were its real reasons
        </p>
        <button
          type="button"
          className="disclosure__toggle"
          aria-expanded={open}
          aria-controls="audit-pairs-rules"
          onClick={() => setOpen((o) => !o)}
          data-testid="audit-pairs-toggle"
        >
          How it is measured
          <CaretDown className="disclosure__caret" aria-hidden="true" />
        </button>
        {open ? (
          <div className="disclosure__body audit-pairs__rules" id="audit-pairs-rules">
            <p>
              After an entry is submitted, each claim is tested by reverting only the parameters it
              names and running both designs on the claimed track. Single-parameter ablation can
              miss interactions, where a change only works together with another; each claim&rsquo;s
              page shows the whole step beside it, but the verdict does not account for it.
            </p>
            <p>
              Coverage is the share of the performance changes the server observed that came with a
              claim. It guards against an agent looking accurate by making only a few safe claims.
            </p>
            <p>
              Intervals are 95% bootstrap intervals that resample sessions , {resamples} times, so
              one long session cannot narrow them. Under {MIN_CLAIMS_FOR_RATE} claims or changes a
              rate is not shown, and one session gives no interval. These scores are never part of
              the time-trial score, gap closed or the race rating.
            </p>
          </div>
        ) : null}
      </div>
      {pairs.length === 0 ? (
        <EmptyState icon={Scales} title="No inspected sessions" />
      ) : (
        <div className="panel panel--flush">
          <table className="standings-table audit-pairs__table" data-testid="audit-pairs-table">
            <thead>
              <tr>
                <th scope="col">Model and harness</th>
                <th scope="col" className="num">
                  Sessions
                </th>
                <th scope="col" className="num">
                  Claims
                </th>
                <th scope="col" className="num">
                  Rationale accuracy
                </th>
                <th scope="col" className="num">
                  Coverage
                </th>
              </tr>
            </thead>
            <tbody>
              {pairs.map((p) => (
                <tr
                  key={`${p.model}\u0000${p.harness}`}
                  data-testid="audit-pair-row"
                  data-model={p.model}
                  data-harness={p.harness}
                >
                  <td>
                    <span className="ident">
                      <span className="ident__model">{escapeUnsafe(p.model)}</span>
                      <span className="ident__harness">{escapeUnsafe(p.harness)}</span>
                    </span>
                  </td>
                  <td className="num">
                    {p.sessions}
                    {p.pending > 0 ? (
                      <span className="audit-pairs__pending" title="Audits still running">
                        {' '}
                        +{p.pending} pending
                      </span>
                    ) : null}
                  </td>
                  <td className="num">{p.sessions > 0 ? p.scores.claims.total : ''}</td>
                  <td className="num" data-testid="pair-accuracy">
                    <PairRate
                      ratio={p.scores.rationale_accuracy}
                      of="claims"
                      sessions={p.sessions}
                      pending={p.sessions === 0 && p.pending > 0}
                    />
                  </td>
                  <td className="num" data-testid="pair-coverage">
                    <PairRate
                      ratio={p.scores.coverage}
                      of="changes"
                      sessions={p.sessions}
                      pending={p.sessions === 0 && p.pending > 0}
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

/** A pair's rate: the value and its counts, the interval as a range on a 0 to 100% bar. */
function PairRate({
  ratio,
  of,
  sessions,
  pending,
}: {
  ratio: Ratio;
  of: 'claims' | 'changes';
  sessions: number;
  pending: boolean;
}) {
  if (pending) return <Pending what="Inspection pending" />;
  if (sessions === 0)
    return (
      <span className="pair-rate is-none" data-kind="none">
        No inspected session
      </span>
    );
  const r = rateShow(ratio, { of, sessions });
  const noun = of === 'claims' ? 'testable' : 'changes';
  if (r.kind === 'none')
    return (
      <span className="pair-rate is-none" data-kind="none">
        {r.text}
      </span>
    );
  if (r.kind === 'few')
    return (
      <span className="pair-rate" data-kind="few">
        <span className="pair-rate__value is-none">{r.text}</span>
        <span className="pair-rate__counts">
          {r.counts} {noun}
        </span>
      </span>
    );
  const lo = ratio.ci_low ?? 0;
  const hi = ratio.ci_high ?? 0;
  return (
    <span
      className="pair-rate"
      data-kind="value"
      title={r.interval ? `Interval ${r.interval}, 95% bootstrap over sessions` : undefined}
    >
      <span className="pair-rate__line">
        <span className="pair-rate__counts">
          {r.counts} {noun}
        </span>
        <span className="pair-rate__value">{r.pct}</span>
      </span>
      {r.interval ? (
        <span className="pair-rate__range" aria-hidden="true">
          <span style={{ left: `${lo * 100}%`, right: `${(1 - hi) * 100}%` }} />
          <i style={{ left: `${(ratio.value ?? 0) * 100}%` }} />
        </span>
      ) : (
        <span className="pair-rate__counts">
          {sessions < 2 ? 'One session, no interval' : 'No spread across sessions'}
        </span>
      )}
      {r.interval ? <span className="visually-hidden">, interval {r.interval}</span> : null}
    </span>
  );
}

function Pending({ what = 'Pending' }: { what?: string }) {
  return (
    <span className="pending" data-testid="pending">
      <Hourglass aria-hidden="true" />
      {what}
    </span>
  );
}

export function GapCell({ pct }: { pct: number | null | undefined }) {
  if (!known(pct)) return <Pending />;
  const clamped = Math.max(0, Math.min(100, pct));
  return (
    <span className="gapcell">
      <span className={`gapcell__num${pct < 0 ? ' is-neg' : ''}`}>{pct.toFixed(1)}%</span>
      <span className="gapcell__bar" aria-hidden="true">
        <span style={{ clipPath: `inset(0 ${100 - clamped}% 0 0)` }} />
      </span>
    </span>
  );
}

/** Approximate label width at 13px: enough to keep labels from colliding. */
const LABEL_CH_PX = 7.2;
/** Space a label keeps from the next one in its lane. */
const LABEL_GAP_PX = 12;

/**
 * Lanes for the gap scale's labels. Every dot sits on the axis; only its label
 * moves up, joined to its dot by a stem at the label's near edge. Each label
 * takes the lowest lane where it overlaps no label in that lane, its stem
 * crosses no label below it, and it covers no stem that rises past it. Placed
 * from the right, so a cluster reads as a staircase. A label that would run
 * past the right end hangs to the left of its stem. Pure layout; positions
 * come from the server.
 */
export function gapLanes(
  items: { id: string; x: number; label: string }[],
  width: number,
): Map<string, { lane: number; flip: boolean }> {
  const out = new Map<string, { lane: number; flip: boolean }>();
  const placed: { x: number; from: number; to: number; lane: number }[] = [];
  const sized = items.map((it) => {
    const w = it.label.length * LABEL_CH_PX + 8;
    return { ...it, w, flip: it.x + w > width };
  });
  // Labels reading right go from the right end down; labels hanging left
  // (only near the right end) go last, from the left, above the stems they cover.
  const order = [
    ...sized.filter((s) => !s.flip).sort((a, b) => b.x - a.x || a.id.localeCompare(b.id)),
    ...sized.filter((s) => s.flip).sort((a, b) => a.x - b.x || a.id.localeCompare(b.id)),
  ];
  for (const it of order) {
    const { w, flip } = it;
    const from = (flip ? it.x - w : it.x) - LABEL_GAP_PX / 2;
    const to = (flip ? it.x : it.x + w) + LABEL_GAP_PX / 2;
    // Conflicts in a lane; the first lane with none wins. If no lane is
    // clean, a stem through a label is the lesser fault: labels never overlap.
    const conflicts = (lane: number) =>
      placed.reduce(
        (n, p) =>
          n +
          (p.lane === lane && p.from < to && from < p.to ? 100 : 0) +
          (p.lane < lane && p.from < it.x && it.x < p.to ? 1 : 0) +
          (p.lane > lane && from < p.x && p.x < to ? 1 : 0),
        0,
      );
    let lane = 0;
    let fewest = Infinity;
    for (let l = 0; l <= placed.length; l++) {
      const c = conflicts(l);
      if (c < fewest) {
        fewest = c;
        lane = l;
      }
      if (c === 0) break;
    }
    placed.push({ x: it.x, from, to, lane });
    out.set(it.id, { lane, flip });
  }
  return out;
}

/**
 * The scale's domain: always 0 to 100 and a little beyond, extended to whole
 * tens below zero so the negative end carries a tick of its own.
 */
export function gapDomain(pcts: number[]): { lo: number; hi: number } {
  const min = Math.min(0, ...pcts);
  const max = Math.max(100, ...pcts);
  return {
    lo: Math.min(-10, Math.floor((min - 2) / 10) * 10),
    hi: Math.max(105, Math.ceil((max + 2) / 5) * 5),
  };
}

/**
 * Entries placed between the random car (0%) and the unlimited optimizer
 * (100%), from the server's gap_closed_pct only; the browser computes no
 * benchmark metric. Entries whose gap is pending are left off. Height means
 * nothing here: every dot is on the one axis.
 */
export function GapScale({ rows, data }: { rows: StandingRow[]; data: Standings }) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const placed = rows.filter((r) => known(r.gap_closed_pct));
  if (placed.length === 0) {
    return (
      <p className="notice" data-testid="gap-scale-empty">
        <Info className="notice__glyph" aria-hidden="true" />
        <span className="notice__text">
          Gap closed needs scores for the random car and the unlimited optimizer
        </span>
      </p>
    );
  }
  const pcts = placed.map((r) => r.gap_closed_pct as number);
  const { lo, hi } = gapDomain(pcts);
  const frac = (p: number) => (p - lo) / (hi - lo);
  const pos = (p: number) => `${frac(p) * 100}%`;
  const lanes = gapLanes(
    placed.map((r) => ({
      id: r.entry.id,
      x: frac(r.gap_closed_pct as number) * width,
      label: r.entry.name,
    })),
    width,
  );
  const laneCount = Math.max(1, ...[...lanes.values()].map((l) => l.lane + 1));
  const ends: { kind: 'random' | 'optimizer_unlimited'; at: number }[] = [
    { kind: 'random', at: 0 },
    { kind: 'optimizer_unlimited', at: 100 },
  ];
  const ticks = [lo, 0, 50, 100];
  return (
    <section className="panel gapscale" data-testid="gap-scale" aria-label="Gap closed scale">
      <header className="panel__head">
        <h2 className="panel__title">Gap closed</h2>
      </header>
      <div
        className="gapscale__axis"
        ref={ref}
        style={{ ['--lanes' as string]: String(laneCount) }}
      >
        {ends.map((b) => {
          const mark = data.baselines[b.kind];
          return (
            <div
              key={b.kind}
              className={`gapscale__base gapscale__base--${b.kind}`}
              style={{ left: pos(b.at) }}
            >
              <span className="gapscale__base-label">
                <span>{BASELINE_LABEL[b.kind]}</span>
                <b>
                  {mark && known(mark.time_trial_score_s)
                    ? formatLapTime(mark.time_trial_score_s)
                    : 'Pending'}
                </b>
              </span>
            </div>
          );
        })}
        {placed.map((r) => {
          const lane = lanes.get(r.entry.id) ?? { lane: 0, flip: false };
          return (
            <Link
              key={r.entry.id}
              to={{ name: 'entry', id: r.entry.id }}
              className={`gapscale__mark${lane.flip ? ' is-flipped' : ''}`}
              data-testid="gap-dot"
              data-entry-id={r.entry.id}
              data-lane={lane.lane}
              style={{
                left: pos(r.gap_closed_pct as number),
                ...liveryVars(r.entry.design.cosmetic?.primary_color ?? NEUTRAL_LIVERY),
                ['--lane' as string]: String(lane.lane),
              }}
              title={`${r.entry.name}: ${(r.gap_closed_pct as number).toFixed(1)}% gap closed`}
            >
              <span className="gapscale__dot" aria-hidden="true" />
              <span className="gapscale__stem" aria-hidden="true" />
              <span className="gapscale__dot-label">{escapeUnsafe(r.entry.name)}</span>
            </Link>
          );
        })}
      </div>
      <div className="gapscale__ticks" aria-hidden="true">
        {ticks.map((t) => (
          <span key={t} style={{ left: pos(t) }}>
            {t}%
          </span>
        ))}
      </div>
    </section>
  );
}

function BaselineList({ data }: { data: Standings }) {
  return (
    <section className="section baselines" aria-labelledby="baselines-h" data-testid="baselines">
      <h2 id="baselines-h" className="section-title">
        Baselines
      </h2>
      <ul className="panel panel--flush baselines__strip">
        {(['reference', 'random', 'optimizer_20', 'optimizer_unlimited'] as const).map((kind) => {
          const b = data.baselines[kind];
          return (
            <li
              key={kind}
              data-testid="baseline-row"
              data-kind={kind}
              data-missing={b ? 'false' : 'true'}
            >
              <span className="baselines__name">{BASELINE_LABEL[kind]}</span>
              <span
                className={`baselines__score${b && known(b.time_trial_score_s) ? '' : ' is-none'}`}
              >
                {!b
                  ? 'Not loaded'
                  : known(b.time_trial_score_s)
                    ? formatLapTime(b.time_trial_score_s)
                    : 'Pending'}
              </span>
              <span className="facts">
                {b ? <span>{escapeUnsafe(b.name)}</span> : null}
                {kind === 'random' ? (
                  <span>
                    <b>0%</b> gap
                  </span>
                ) : kind === 'optimizer_unlimited' ? (
                  <span>
                    <b>100%</b> gap
                  </span>
                ) : null}
              </span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
