import { CaretDown, CaretUp, Info } from '@phosphor-icons/react';
import { useMemo, useState } from 'react';
import { CarSvg } from '../components/CarSvg';
import { AgentBadge, BASELINE_LABEL, EmptyState, ErrorState, LoadingBlock } from '../components/ui';
import { useLiveEvents, useResource } from '../data/hooks';
import type { BaselineMark, StandingRow, Standings } from '../data/types';
import { formatLapTime } from '../lib/format';
import { Link } from '../lib/router';

type SortKey = 'score' | 'gap' | 'rating' | 'races' | 'name';

const SORTS: Record<SortKey, (a: StandingRow, b: StandingRow) => number> = {
  score: (a, b) => (a.time_trial_score_s ?? Infinity) - (b.time_trial_score_s ?? Infinity),
  gap: (a, b) => (b.gap_closed_pct ?? -Infinity) - (a.gap_closed_pct ?? -Infinity),
  rating: (a, b) => (b.race_rating ?? -Infinity) - (a.race_rating ?? -Infinity),
  races: (a, b) => b.races - a.races,
  name: (a, b) => a.entry.name.localeCompare(b.entry.name),
};

/** Sort standings rows; unscored rows always sink to the bottom. Exported for tests. */
export function sortStandings(
  rows: StandingRow[],
  key: SortKey,
  dir: 'asc' | 'desc',
): StandingRow[] {
  const base = [...rows].sort(SORTS[key]);
  return dir === 'asc' ? base : base.reverse();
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

function StandingsBody({ data }: { data: Standings }) {
  const [sort, setSort] = useState<{ key: SortKey; dir: 'asc' | 'desc' }>({
    key: 'score',
    dir: 'asc',
  });
  const rows = useMemo(() => sortStandings(data.rows, sort.key, sort.dir), [data.rows, sort]);
  const byScore = useMemo(() => sortStandings(data.rows, 'score', 'asc'), [data.rows]);
  const rank = new Map(
    byScore.map((r, i) => [r.entry.id, r.time_trial_score_s !== undefined ? i + 1 : undefined]),
  );

  if (data.rows.length === 0) {
    return (
      <EmptyState
        title="No scored entries yet"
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
    );
  }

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
      {data.sample || data.note ? (
        <p className="notice notice--info" data-testid="standings-note">
          <Info weight="fill" aria-hidden="true" /> {data.note ?? 'Sample data.'} Protocol:{' '}
          {data.protocol}.
        </p>
      ) : null}
      <GapScale rows={byScore} baselines={data.baselines} />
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
                className={r.entry.kind === 'baseline' ? 'is-baseline' : ''}
              >
                <td className="num rank">{rank.get(r.entry.id) ?? ''}</td>
                <td>
                  <Link to={{ name: 'entry', id: r.entry.id }} className="standings-car">
                    <CarSvg design={r.entry.design} span={5.6} className="standings-car__svg" />
                    <span className="standings-car__text">
                      <span className="standings-car__name">{r.entry.name}</span>
                      {r.entry.kind === 'baseline' && r.entry.baseline ? (
                        <span className="tag tag--baseline">
                          Baseline: {BASELINE_LABEL[r.entry.baseline]}
                        </span>
                      ) : (
                        <AgentBadge agent={r.entry.agent} compact />
                      )}
                    </span>
                  </Link>
                </td>
                <td className="num score">
                  {r.time_trial_score_s !== undefined
                    ? formatLapTime(r.time_trial_score_s)
                    : 'Not scored'}
                  {r.tracks_scored !== undefined ? (
                    <span className="muted score__tracks">
                      {r.tracks_scored} {r.tracks_scored === 1 ? 'track' : 'tracks'}
                    </span>
                  ) : null}
                </td>
                <td className="num">
                  <GapCell pct={r.gap_closed_pct} />
                </td>
                <td className="num">
                  {r.race_rating !== undefined ? Math.round(r.race_rating) : 'Unrated'}
                </td>
                <td className="num">{r.races}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <BaselineList baselines={data.baselines} />
    </>
  );
}

function GapCell({ pct }: { pct: number | undefined }) {
  if (pct === undefined) return <span className="muted">n/a</span>;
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

/** Every scored entry placed between the random car and the unlimited optimizer. */
function GapScale({ rows, baselines }: { rows: StandingRow[]; baselines: BaselineMark[] }) {
  const random = baselines.find((b) => b.kind === 'random')?.time_trial_score_s;
  const best = baselines.find((b) => b.kind === 'optimizer_unlimited')?.time_trial_score_s;
  if (random === undefined || best === undefined || random === best) {
    return (
      <p className="notice notice--info">
        <Info weight="fill" aria-hidden="true" /> Gap closed needs the random car and the unlimited
        optimizer baselines in the standings.
      </p>
    );
  }
  const toPct = (s: number) => ((random - s) / (random - best)) * 100;
  const scored = rows.filter(
    (r) => r.time_trial_score_s !== undefined && r.entry.kind !== 'baseline',
  );
  const lo = Math.min(-10, ...scored.map((r) => toPct(r.time_trial_score_s ?? random)));
  const hi = Math.max(105, ...scored.map((r) => toPct(r.time_trial_score_s ?? random)));
  const pos = (p: number) => `${((p - lo) / (hi - lo)) * 100}%`;
  return (
    <section className="gapscale" data-testid="gap-scale" aria-label="Gap closed scale">
      <div className="gapscale__axis">
        <div
          className="gapscale__band"
          style={{ left: pos(0), width: `calc(${pos(100)} - ${pos(0)})` }}
        />
        {baselines
          .filter((b) => b.time_trial_score_s !== undefined)
          .map((b) => (
            <div
              key={b.kind}
              className={`gapscale__base gapscale__base--${b.kind}`}
              style={{ left: pos(toPct(b.time_trial_score_s ?? random)) }}
            >
              <span className="gapscale__base-label">
                {b.label}
                <small>{formatLapTime(b.time_trial_score_s)}</small>
              </span>
            </div>
          ))}
        {scored.map((r, i) => (
          <Link
            key={r.entry.id}
            to={{ name: 'entry', id: r.entry.id }}
            className="gapscale__dot"
            style={{
              left: pos(toPct(r.time_trial_score_s ?? random)),
              ['--car' as string]: r.entry.design.cosmetic?.primary_color ?? '#aaa',
              ['--lane' as string]: String(i % 4),
            }}
            title={`${r.entry.name}: ${formatLapTime(r.time_trial_score_s)}, ${r.gap_closed_pct?.toFixed(1) ?? 'n/a'}% gap closed`}
          >
            <span className="gapscale__dot-label">{r.entry.name}</span>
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

function BaselineList({ baselines }: { baselines: BaselineMark[] }) {
  return (
    <section className="baselines" aria-labelledby="baselines-h" data-testid="baselines">
      <h2 id="baselines-h" className="section-title">
        Baselines
      </h2>
      <ul>
        {(['reference', 'random', 'optimizer_20', 'optimizer_unlimited'] as const).map((kind) => {
          const b = baselines.find((x) => x.kind === kind);
          return (
            <li key={kind} data-testid="baseline-row" data-kind={kind}>
              <span className="baselines__name">{b?.label ?? BASELINE_LABEL[kind]}</span>
              <span className="baselines__score">
                {b?.time_trial_score_s !== undefined
                  ? formatLapTime(b.time_trial_score_s)
                  : 'Not in the standings'}
              </span>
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
