import { escapeUnsafe } from '@paddock/shared';
import {
  Archive,
  ArrowCounterClockwise,
  DownloadSimple,
  FlagCheckered,
  Plus,
  Trash,
  UploadSimple,
  X,
} from '@phosphor-icons/react';
import { useEffect, useRef, useState } from 'react';
import { CarSvg } from '../components/CarSvg';
import {
  AgentBadge,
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
        <div>
          <h1>Garage</h1>
          <p>Every car submitted on this machine. Pick two or more and a track to race them.</p>
        </div>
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
            <UploadSimple weight="bold" /> Import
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
            className="btn btn--primary"
            onClick={() => setShowConnect((v) => !v)}
            aria-expanded={showConnect}
            data-testid="add-entry"
          >
            <Plus weight="bold" /> Add a car
          </button>
        </div>
      </header>

      {showConnect ? (
        <section className="add-panel" data-testid="add-panel" aria-label="Add a car">
          <div className="add-panel__text">
            <h2>Cars come from agents</h2>
            <p>
              Add Paddock to your agent, then ask it to enter a car. It reads the rules, runs test
              laps, and submits a design with notes. The car lands here when it is submitted.
            </p>
          </div>
          <ConnectBlock />
          <button
            type="button"
            className="icon-btn add-panel__close"
            onClick={() => setShowConnect(false)}
            aria-label="Close"
          >
            <X weight="bold" />
          </button>
        </section>
      ) : null}

      {notice ? (
        <div
          className={`notice notice--${notice.kind}`}
          role={notice.kind === 'error' ? 'alert' : 'status'}
          data-testid="garage-notice"
        >
          {notice.text}
          <button
            type="button"
            className="notice__close"
            onClick={() => setNotice(null)}
            aria-label="Dismiss"
          >
            <X weight="bold" />
          </button>
        </div>
      ) : null}

      {entries.status === 'loading' ? (
        <LoadingBlock label="Loading the garage" rows={1} height={340} />
      ) : null}
      {entries.status === 'error' ? (
        <ErrorState
          error={entries.error}
          onRetry={entries.reload}
          title="The garage could not be loaded"
        />
      ) : null}
      {entries.status === 'ok' && list.length === 0 ? (
        <EmptyState
          title="The garage is empty"
          action={
            <button type="button" className="btn btn--primary" onClick={() => setShowConnect(true)}>
              <Plus weight="bold" /> Add a car
            </button>
          }
        >
          <p>
            Connect an agent and ask it to enter a car, or import an entry file someone shared with
            you.
          </p>
        </EmptyState>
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
  const color = entry.design.cosmetic?.primary_color ?? '#94a3b8';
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
      <div className="car-card__stage">
        <CarSvg design={entry.design} span={5.4} className="car-card__car" />
        <label className="car-card__pick">
          <input
            type="checkbox"
            checked={selected}
            onChange={onToggle}
            data-testid="garage-card-select"
            aria-label={`Pick ${entry.name} for a race`}
          />
          <span>{selected ? 'In the race' : 'Pick'}</span>
        </label>
        {entry.design.cosmetic?.number !== undefined ? (
          <span className="car-card__number">{entry.design.cosmetic.number}</span>
        ) : null}
      </div>
      <div className="car-card__body">
        <div className="car-card__title">
          <Link
            to={{ name: 'entry', id: entry.id }}
            className="car-card__name"
            data-testid="garage-card-link"
          >
            {escapeUnsafe(entry.name)}
          </Link>
        </div>
        <div className="car-card__who">
          {entry.kind === 'baseline' && entry.baseline ? (
            <BaselineTag kind={entry.baseline} />
          ) : (
            <AgentBadge agent={entry.agent} compact />
          )}
          <BenchmarkMark entry={entry} />
          {entry.archived ? <span className="tag tag--warn">Archived</span> : null}
        </div>
        <dl className="car-card__stats">
          <div>
            <dt>Best lap</dt>
            <dd>{best ? formatLapTime(best.best_lap_s) : 'None yet'}</dd>
          </div>
          <div>
            <dt>Rating</dt>
            <dd>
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
            <div className="gauntlet__bar">
              <div
                className="gauntlet__fill"
                style={{ width: `${gauntlet.total ? (gauntlet.done / gauntlet.total) * 100 : 0}%` }}
              />
            </div>
            <span className="gauntlet__text">
              {gauntlet.status === 'done'
                ? `Gauntlet done, ${gauntlet.total} races`
                : gauntlet.status === 'failed'
                  ? 'Gauntlet failed'
                  : gauntlet.total
                    ? `Gauntlet ${gauntlet.done} of ${gauntlet.total} races`
                    : 'Starting the gauntlet'}
            </span>
            {gauntlet.summary ? (
              <p className="gauntlet__summary">
                {gauntlet.summary.wins} wins in {gauntlet.summary.races} races, average position{' '}
                {gauntlet.summary.average_position.toFixed(1)}
                {known(gauntlet.summary.race_rating)
                  ? `, rating ${Math.round(gauntlet.summary.race_rating)}`
                  : ''}
                .
              </p>
            ) : null}
            {gauntlet.error ? <p className="gauntlet__summary">{gauntlet.error}</p> : null}
          </div>
        ) : null}
      </div>
      <footer className="car-card__actions">
        {confirmRemove ? (
          <>
            <span className="car-card__confirm">Remove {entry.name} for good?</span>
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
              <FlagCheckered weight="bold" /> Gauntlet
            </button>
            <span className="car-card__spacer" />
            <button
              type="button"
              className="btn btn--sm btn--ghost"
              onClick={onExport}
              aria-label={`Export ${entry.name}`}
              title="Export as a file"
              data-testid="export-entry"
            >
              <DownloadSimple weight="bold" />
            </button>
            <button
              type="button"
              className="btn btn--sm btn--ghost"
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
              {entry.archived ? <ArrowCounterClockwise weight="bold" /> : <Archive weight="bold" />}
            </button>
            <button
              type="button"
              className="btn btn--sm btn--ghost btn--danger"
              onClick={() => setConfirmRemove(true)}
              aria-label={`Remove ${entry.name}`}
              title="Remove"
              data-testid="remove-entry"
            >
              <Trash weight="bold" />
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
  const [error, setError] = useState<string | null>(null);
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
      if (!lifetime.aborted) setError(e instanceof Error ? e.message : String(e));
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
        <strong>
          {selected.length === 0
            ? 'Pick cars to race'
            : `${selected.length} ${selected.length === 1 ? 'car' : 'cars'} picked`}
        </strong>
        <span className="race-builder__swatches" aria-hidden="true">
          {selected.map((id) => {
            const e = entries.find((x) => x.id === id);
            return (
              <span key={id} style={{ background: e?.design.cosmetic?.primary_color ?? '#888' }} />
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
      <label className="race-builder__field">
        <span>Track</span>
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
      <label className="race-builder__field race-builder__field--laps">
        <span>Laps</span>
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
        <FlagCheckered weight="fill" /> {starting ? 'Starting' : 'Start race'}
      </button>
      {error ? (
        <p className="race-builder__error" role="alert" data-testid="race-error">
          {error}
        </p>
      ) : selected.length === 1 ? (
        <p className="race-builder__hint">Pick at least one more car.</p>
      ) : ds.kind === 'fixtures' && selected.length > 0 && selected.length < active.length ? (
        <p className="race-builder__hint">
          Fixture data has one recorded race with every sample car. Pick all to watch it.
        </p>
      ) : null}
    </section>
  );
}
