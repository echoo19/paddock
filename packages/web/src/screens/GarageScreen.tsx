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
import { usePresence } from '../lib/presence';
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
  const active = list.filter((e) => !e.archived);
  const trackList = tracks.status === 'ok' ? tracks.data : [];
  // Fixture data holds one recorded race: its cars, track and distance are
  // the only race it can play, so they come from the recording itself.
  const races = useResource(
    (d) => (d.kind === 'fixtures' ? d.listRaces() : Promise.resolve([])),
    [],
  );
  const recorded = ds.kind === 'fixtures' && races.status === 'ok' ? races.data[0] : undefined;
  const lineup = recorded ? recorded.cars.map((c) => c.entry_id) : undefined;
  // The race's track is also the one every card's lap is on.
  const [trackId, setTrackId] = useState('');
  const track = trackList.find((t) => t.id === (recorded?.track_id ?? trackId)) ?? trackList[0];
  const [lapsChosen, setLaps] = useState(3);
  const laps = recorded ? recorded.laps : lapsChosen;
  const pickable = lineup ?? active.map((e) => e.id);
  const allPicked =
    selected.length === pickable.length && pickable.every((id) => selected.includes(id));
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
        <RaceSetup
          fixed={ds.kind === 'fixtures'}
          tracks={trackList}
          track={track}
          setTrackId={setTrackId}
          laps={laps}
          setLaps={setLaps}
          picked={selected.length}
          playable={pickable.length}
          allPicked={allPicked}
          everyCar={pickable.length === active.length}
          onPickAll={() => setSelected(allPicked ? [] : pickable)}
        />
      ) : null}

      {entries.status === 'ok' && list.length > 0 ? (
        <ul className="garage__grid" data-testid="garage-grid">
          {list.map((entry) => (
            <GarageCard
              key={entry.id}
              entry={entry}
              trackId={track?.id}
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
          lineup={lineup}
          onPickLineup={() => lineup && setSelected(lineup)}
          track={track}
          laps={laps}
        />
      ) : null}
    </div>
  );
}

function GarageCard({
  entry,
  trackId,
  selected,
  onToggle,
  onExport,
  onChanged,
  onError,
}: {
  entry: EntrySummary;
  /** The race builder's track: every card's lap is on it, or the card says it has none. */
  trackId: string | undefined;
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
  const best = trackId ? bestLapOn(entry.stats, trackId) : undefined;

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
      </div>
      <div className="car-card__body">
        <div className="car-card__head">
          <input
            type="checkbox"
            className="car-card__pick"
            checked={selected}
            onChange={onToggle}
            data-testid="garage-card-select"
            aria-label={`Pick ${entry.name} for a race`}
            title={selected ? 'Picked' : 'Pick for a race'}
          />
          <Link
            to={{ name: 'entry', id: entry.id }}
            className="car-card__name"
            data-testid="garage-card-link"
          >
            {escapeUnsafe(entry.name)}
          </Link>
        </div>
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
        <div className="car-card__figures">
          <dl className="car-card__lap">
            <dt>Best lap</dt>
            <dd className={best ? undefined : 'is-none'} data-testid="garage-card-lap">
              {best ? formatLapTime(best.best_lap_s) : 'No lap'}
            </dd>
          </dl>
          <dl className="car-card__facts">
            <div>
              <dt>Rating</dt>
              <dd className={known(entry.stats.race_rating) ? undefined : 'is-none'}>
                {known(entry.stats.race_rating) ? Math.round(entry.stats.race_rating) : 'Unrated'}
              </dd>
            </div>
            <div>
              <dt>Test runs</dt>
              <dd className={known(entry.stats.test_runs_used) ? undefined : 'is-none'}>
                {known(entry.stats.test_runs_used) ? entry.stats.test_runs_used : 'Unknown'}
              </dd>
            </div>
          </dl>
        </div>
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

/**
 * The race settings, in the page above the grid. The track named here is the
 * one every card's lap is on. Fixture data holds one recorded race, so there
 * the track and distance are facts, not fields.
 */
function RaceSetup({
  fixed,
  tracks,
  track,
  setTrackId,
  laps,
  setLaps,
  picked,
  playable,
  allPicked,
  everyCar,
  onPickAll,
}: {
  fixed: boolean;
  tracks: TrackSummary[];
  track: TrackSummary | undefined;
  setTrackId: (id: string) => void;
  laps: number;
  setLaps: (laps: number) => void;
  picked: number;
  /** Cars that can race: every active car, or in fixture mode the recorded race's. */
  playable: number;
  allPicked: boolean;
  everyCar: boolean;
  onPickAll: () => void;
}) {
  return (
    <section className="race-setup" data-testid="race-setup" aria-label="Race settings">
      {fixed ? (
        <>
          <div className="field">
            <span className="field__label">Track</span>
            <span className="field__fixed" data-testid="race-track-fixed">
              {track ? (
                <>
                  {track.name} <span className="field__unit">{Math.round(track.length_m)} m</span>
                </>
              ) : (
                'No track'
              )}
            </span>
          </div>
          <div className="field">
            <span className="field__label">Laps</span>
            <span className="field__fixed">{laps}</span>
          </div>
        </>
      ) : (
        <>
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
              onChange={(e) =>
                setLaps(Math.max(1, Math.min(50, Number(e.currentTarget.value) || 1)))
              }
              data-testid="race-laps"
            />
          </label>
        </>
      )}
      <span className="race-setup__spacer" />
      {picked === 0 ? (
        <span className="race-setup__prompt">
          {fixed ? `The recorded race has ${playable} cars` : 'Pick 2 or more cars'}
        </span>
      ) : null}
      <button
        type="button"
        className="btn btn--sm"
        onClick={onPickAll}
        disabled={playable === 0}
        data-testid="select-all"
      >
        {allPicked ? 'Clear' : everyCar ? 'Pick all' : `Pick its ${playable}`}
      </button>
    </section>
  );
}

/**
 * The race builder docks at the foot of the view once a car is picked, and
 * leaves when the last one is put back. It sits in the page's flow, so at
 * the end of the page it rests below the last row instead of over it.
 */
function RaceBuilder({
  entries,
  selected,
  lineup,
  onPickLineup,
  track,
  laps,
}: {
  entries: EntrySummary[];
  selected: string[];
  /** Fixture mode: the recorded race's cars, the one line-up it can play. */
  lineup: string[] | undefined;
  onPickLineup: () => void;
  track: TrackSummary | undefined;
  laps: number;
}) {
  const ds = useData();
  const [error, setError] = useState<{ title: string; detail: string } | null>(null);
  const [starting, setStarting] = useState(false);
  const lifetime = useLifetime();
  const presence = usePresence<HTMLElement>(selected.length > 0);
  // While it leaves, it keeps showing the line-up it had.
  const [shown, setShown] = useState(selected);
  if (selected.length > 0 && selected !== shown) setShown(selected);
  const fixed = lineup !== undefined;
  const missing = lineup ? lineup.filter((id) => !selected.includes(id)).length : 0;
  const extra = lineup ? selected.some((id) => !lineup.includes(id)) : false;
  const enough = lineup ? missing === 0 && !extra : selected.length >= 2;
  const canStart = enough && !!track && laps >= 1 && laps <= 50 && !starting;

  // Putting every car back clears a failed start's message.
  if (selected.length === 0 && error) setError(null);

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

  if (!presence.mounted) return null;
  return (
    <section
      className="race-builder"
      data-testid="race-builder"
      aria-label="Start a race"
      {...presence.props}
    >
      <span className="race-builder__swatches" aria-hidden="true">
        {shown.map((id) => {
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
      <span className="race-builder__count" data-testid="race-builder-count">
        <b>{shown.length}</b> {shown.length === 1 ? 'car' : 'cars'}
      </span>
      {error ? (
        <div className="race-builder__error" role="alert" data-testid="race-error">
          <WarningOctagon className="race-builder__error-glyph" aria-hidden="true" />
          <strong>{error.title}</strong>
          <span>{error.detail}</span>
        </div>
      ) : (
        <span className="race-builder__note">
          {selected.length === 1 && !fixed ? 'Pick one more car' : null}
          {lineup && !enough ? (
            <>
              {extra
                ? 'The recorded race has only its own cars'
                : `The recorded race has ${lineup.length} cars`}
              <button
                type="button"
                className="btn btn--sm btn--ghost"
                onClick={onPickLineup}
                data-testid="pick-lineup"
              >
                {extra ? `Pick its ${lineup.length}` : `Pick the other ${missing}`}
              </button>
            </>
          ) : null}
        </span>
      )}
      {track ? (
        <span className="race-builder__race">
          {track.name}, {laps} {laps === 1 ? 'lap' : 'laps'}
        </span>
      ) : null}
      <button
        type="button"
        className="btn btn--primary btn--lg"
        disabled={!canStart}
        onClick={() => void start()}
        data-testid="start-race"
      >
        <FlagCheckered aria-hidden="true" /> {starting ? 'Starting' : 'Start race'}
      </button>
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
