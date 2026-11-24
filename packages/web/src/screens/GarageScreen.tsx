import { escapeUnsafe } from '@paddock/shared';
import {
  Archive,
  ArrowCounterClockwise,
  CheckCircle,
  DownloadSimple,
  FlagCheckered,
  Garage,
  Plus,
  Trash,
  UploadSimple,
  WarningOctagon,
  X,
} from '@phosphor-icons/react';
import { useEffect, useRef, useState } from 'react';
import { CarSvg } from '../components/CarSvg';
import {
  AgentBadge,
  ArchivedMark,
  BaselineTag,
  BenchmarkMark,
  EmptyState,
  ErrorState,
  LoadingBlock,
} from '../components/ui';
import { ConnectBlock } from '../components/ConnectBlock';
import { useData, useLiveEvents, useResource } from '../data/hooks';
import {
  bestLapOn,
  DataError,
  known,
  type EntrySummary,
  type GauntletJob,
  type TrackSummary,
} from '../data/types';
import { pollUntil, shouldStillNavigate, useLifetime } from '../lib/lifetime';
import { designHeadline } from '../lib/design';
import { formatLapTime } from '../lib/format';
import { Link, navigate } from '../lib/router';
import { NEUTRAL_LIVERY } from '../lib/palette';

export function GarageScreen() {
  const ds = useData();
  const [showArchived, setShowArchived] = useState(false);
  const entries = useResource((d) => d.listEntries({ archived: showArchived }), [showArchived]);
  const tracks = useResource((d) => d.listTracks(), []);
  const [selected, setSelected] = useState<string[]>([]);
  const [showConnect, setShowConnect] = useState(false);
  const [notice, setNotice] = useState<{ kind: 'error' | 'ok'; text: string } | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  useLiveEvents((e) => {
    // A changed summary (stats after a race, gauntlet, or time trial) updates its one card.
    if (e.type === 'entry_updated') {
      const next = e.entry;
      entries.mutate((list) =>
        list.flatMap((s) =>
          s.id !== next.id ? [s] : next.archived && !showArchived ? [] : [next],
        ),
      );
      return;
    }
    // Cards arriving or leaving change the list itself.
    if (
      e.type === 'entry_submitted' ||
      e.type === 'entry_imported' ||
      e.type === 'entry_removed' ||
      e.type === 'entry_archived'
    )
      entries.reload();
  });

  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(null), 6000);
    return () => clearTimeout(t);
  }, [notice]);

  const list = entries.status === 'ok' ? entries.data : [];
  const toggle = (id: string) =>
    setSelected((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));

  const onImport = async (file: File) => {
    try {
      const text = await file.text();
      let json: unknown;
      try {
        json = JSON.parse(text);
      } catch {
        throw new DataError(`${file.name} is not valid JSON.`);
      }
      const added = await ds.importEntry(json);
      setNotice({
        kind: 'ok',
        text: added.created
          ? `Imported ${added.entry.name}.`
          : `${added.entry.name} was already in the garage.`,
      });
      entries.reload();
    } catch (e) {
      setNotice({ kind: 'error', text: e instanceof Error ? e.message : String(e) });
    }
  };

  const onExport = async (entry: EntrySummary) => {
    try {
      const data = await ds.exportEntry(entry.id);
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${entry.id}.paddock-entry.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (e) {
      setNotice({ kind: 'error', text: e instanceof Error ? e.message : String(e) });
    }
  };

  return (
    <div className="page garage" data-testid="screen-garage">
      <header className="page-head">
        <h1>Garage</h1>
        <div className="page-head__actions">
          <label className="switch">
            <input
              type="checkbox"
              checked={showArchived}
              onChange={(e) => setShowArchived(e.currentTarget.checked)}
              data-testid="show-archived"
            />
            <span>Show archived</span>
          </label>
          <button
            type="button"
            className="btn"
            onClick={() => fileRef.current?.click()}
            data-testid="import-entry"
          >
            <UploadSimple aria-hidden="true" /> Import
          </button>
          <input
            ref={fileRef}
            type="file"
            accept="application/json,.json"
            hidden
            data-testid="import-file"
            onChange={(e) => {
              const f = e.currentTarget.files?.[0];
              if (f) void onImport(f);
              e.currentTarget.value = '';
            }}
          />
          <button
            type="button"
            className="btn"
            onClick={() => setShowConnect((v) => !v)}
            aria-expanded={showConnect}
            data-testid="add-entry"
          >
            <Plus aria-hidden="true" /> Add a car
          </button>
        </div>
      </header>

      {showConnect ? (
        <section className="panel add-panel" data-testid="add-panel" aria-label="Add a car">
          <header className="panel__head">
            <h2 className="panel__title">Connect an agent</h2>
            <button
              type="button"
              className="icon-btn icon-btn--ghost"
              onClick={() => setShowConnect(false)}
              aria-label="Close"
              title="Close"
            >
              <X aria-hidden="true" />
            </button>
          </header>
          <ConnectBlock />
        </section>
      ) : null}

      {notice ? (
        <div
          className={`notice notice--${notice.kind}`}
          role={notice.kind === 'error' ? 'alert' : 'status'}
          data-testid="garage-notice"
        >
          {notice.kind === 'error' ? (
            <WarningOctagon className="notice__glyph notice__glyph--danger" aria-hidden="true" />
          ) : (
            <CheckCircle className="notice__glyph" aria-hidden="true" />
          )}
          <span className="notice__text">{notice.text}</span>
          <button
            type="button"
            className="icon-btn icon-btn--ghost icon-btn--sm"
            onClick={() => setNotice(null)}
            aria-label="Dismiss"
            title="Dismiss"
          >
            <X aria-hidden="true" />
          </button>
        </div>
      ) : null}

      {entries.status === 'loading' ? (
        <LoadingBlock label="Loading the garage" rows={2} columns={4} height={392} shape="cards" />
      ) : null}
      {entries.status === 'error' ? (
        <ErrorState error={entries.error} onRetry={entries.reload} title="Garage did not load" />
      ) : null}
      {entries.status === 'ok' && list.length === 0 ? (
        <EmptyState
          icon={Garage}
          title="The garage is empty"
          action={
            <button type="button" className="btn btn--primary" onClick={() => setShowConnect(true)}>
              <Plus aria-hidden="true" /> Add a car
            </button>
          }
        />
      ) : null}

      {entries.status === 'ok' && list.length > 0 ? (
        <ul className="garage__grid" data-testid="garage-grid">
          {list.map((entry) => (
            <GarageCard
              key={entry.id}
              entry={entry}
              selected={selected.includes(entry.id)}
              onToggle={() => toggle(entry.id)}
              onExport={() => void onExport(entry)}
              onChanged={(text) => {
                setSelected((s) => s.filter((x) => x !== entry.id));
                if (text) setNotice({ kind: 'ok', text });
                entries.reload();
              }}
              onError={(text) => setNotice({ kind: 'error', text })}
            />
          ))}
        </ul>
      ) : null}

      {entries.status === 'ok' && list.length > 0 ? (
        <RaceBuilder
          entries={list}
          selected={selected}
          setSelected={setSelected}
          tracks={tracks.status === 'ok' ? tracks.data : []}
        />
      ) : null}
    </div>
  );
}

function GarageCard({
  entry,
  selected,
  onToggle,
  onExport,
  onChanged,
  onError,
}: {
  entry: EntrySummary;
  selected: boolean;
  onToggle: () => void;
  onExport: () => void;
  onChanged: (text?: string) => void;
  onError: (text: string) => void;
}) {
  const ds = useData();
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [busy, setBusy] = useState(false);
  const [gauntlet, setGauntlet] = useState<Pick<
    GauntletJob,
    'status' | 'done' | 'total' | 'error' | 'summary'
  > | null>(null);
  const lifetime = useLifetime();
  const color = entry.design.cosmetic?.primary_color ?? NEUTRAL_LIVERY;
  const best = bestLapOn(entry.stats);

  // The job keeps running on the server if this card goes away; only the
  // polling stops (and no state is set on an unmounted card).
  const runGauntlet = async () => {
    try {
      setGauntlet({ status: 'queued', done: 0, total: 0 });
      const { job_id } = await ds.startGauntlet(entry.id);
      if (lifetime.aborted) return;
      await pollUntil(
        () => ds.gauntletStatus(job_id),
        (s) => s.status === 'done' || s.status === 'failed',
        setGauntlet,
        { signal: lifetime, intervalMs: 400 },
      );
    } catch (e) {
      if (lifetime.aborted) return;
      setGauntlet(null);
      onError(e instanceof Error ? e.message : String(e));
    }
  };

  const act = async (fn: () => Promise<unknown>, text: string) => {
    setBusy(true);
    try {
      await fn();
      onChanged(text);
    } catch (e) {
      onError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <li
      className={`car-card${selected ? ' is-selected' : ''}${entry.archived ? ' is-archived' : ''}`}
      data-testid="garage-card"
      data-entry-id={entry.id}
      style={{ ['--car' as string]: color }}
    >
      <div className="car-card__bay">
        <CarSvg design={entry.design} span={5.4} className="car-card__car" />
        <label className="car-card__pick">
          <input
            type="checkbox"
            checked={selected}
            onChange={onToggle}
            data-testid="garage-card-select"
            aria-label={`Pick ${entry.name} for a race`}
          />
          <span>{selected ? 'Picked' : 'Pick'}</span>
        </label>
      </div>
      <div className="car-card__body">
        <Link
          to={{ name: 'entry', id: entry.id }}
          className="car-card__name"
          data-testid="garage-card-link"
        >
          {escapeUnsafe(entry.name)}
        </Link>
        <div className="ident-line">
          {entry.kind === 'baseline' && entry.baseline ? (
            <BaselineTag kind={entry.baseline} />
          ) : (
            <AgentBadge agent={entry.agent} compact />
          )}
        </div>
        <div className="ident-line">
          <BenchmarkMark entry={entry} />
          {entry.archived ? <ArchivedMark /> : null}
        </div>
        <dl className="figures">
          <div>
            <dt>Best lap</dt>
            <dd className={best ? undefined : 'is-none'}>
              {best ? formatLapTime(best.best_lap_s) : 'None yet'}
            </dd>
          </div>
          <div>
            <dt>Rating</dt>
            <dd className={known(entry.stats.race_rating) ? undefined : 'is-none'}>
              {known(entry.stats.race_rating) ? Math.round(entry.stats.race_rating) : 'Unrated'}
            </dd>
          </div>
          <div>
            <dt>Test runs</dt>
            <dd>{entry.stats.test_runs_used ?? 0}</dd>
          </div>
        </dl>
        <ul className="car-card__traits" aria-label="Key design choices">
          {designHeadline(entry.design).map((t) => (
            <li key={t}>{t}</li>
          ))}
        </ul>
        {gauntlet ? (
          <div className="gauntlet" data-testid="gauntlet-progress" role="status">
            <div className="gauntlet__head">
              <span className="gauntlet__text">
                {gauntlet.status === 'done'
                  ? 'Gauntlet done'
                  : gauntlet.status === 'failed'
                    ? 'Gauntlet failed'
                    : gauntlet.total
                      ? 'Gauntlet'
                      : 'Starting gauntlet'}
              </span>
              {gauntlet.total ? (
                <span className="gauntlet__count">
                  {gauntlet.done}/{gauntlet.total} races
                </span>
              ) : null}
            </div>
            <div className="meter" aria-hidden="true">
              <div
                className="meter__fill"
                style={{
                  clipPath: `inset(0 ${100 - (gauntlet.total ? (gauntlet.done / gauntlet.total) * 100 : 0)}% 0 0)`,
                }}
              />
            </div>
            {gauntlet.summary ? (
              <p className="facts gauntlet__summary">
                <span>
                  <b>{gauntlet.summary.wins}</b> wins
                </span>
                <span>
                  <b>{gauntlet.summary.races}</b> races
                </span>
                <span>
                  Average <b>P{gauntlet.summary.average_position.toFixed(1)}</b>
                </span>
                {known(gauntlet.summary.race_rating) ? (
                  <span>
                    Rating <b>{Math.round(gauntlet.summary.race_rating)}</b>
                  </span>
                ) : null}
              </p>
            ) : null}
            {gauntlet.error ? <p className="gauntlet__error">{gauntlet.error}</p> : null}
          </div>
        ) : null}
      </div>
      <footer className="car-card__actions">
        {confirmRemove ? (
          <>
            <span className="car-card__confirm">Remove for good?</span>
            <button
              type="button"
              className="btn btn--sm btn--danger"
              disabled={busy}
              onClick={() => void act(() => ds.removeEntry(entry.id), `Removed ${entry.name}.`)}
              data-testid="confirm-remove"
            >
              Remove
            </button>
            <button
              type="button"
              className="btn btn--sm btn--ghost"
              onClick={() => setConfirmRemove(false)}
            >
              Keep
            </button>
          </>
        ) : (
          <>
            <button
              type="button"
              className="btn btn--sm"
              onClick={() => void runGauntlet()}
              disabled={
                gauntlet?.status === 'running' || gauntlet?.status === 'queued' || entry.archived
              }
              data-testid="gauntlet-button"
              title="Race this car against the whole garage on every track"
            >
              <FlagCheckered aria-hidden="true" /> Gauntlet
            </button>
            <span className="car-card__spacer" />
            <button
              type="button"
              className="icon-btn icon-btn--ghost icon-btn--sm"
              onClick={onExport}
              aria-label={`Export ${entry.name}`}
              title="Export"
              data-testid="export-entry"
            >
              <DownloadSimple aria-hidden="true" />
            </button>
            <button
              type="button"
              className="icon-btn icon-btn--ghost icon-btn--sm"
              disabled={busy}
              onClick={() =>
                void act(
                  () => ds.archiveEntry(entry.id, !entry.archived),
                  entry.archived
                    ? `${entry.name} is back in the garage.`
                    : `Archived ${entry.name}.`,
                )
              }
              aria-label={entry.archived ? `Unarchive ${entry.name}` : `Archive ${entry.name}`}
              title={entry.archived ? 'Unarchive' : 'Archive'}
              data-testid="archive-entry"
            >
              {entry.archived ? (
                <ArrowCounterClockwise aria-hidden="true" />
              ) : (
                <Archive aria-hidden="true" />
              )}
            </button>
            <button
              type="button"
              className="icon-btn icon-btn--ghost icon-btn--sm icon-btn--danger"
              onClick={() => setConfirmRemove(true)}
              aria-label={`Remove ${entry.name}`}
              title="Remove"
              data-testid="remove-entry"
            >
              <Trash aria-hidden="true" />
            </button>
          </>
        )}
      </footer>
    </li>
  );
}

function RaceBuilder({
  entries,
  selected,
  setSelected,
  tracks,
}: {
  entries: EntrySummary[];
  selected: string[];
  setSelected: (ids: string[]) => void;
  tracks: TrackSummary[];
}) {
  const ds = useData();
  const [trackId, setTrackId] = useState('');
  const [laps, setLaps] = useState(3);
  const [error, setError] = useState<{ title: string; detail: string } | null>(null);
  const [starting, setStarting] = useState(false);
  const lifetime = useLifetime();
  const track = tracks.find((t) => t.id === trackId) ?? tracks[0];
  const active = entries.filter((e) => !e.archived);
  const canStart = selected.length >= 2 && !!track && laps >= 1 && laps <= 50 && !starting;

  const start = async () => {
    if (!track) return;
    setStarting(true);
    setError(null);
    const startedAt = window.location.hash;
    try {
      const { race } = await ds.startRace({ entry_ids: selected, track_id: track.id, laps });
      // A slow race must not pull the user back here if they have moved on.
      if (shouldStillNavigate(lifetime, startedAt, window.location.hash))
        navigate({ name: 'race', id: race.id });
    } catch (e) {
      if (!lifetime.aborted) setError(raceErrorText(e));
    } finally {
      if (!lifetime.aborted) setStarting(false);
    }
  };

  return (
    <section
      className={`race-builder${selected.length ? ' is-active' : ''}`}
      data-testid="race-builder"
      aria-label="Start a race"
    >
      <div className="race-builder__picked">
        <span className="race-builder__count">
          {selected.length === 0 ? (
            'Pick 2 or more cars'
          ) : (
            <>
              <b>{selected.length}</b> {selected.length === 1 ? 'car' : 'cars'} picked
            </>
          )}
        </span>
        <span className="race-builder__swatches" aria-hidden="true">
          {selected.map((id) => {
            const e = entries.find((x) => x.id === id);
            return (
              <span
                key={id}
                className="livery"
                style={{ background: e?.design.cosmetic?.primary_color ?? NEUTRAL_LIVERY }}
              />
            );
          })}
        </span>
        <button
          type="button"
          className="btn btn--sm btn--ghost"
          onClick={() =>
            setSelected(selected.length === active.length ? [] : active.map((e) => e.id))
          }
          data-testid="select-all"
        >
          {selected.length === active.length ? 'Clear' : 'Pick all'}
        </button>
      </div>
      <label className="field">
        <span className="field__label">Track</span>
        <select
          className="select"
          value={track?.id ?? ''}
          onChange={(e) => setTrackId(e.currentTarget.value)}
          data-testid="race-track"
        >
          {tracks.map((t) => (
            <option key={t.id} value={t.id}>
              {t.name} ({Math.round(t.length_m)} m)
            </option>
          ))}
        </select>
      </label>
      <label className="field field--laps">
        <span className="field__label">Laps</span>
        <input
          className="input"
          type="number"
          min={1}
          max={50}
          value={laps}
          onChange={(e) => setLaps(Math.max(1, Math.min(50, Number(e.currentTarget.value) || 1)))}
          data-testid="race-laps"
        />
      </label>
      <button
        type="button"
        className="btn btn--primary btn--lg"
        disabled={!canStart}
        onClick={() => void start()}
        data-testid="start-race"
      >
        <FlagCheckered aria-hidden="true" /> {starting ? 'Starting' : 'Start race'}
      </button>
      {error ? (
        <div className="race-builder__error" role="alert" data-testid="race-error">
          <WarningOctagon className="race-builder__error-glyph" aria-hidden="true" />
          <strong>{error.title}</strong>
          <span>{error.detail}</span>
        </div>
      ) : selected.length === 1 ? (
        <p className="race-builder__hint">Pick one more car</p>
      ) : ds.kind === 'fixtures' && selected.length > 0 && selected.length < active.length ? (
        <p className="race-builder__hint">Fixture data holds one race, with every car: pick all</p>
      ) : null}
    </section>
  );
}

/**
 * What the race builder says when a race does not start. A simulator without
 * races yet (`not_implemented`, which the server may pass on as `sim_error`)
 * is not a failure of this race, so it says so plainly.
 */
export function raceErrorText(e: unknown): { title: string; detail: string } {
  const message = e instanceof Error ? e.message : String(e);
  const code = e instanceof DataError ? e.code : undefined;
  if (code === 'not_implemented' || /not implemented/i.test(message)) {
    return { title: 'Races are not available yet', detail: message };
  }
  return { title: 'Race did not start', detail: message };
}
