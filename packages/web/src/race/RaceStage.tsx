/**
 * The race view: PixiJS canvas plus the broadcast overlay (timing tower, lap
 * counter, minimap, fastest-lap flash, car labels) and playback controls.
 *
 * One requestAnimationFrame loop advances the PlaybackClock by wall time and
 * draws the frame for clock.time. Overlays that change every frame (car labels,
 * minimap dots) are written straight to the DOM; the tower and lap counter go
 * through React at about 10 Hz, and immediately on seek or pause.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { useLatest } from '../data/hooks';
import type { RaceResult, Replay } from '@paddock/shared';
import { formatLapTime, shortCode } from '../lib/format';
import type { CameraMode, View, Viewport } from './camera';
import { worldToScreen } from './camera';
import { PlaybackClock, type ClockState } from './clock';
import { PlaybackBar } from './PlaybackBar';
import { buildReplayIndex, poseAt, type ReplayIndex } from './replay-index';
import type { RaceRenderer } from './renderer';
import { FrameTimes, registerStage, type PaddockState, type StageHandle } from './test-api';
import {
  computeTower,
  fastestLapAt,
  gapLabel,
  towerGapText,
  lapCounterAt,
  type LapCounter,
  type TowerRow,
} from './tower';
import { TimingTower } from './TimingTower';
import { Minimap, type MinimapHandle } from './Minimap';

export type StageVariant = 'full' | 'compact' | 'preview';

export interface RaceStageProps {
  replay: Replay;
  /** The official result, so finished gaps match it exactly. */
  result?: RaceResult;
  variant?: StageVariant;
  autoplay?: boolean;
  initialSpeed?: number;
  initialMode?: CameraMode;
  /** Register as window.__paddock's playback target. */
  testHooks?: boolean;
  /** Bind space, arrows, and number keys to this stage. */
  keyboard?: boolean;
  /** Loop back to the start when the replay ends (home preview). */
  loop?: boolean;
  title?: string;
  onEnded?: () => void;
}

interface OverlayState {
  tower: TowerRow[];
  lap: LapCounter;
  fastest: ReturnType<typeof fastestLapAt>;
  t: number;
}

const FLASH_S = 4.5;

function modeLabel(mode: CameraMode, index: ReplayIndex): string {
  if (mode.kind === 'car') return `car:${index.cars[mode.car]?.carId ?? mode.car}`;
  return mode.kind;
}

export function RaceStage({
  replay,
  result,
  variant = 'full',
  autoplay = true,
  initialSpeed = 1,
  initialMode,
  testHooks = false,
  keyboard = false,
  loop = false,
  title,
  onEnded,
}: RaceStageProps) {
  const index = useMemo(() => buildReplayIndex(replay, result), [replay, result]);
  const clock = useMemo(() => new PlaybackClock(index.duration), [index]);
  const hostRef = useRef<HTMLDivElement>(null);
  const labelsRef = useRef<HTMLDivElement>(null);
  const minimapRef = useRef<MinimapHandle>(null);
  const rendererRef = useRef<RaceRenderer | null>(null);
  const frameTimes = useMemo(() => new FrameTimes(), []);
  const readyRef = useRef(false);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [clockState, setClockState] = useState<ClockState>(() => clock.state());
  const defaultMode: CameraMode =
    initialMode ?? (index.cars.length > 1 ? { kind: 'leader' } : { kind: 'car', car: 0 });
  const [mode, setModeState] = useState<CameraMode>(defaultMode);
  const modeRef = useRef(mode);
  const [overlay, setOverlay] = useState<OverlayState>(() => ({
    tower: computeTower(index, 0),
    lap: lapCounterAt(index, 0),
    fastest: undefined,
    t: 0,
  }));
  const lastOverlayWall = useRef(0);
  const dirtyRef = useRef(true);
  const onEndedRef = useLatest(onEnded);

  const computeOverlay = useCallback(
    (t: number): OverlayState => ({
      tower: computeTower(index, t),
      lap: lapCounterAt(index, t),
      fastest: fastestLapAt(index, t),
      t,
    }),
    [index],
  );

  const updateDomOverlays = useCallback(
    (t: number, view: View, vp: Viewport) => {
      const labels = labelsRef.current;
      if (labels) {
        const children = labels.children;
        for (let car = 0; car < index.cars.length; car++) {
          const el = children[car] as HTMLElement | undefined;
          if (!el) continue;
          const p = poseAt(index, car, t);
          const [sx, sy] = worldToScreen(view, vp, p.x, p.y);
          const offscreen = sx < -40 || sy < -40 || sx > vp.width + 40 || sy > vp.height + 40;
          el.style.transform = `translate3d(${sx.toFixed(1)}px, ${(sy - 14 - view.zoom * 1.6).toFixed(1)}px, 0) translate(-50%, -100%)`;
          el.style.opacity = offscreen ? '0' : '1';
        }
      }
      minimapRef.current?.update(t, view, vp);
    },
    [index],
  );

  const drawNow = useCallback(
    (forceOverlay: boolean) => {
      const r = rendererRef.current;
      if (!r) return;
      const t0 = performance.now();
      const snap = r.render(clock.time);
      updateDomOverlays(snap.t, snap.view, snap.viewport);
      frameTimes.push(performance.now() - t0);
      const wall = performance.now();
      if (forceOverlay || wall - lastOverlayWall.current > 100) {
        lastOverlayWall.current = wall;
        const next = computeOverlay(clock.time);
        if (forceOverlay) flushSync(() => setOverlay(next));
        else setOverlay(next);
      }
      if (!readyRef.current) {
        readyRef.current = true;
        setReady(true);
      }
    },
    [clock, computeOverlay, frameTimes, updateDomOverlays],
  );

  // Create the renderer.
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    let cancelled = false;
    let renderer: RaceRenderer | null = null;
    clock.setSpeed(initialSpeed);
    void import('./renderer')
      .then(({ RaceRenderer }) => RaceRenderer.create(host, index, { mode: modeRef.current }))
      .then((r) => {
        if (cancelled) {
          r.destroy();
          return;
        }
        renderer = r;
        rendererRef.current = r;
        if (autoplay) clock.play();
        drawNow(true);
      })
      .catch((e: unknown) => {
        if (!cancelled) setError(e instanceof Error ? e.message : String(e));
      });
    return () => {
      cancelled = true;
      rendererRef.current = null;
      renderer?.destroy();
      readyRef.current = false;
    };
    // initialSpeed and autoplay apply at mount only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [index, clock]);

  // The frame loop.
  useEffect(() => {
    let raf = 0;
    let last = performance.now();
    const loopFn = (now: number) => {
      const dt = Math.min(0.1, Math.max(0, (now - last) / 1000));
      last = now;
      const wasPlaying = clock.isPlaying;
      clock.tick(dt);
      if (wasPlaying && !clock.isPlaying && clock.time >= clock.length) {
        if (loop) {
          clock.restart();
        } else {
          onEndedRef.current?.();
        }
      }
      // Draw while playing, while the camera eases, and once after anything changes.
      const r = rendererRef.current;
      const needed = clock.isPlaying || wasPlaying || dirtyRef.current || (r?.blending ?? false);
      if (needed && document.visibilityState === 'visible') {
        dirtyRef.current = false;
        drawNow(!clock.isPlaying && wasPlaying);
      }
      raf = requestAnimationFrame(loopFn);
    };
    raf = requestAnimationFrame(loopFn);
    const host = hostRef.current;
    const ro = new ResizeObserver(() => {
      dirtyRef.current = true;
    });
    if (host) ro.observe(host);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
    };
  }, [clock, drawNow, loop, onEndedRef]);

  // Mirror clock state into React for the controls (throttled by change).
  useEffect(() => {
    let lastKey = '';
    return clock.subscribe((s) => {
      const key = `${s.playing}|${s.speed}|${s.ended}|${Math.floor(s.time * 10)}`;
      if (key === lastKey) return;
      lastKey = key;
      setClockState(s);
    });
  }, [clock]);

  const setMode = useCallback((m: CameraMode) => {
    modeRef.current = m;
    setModeState(m);
    rendererRef.current?.setMode(m, true);
    rendererRef.current?.setFocus(m.kind === 'car' ? m.car : null);
    dirtyRef.current = true;
  }, []);

  const seek = useCallback(
    (t: number) => {
      clock.seek(t);
      rendererRef.current?.snap();
      drawNow(true);
    },
    [clock, drawNow],
  );

  const stateFor = useCallback((): PaddockState => {
    const t = clock.time;
    const rows = computeTower(index, t);
    const lap = lapCounterAt(index, t);
    return {
      t,
      duration: clock.length,
      playing: clock.isPlaying,
      speed: clock.speed,
      lap: lap.lap,
      laps: lap.laps,
      camera: modeLabel(modeRef.current, index),
      order: rows.map((r) => ({
        position: r.position,
        car: r.car,
        car_id: index.cars[r.car]?.carId ?? '',
        name: index.cars[r.car]?.name ?? '',
        status: r.status,
        lap: r.lap,
        gap: towerGapText(r, index.cars.length === 1, index.winnerLaps),
        interval: gapLabel(r.interval),
      })),
    };
  }, [clock, index]);

  // window.__paddock
  useEffect(() => {
    if (!testHooks) return;
    const handle: StageHandle = {
      seek,
      play: () => {
        clock.play();
      },
      pause: () => {
        clock.pause();
        drawNow(true);
      },
      setSpeed: (n) => clock.setSpeed(n),
      time: () => clock.time,
      frameTimes: () => frameTimes.values(),
      state: stateFor,
      ready: () => readyRef.current,
    };
    return registerStage(handle);
  }, [testHooks, seek, clock, drawNow, frameTimes, stateFor]);

  // Keyboard.
  useEffect(() => {
    if (!keyboard) return;
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))
      ) {
        if (!(target instanceof HTMLInputElement && target.type === 'range')) return;
        if (e.key !== ' ') return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const step = e.shiftKey ? 1 : 5;
      switch (e.key) {
        case ' ':
        case 'k':
          e.preventDefault();
          clock.toggle();
          drawNow(true);
          break;
        case 'ArrowLeft':
        case 'j':
          e.preventDefault();
          seek(clock.time - step);
          break;
        case 'ArrowRight':
        case 'l':
          e.preventDefault();
          seek(clock.time + step);
          break;
        case 'Home':
          e.preventDefault();
          seek(0);
          break;
        case 'End':
          e.preventDefault();
          seek(clock.length);
          break;
        case 'r':
          clock.restart();
          rendererRef.current?.snap();
          drawNow(true);
          break;
        case '1':
        case '2':
        case '3':
        case '4':
        case '5':
          clock.setSpeed(2 ** (Number(e.key) - 1));
          break;
        case 'c': {
          const order: CameraMode['kind'][] = ['leader', 'pack', 'track'];
          const i = order.indexOf(modeRef.current.kind);
          const next = order[(i + 1) % order.length] ?? 'leader';
          setMode({ kind: next } as CameraMode);
          break;
        }
        default:
          return;
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [keyboard, clock, seek, drawNow, setMode]);

  const fastestFlash =
    overlay.fastest && overlay.t - overlay.fastest.at < FLASH_S && overlay.t >= overlay.fastest.at
      ? overlay.fastest
      : undefined;
  const showTower = variant !== 'preview' || index.cars.length > 1;
  const leaderCar = overlay.tower[0]?.car;

  return (
    <div
      className={`stage stage--${variant}`}
      data-testid="race-stage"
      data-ready={ready ? 'true' : 'false'}
      data-kind={replay.kind}
    >
      <div className="stage__canvas" ref={hostRef} />
      <div className="stage__labels" ref={labelsRef} aria-hidden="true">
        {index.cars.map((car) => {
          const row = overlay.tower.find((r) => r.car === car.index);
          return (
            <div
              key={car.carId + car.index}
              className={`car-label${mode.kind === 'car' && mode.car === car.index ? ' is-focus' : ''}`}
              style={{ ['--car' as string]: car.primary }}
            >
              {index.cars.length > 1 && row ? (
                <span className="car-label__pos">{row.position}</span>
              ) : null}
              <span className="car-label__code">{shortCode(car.name)}</span>
            </div>
          );
        })}
      </div>
      <div className="stage__vignette" aria-hidden="true" />

      {showTower ? (
        <TimingTower
          index={index}
          rows={overlay.tower}
          lap={overlay.lap}
          compact={variant !== 'full'}
          focusCar={mode.kind === 'car' ? mode.car : null}
          onSelectCar={(car) =>
            setMode(
              mode.kind === 'car' && mode.car === car ? { kind: 'leader' } : { kind: 'car', car },
            )
          }
          {...(title !== undefined ? { title } : {})}
          {...(variant === 'preview' ? { maxRows: 4 } : {})}
          animate={clockState.playing}
        />
      ) : null}

      {variant !== 'preview' ? (
        <Minimap
          ref={minimapRef}
          index={index}
          leader={leaderCar}
          focus={mode.kind === 'car' ? mode.car : null}
        />
      ) : null}

      {fastestFlash ? (
        <div
          className="fastest-flash"
          data-testid="fastest-lap-flash"
          key={`${fastestFlash.car}-${fastestFlash.at}`}
          role="status"
        >
          <span className="fastest-flash__tag">Fastest lap</span>
          <span className="fastest-flash__name">{index.cars[fastestFlash.car]?.name}</span>
          <span className="fastest-flash__time">{formatLapTime(fastestFlash.time)}</span>
          <span className="fastest-flash__lap">Lap {fastestFlash.lap}</span>
        </div>
      ) : null}

      {variant !== 'preview' ? (
        <PlaybackBar
          clock={clock}
          state={clockState}
          index={index}
          mode={mode}
          onMode={setMode}
          onSeek={seek}
          compact={variant === 'compact'}
          onToggle={() => {
            clock.toggle();
            drawNow(true);
          }}
          onRestart={() => {
            clock.restart();
            rendererRef.current?.snap();
            drawNow(true);
          }}
        />
      ) : null}

      {error ? (
        <div className="stage__error" role="alert">
          <strong>The race view could not start.</strong>
          <span>{error}</span>
          <span>This needs WebGL. Try a current Chrome, Edge, Firefox, or Safari.</span>
        </div>
      ) : !ready ? (
        <div className="stage__loading" aria-live="polite">
          Warming up the track
        </div>
      ) : null}
    </div>
  );
}
