/**
 * A scored race as a racing panel: the pixel stage, the network's car against the standard driver's
 * ghost of the same race, with the minimal tower; and the instinct beside it, a picture of the
 * network following the stage's clock. The dashboard leads with it, playing from its first frame
 * (`hero`); the race's own view gives it the whole frame with the scrubber (`full`).
 */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { Replay } from '@gt3/shared';
import { ErrorState } from '../components/ui';
import { RaceStage } from '../race/RaceStage';
import { useAsync } from '../showcase/useAsync';
import { mergeRace, type LabSource, type ShowcaseLabReplay } from './data';
import { tintReplay } from '../showcase/livery';
import { Instinct, type InstinctHandle } from './Instinct';

/** The phone embed's stage (327x204), as lab.css names it. */
const TINY = '(max-height: 360px) and (min-aspect-ratio: 1/1)';

function useMedia(query: string): boolean {
  const [on, setOn] = useState(
    () => typeof window !== 'undefined' && !!window.matchMedia?.(query).matches,
  );
  useEffect(() => {
    const m = window.matchMedia?.(query);
    if (!m) return;
    const set = () => setOn(m.matches);
    set();
    m.addEventListener('change', set);
    return () => m.removeEventListener('change', set);
  }, [query]);
  return on;
}

/**
 * The scored race and its ghost, loaded and merged into one replay; `color` paints the network's
 * car (its entry's tone), leaving the field and the ghost as they are.
 */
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
  // One replay object for the life of the data: a new one would restart the race.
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
  /** The network's car colour: its entry's tone. */
  color?: string | null;
  source: LabSource;
  race: ShowcaseLabReplay;
  mode: 'hero' | 'full';
  /** Opens paused at this moment (a poster frame named by a hash). */
  at?: number | undefined;
  /** At the head of the instinct's column: who this is, or the race's result. */
  side?: ReactNode;
  /** A popup is over the dashboard: the race steps aside and resumes where it was. */
  suspended?: boolean;
  /** A compact control over the stage's top right corner (open the race's own view). */
  corner?: ReactNode;
}) {
  const { both, merged } = useRaceReplays(source, race, color);
  const panel = useRef<InstinctHandle>(null);
  const now = useRef<number | undefined>(undefined);
  const onTime = useCallback((t: number) => {
    now.current = t;
    panel.current?.update(t);
  }, []);
  // Where the race resumes when a popup that set it aside closes: where it was then.
  const [resume, setResume] = useState<number | undefined>(undefined);
  useEffect(() => {
    if (suspended) setResume(now.current);
  }, [suspended]);
  const ok = merged?.replay ? merged : null;
  const start = at ?? resume;
  // The phone stage has no room for a tower over the race: the order is the instinct's column.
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
            // A new moment from the hash opens the race there afresh, paused.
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
