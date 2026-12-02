/** A scored race against the standard driver's ghost, with the network's instinct beside it. */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { Replay } from '@gt3/shared';
import { ErrorState } from '../components/ui';
import { RaceStage } from '../race/RaceStage';
import { useMedia } from '../lib/media';
import { useAsync } from '../showcase/useAsync';
import { mergeRace, type LabSource, type ShowcaseLabReplay } from './data';
import { tintReplay } from '../showcase/livery';
import { Instinct, type InstinctHandle } from './Instinct';

/** The phone embed's stage (327x204); matches lab.css. */
const TINY = '(max-height: 360px) and (min-aspect-ratio: 1/1)';

/** `color` paints only the network's car. */
export function useRaceReplays(
  source: LabSource,
  race: ShowcaseLabReplay | null,
  color: string | null = null,
) {
  const both = useAsync<[Replay, Replay] | null>(
    () =>
      race
        ? Promise.all([
            source.replay(race.run_id, race.file),
            source.replay(race.ghost_run_id, race.ghost_file),
          ])
        : Promise.resolve(null),
    [race?.run_id ?? ''],
    () => {
      if (!race) return undefined;
      const a = source.peek(`replay/${race.run_id}`) as Replay | undefined;
      const b = source.peek(`replay/${race.ghost_run_id}`) as Replay | undefined;
      return a && b ? ([a, b] as [Replay, Replay]) : undefined;
    },
  );
  const loaded = both.status === 'ok' ? both.data : null;
  // A new replay object would restart the race.
  const merged = useMemo(() => {
    if (!loaded || !race) return null;
    try {
      const m = mergeRace(race, loaded);
      const id = m.replay.cars[m.car]?.car_id;
      const replay = color && id ? tintReplay(m.replay, new Map([[id, color]])) : m.replay;
      return { ...m, replay, error: null };
    } catch (e) {
      return {
        replay: null,
        car: 0,
        ghost: 0,
        error: e instanceof Error ? e : new Error(String(e)),
      };
    }
  }, [loaded, race, color]);
  return { both, merged };
}

export function RacePanel({
  source,
  race,
  mode,
  at,
  side,
  suspended = false,
  corner,
  color = null,
}: {
  color?: string | null;
  source: LabSource;
  race: ShowcaseLabReplay;
  mode: 'hero' | 'full';
  /** Opens paused at this moment. */
  at?: number | undefined;
  side?: ReactNode;
  /** Unmounts the stage while a popup is open; it resumes where it was. */
  suspended?: boolean;
  corner?: ReactNode;
}) {
  const { both, merged } = useRaceReplays(source, race, color);
  const panel = useRef<InstinctHandle>(null);
  const now = useRef<number | undefined>(undefined);
  const onTime = useCallback((t: number) => {
    now.current = t;
    panel.current?.update(t);
  }, []);
  const [resume, setResume] = useState<number | undefined>(undefined);
  useEffect(() => {
    if (suspended) setResume(now.current);
  }, [suspended]);
  const ok = merged?.replay ? merged : null;
  const start = at ?? resume;
  // No room for a tower on the phone stage.
  const tiny = useMedia(TINY);
  return (
    <div
      className={`lp lp--${mode}`}
      data-testid={mode === 'full' ? 'lab-race-panel' : 'lab-hero'}
      data-run={race.run_id}
    >
      <div className="lp-stage" data-testid="lab-stage">
        {ok && !suspended ? (
          <RaceStage
            // Remount, paused, at a new moment from the hash.
            key={mode === 'full' ? (at ?? 'live') : 'hero'}
            replay={ok.replay}
            variant={mode === 'full' ? 'compact' : 'preview'}
            autoplay={at === undefined}
            {...(start !== undefined ? { initialTime: start } : {})}
            {...(mode === 'hero' ? { loop: true } : { keyboard: true })}
            testHooks
            hideTower={tiny}
            initialMode={{ kind: 'car', car: ok.car }}
            raceGhost={{ car: ok.ghost, label: 'STD' }}
            onTime={onTime}
          />
        ) : both.status === 'error' || merged?.error ? (
          <ErrorState
            title="The race did not load"
            error={both.status === 'error' ? both.error : merged!.error!}
            onRetry={both.retry}
          />
        ) : (
          <div className="lp-wait" role="status" data-testid="loading-state">
            <span className="visually-hidden">{suspended ? 'Paused' : 'Loading the race'}</span>
          </div>
        )}
        {corner ? <div className="lp-corner">{corner}</div> : null}
      </div>
      <div className="lp-side">
        {side}
        {ok ? (
          <Instinct ref={panel} replay={ok.replay} car={ok.car} ghost={ok.ghost} />
        ) : (
          <div className="li li--wait" aria-hidden="true" />
        )}
      </div>
    </div>
  );
}
