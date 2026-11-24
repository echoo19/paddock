import { escapeUnsafe } from '@paddock/shared';
import { CaretDown, CaretUp, Hourglass, Info, WarningCircle } from '@phosphor-icons/react';
import { useMemo, useState } from 'react';
import { CarSvg } from '../components/CarSvg';
import {
  AgentBadge,
  BASELINE_LABEL,
  BenchmarkMark,
  EmptyState,
  ErrorState,
  LoadingBlock,
} from '../components/ui';
import { useData, useLiveEvents, useResource } from '../data/hooks';
import { known, type StandingRow, type Standings } from '../data/types';
import { formatLapTime } from '../lib/format';
import { Link } from '../lib/router';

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
  const res = useResource((d) => d.standings(), []);
  useLiveEvents((e) => {
    if (e.type === 'standings_changed') res.reload();
  });
  return (
    <div className="page standings" data-testid="screen-standings">
      <header className="page-head">
        <div>
          <h1>Standings</h1>
          <p>
            The time-trial score is the primary ranking: total time across the protocol's tracks
            with no other cars on track. Gap closed places a score between the random car (0%) and
            the unlimited optimizer (100%).
          </p>
        </div>
      </header>
      {res.status === 'loading' ? (
        <LoadingBlock label="Loading standings" rows={2} height={160} />
      ) : null}
      {res.status === 'error' ? (
        <ErrorState error={res.error} onRetry={res.reload} title="Standings could not be loaded" />
      ) : null}
      {res.status === 'ok' ? <StandingsBody data={res.data} /> : null}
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
              <CaretUp weight="bold" />
            ) : (
              <CaretDown weight="bold" />
            )
          ) : null}
        </button>
      </th>
    );
  };

  return (
    <>
      {ds.kind === 'fixtures' ? (
        <p className="notice notice--info" data-testid="standings-note">
          <Info weight="fill" aria-hidden="true" /> Fixture data: one track and one race, scored
          with the stub simulator; the random and optimizer baselines are fixture stand-ins. Start
          the Paddock server for real standings.
        </p>
      ) : null}
      {incomplete ? (
        <p className="notice notice--warn" role="status" data-testid="standings-incomplete">
          <WarningCircle weight="fill" aria-hidden="true" /> The protocol track set is incomplete,
          so no time-trial score or gap closed is published.
          {data.protocol.error ? ` ${data.protocol.error}` : ''}
        </p>
      ) : null}
      {data.pending > 0 ? (
        <p className="notice notice--info" role="status" data-testid="standings-pending">
          <Hourglass weight="fill" aria-hidden="true" /> {data.pending}{' '}
          {data.pending === 1 ? 'time trial is' : 'time trials are'} still running. Scores fill in
          when they finish.
        </p>
      ) : null}
      {data.rows.length === 0 ? (
        <EmptyState
          title="No entries yet"
          action={
            <Link to={{ name: 'garage' }} className="btn">
              Open the garage
            </Link>
          }
        >
          <p>
            Entries get a time-trial score when they are submitted, and a race rating once they have
            raced.
          </p>
        </EmptyState>
      ) : (
        <>
          <GapScale rows={data.rows} data={data} />
          <div className="table-wrap">
            <table className="standings-table" data-testid="standings-table">
              <thead>
                <tr>
                  <th scope="col" className="num">
                    #
                  </th>
                  {header('name', 'Car', false)}
                  {header('score', 'Time-trial score')}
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
                    className={r.entry.kind === 'baseline' ? 'is-baseline' : ''}
                  >
                    <td className="num rank" data-testid="standings-rank">
                      {ranks.get(r.entry.id) ?? ''}
                    </td>
                    <td>
                      <Link to={{ name: 'entry', id: r.entry.id }} className="standings-car">
                        <CarSvg design={r.entry.design} span={5.6} className="standings-car__svg" />
                        <span className="standings-car__text">
                          <span className="standings-car__name">{escapeUnsafe(r.entry.name)}</span>
                          <span className="standings-car__tags">
                            {r.entry.kind === 'baseline' && r.entry.baseline ? (
                              <span className="tag tag--baseline">
                                Baseline: {BASELINE_LABEL[r.entry.baseline]}
                              </span>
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
                        formatLapTime(r.time_trial_score_s)
                      ) : (
                        <Pending what={incomplete ? 'Not published' : 'Pending'} />
                      )}
                      {r.tracks.length > 0 ? (
                        <span className="muted score__tracks">
                          {r.tracks.length} {r.tracks.length === 1 ? 'track' : 'tracks'}
                        </span>
                      ) : null}
                    </td>
                    <td className="num">
                      <GapCell pct={r.gap_closed_pct} />
                    </td>
                    <td className="num" data-testid="standings-rating">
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
    </>
  );
}

function Pending({ what = 'Pending' }: { what?: string }) {
  return (
    <span className="pending" data-testid="pending">
      <Hourglass weight="bold" aria-hidden="true" />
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
        <span style={{ width: `${clamped}%` }} />
      </span>
    </span>
  );
}

/**
 * Entries placed between the random car (0%) and the unlimited optimizer
 * (100%), from the server's gap_closed_pct only; the browser computes no
 * benchmark metric. Entries whose gap is pending are left off.
 */
export function GapScale({ rows, data }: { rows: StandingRow[]; data: Standings }) {
  const placed = rows.filter((r) => known(r.gap_closed_pct));
  if (placed.length === 0) {
    return (
      <p className="notice notice--info" data-testid="gap-scale-empty">
        <Info weight="fill" aria-hidden="true" /> Gap closed appears once the random car and the
        unlimited optimizer baselines have scores.
      </p>
    );
  }
  const pcts = placed.map((r) => r.gap_closed_pct as number);
  const lo = Math.min(-10, ...pcts);
  const hi = Math.max(105, ...pcts);
  const pos = (p: number) => `${((p - lo) / (hi - lo)) * 100}%`;
  const ends: { kind: 'random' | 'optimizer_unlimited'; at: number }[] = [
    { kind: 'random', at: 0 },
    { kind: 'optimizer_unlimited', at: 100 },
  ];
  return (
    <section className="gapscale" data-testid="gap-scale" aria-label="Gap closed scale">
      <div className="gapscale__axis">
        <div
          className="gapscale__band"
          style={{ left: pos(0), width: `calc(${pos(100)} - ${pos(0)})` }}
        />
        {ends.map((b) => {
          const mark = data.baselines[b.kind];
          return (
            <div
              key={b.kind}
              className={`gapscale__base gapscale__base--${b.kind}`}
              style={{ left: pos(b.at) }}
            >
              <span className="gapscale__base-label">
                {BASELINE_LABEL[b.kind]}
                <small>
                  {mark && known(mark.time_trial_score_s)
                    ? formatLapTime(mark.time_trial_score_s)
                    : 'Pending'}
                </small>
              </span>
            </div>
          );
        })}
        {placed.map((r, i) => (
          <Link
            key={r.entry.id}
            to={{ name: 'entry', id: r.entry.id }}
            className="gapscale__dot"
            data-testid="gap-dot"
            data-entry-id={r.entry.id}
            style={{
              left: pos(r.gap_closed_pct as number),
              ['--car' as string]: r.entry.design.cosmetic?.primary_color ?? '#aaa',
              ['--lane' as string]: String(i % 4),
            }}
            title={`${r.entry.name}: ${(r.gap_closed_pct as number).toFixed(1)}% gap closed`}
          >
            <span className="gapscale__dot-label">{escapeUnsafe(r.entry.name)}</span>
          </Link>
        ))}
      </div>
      <div className="gapscale__ticks" aria-hidden="true">
        <span style={{ left: pos(0) }}>0%</span>
        <span style={{ left: pos(50) }}>50%</span>
        <span style={{ left: pos(100) }}>100%</span>
      </div>
    </section>
  );
}

function BaselineList({ data }: { data: Standings }) {
  return (
    <section className="baselines" aria-labelledby="baselines-h" data-testid="baselines">
      <h2 id="baselines-h" className="section-title">
        Baselines
      </h2>
      <ul>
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
              <span className="baselines__score">
                {!b
                  ? 'Not loaded'
                  : known(b.time_trial_score_s)
                    ? formatLapTime(b.time_trial_score_s)
                    : 'Pending'}
              </span>
              {b ? <span className="baselines__entry muted">{b.name}</span> : null}
              <span className="baselines__what muted">
                {kind === 'reference'
                  ? 'A sensible hand-tuned design.'
                  : kind === 'random'
                    ? 'The average of random valid designs. 0% gap closed.'
                    : kind === 'optimizer_20'
                      ? 'Evolutionary search limited to the same 20 test runs an agent gets.'
                      : 'The same search run to convergence. 100% gap closed.'}
              </span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
