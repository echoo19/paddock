// The race view. One rAF loop advances the clock and draws; per-frame overlays (labels, minimap
// dots) are written to the DOM directly, the tower goes through React at about 10 Hz.
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { flushSync } from 'react-dom';
import { useLatest } from '../data/hooks';
import type { RaceResult, Replay } from '@gt3/shared';
import { formatLapTime, formatPenalty, shortCode } from '../lib/format';
import { liveryVars } from '../lib/livery';
import {
  leaderCameraCarAt,
  worldToScreen,
  type CameraMode,
  type View,
  type Viewport,
} from './camera';
import { FrameLoop, PlaybackClock } from './clock';
import { paintFirst, sceneKept } from './first-frame';
import { useActions } from '../interact/actions';
import { FilmSlate, WarningOctagon } from '@phosphor-icons/react';
import { PlayGlyph } from '../interact/PlayGlyph';
import { tip } from '../interact/Tooltip';
import { PlaybackBar } from './PlaybackBar';
import { buildReplayIndex, poseAt, type ReplayIndex } from './replay-index';
import type { RaceRenderer } from './renderer';
import { FrameTimes, registerStage, type Gt3State, type StageHandle } from './test-api';
import {
  computeTower,
  fastestLapAt,
  gapLabel,
  penaltiesShownAt,
  contactMomentAt,
  MOMENT_S,
  type ContactMoment,
  type PenaltyMoment,
  towerGapText,
  lapCounterAt,
  type LapCounter,
  type TowerRow,
} from './tower';
import { TimingTower } from './TimingTower';
import { stageLabelLayout, type Box } from './label-layout';
import { Minimap, type MinimapHandle } from './Minimap';
import { GhostReadout, type GhostReadoutHandle } from './GhostReadout';
import { ghostGap, type GhostSection } from './ghost';

export type StageVariant = 'full' | 'compact' | 'preview';

/** Default look for stages below. The showcase and lab set `minimal` at their root. */
export const RaceLook = createContext<'broadcast' | 'minimal'>('broadcast');

export interface RaceStageProps {
  replay: Replay;
  /** So finished gaps match the official result exactly. */
  result?: RaceResult;
  variant?: StageVariant;
  autoplay?: boolean;
  initialSpeed?: number;
  initialMode?: CameraMode;
  /** Register as window.__gt3's playback target. */
  testHooks?: boolean;
  keyboard?: boolean;
  loop?: boolean;
  title?: string;
  titleDetail?: string;
  onEnded?: () => void;
  /** Two-car replay from `ghostPair`: one car solid, one ghost, a gap readout instead of the tower. */
  ghost?: GhostOptions;
  hideTower?: boolean;
  /** Called every drawn frame, so a side panel can follow the clock without a React render. */
  onTime?: (t: number) => void;
  /** A car drawn translucent and kept out of the tower, order and leader camera. */
  raceGhost?: { car: number; label: string };
  /** Paused there unless `autoplay`. */
  initialTime?: number;
  /** `minimal` drops banners, lower third, minimap and per-car labels; a car is named on hover. */
  look?: 'broadcast' | 'minimal';
  carLabel?: (car: { carId: string; name: string }) => string;
  /** Minimal look: a car id pointed at from outside the stage; it is named and ringed. */
  highlightCar?: string | null;
  onHoverCar?: (carId: string | null) => void;
}

export interface GhostOptions {
  /** The car drawn solid; the other is the ghost. */
  solid: number;
  onSolid: (car: number) => void;
  section: GhostSection | null;
  /** Where playback starts and Restart returns to, a little before the section. */
  startAt: number;
  /** Where the two cars are level ("T1 entry, lap 2"), and when. */
  syncLabel: string;
  syncAt: number;
  names?: readonly [string, string];
  /** `pair` frames both cars while they fit; `car` (default) follows the solid car close up. */
  frame?: 'car' | 'pair';
}

interface OverlayState {
  tower: TowerRow[];
  lap: LapCounter;
  fastest: ReturnType<typeof fastestLapAt>;
  penalties: PenaltyMoment[];
  contact: ContactMoment | undefined;
  subject: number;
  t: number;
}

const FLASH_S = MOMENT_S;
/** Stage px. */
const HOVER_PX = 22;
/** Panels car labels must not hide under. */
const PANEL_SELECTOR = '.tower, .minimap, .playback, .lower-third > *, .stage__preview-toggle';
/** The camera avoids the whole lower-third strip, so it does not move as banners come and go. */
const CAMERA_PANEL_SELECTOR = '.tower, .minimap, .playback, .lower-third, .stage__preview-toggle';
/** Controls over the stage from outside it. */
const OUTSIDE_PANEL_SELECTOR = ':scope > .results-toggle';

/** Measured against the stage's own rect: offsetParent offsets would be wrong for these. */
function panelBoxes(stage: HTMLElement, selector: string): Box[] {
  const origin = stage.getBoundingClientRect();
  const out: Box[] = [];
  const panels = [
    ...stage.querySelectorAll<HTMLElement>(selector),
    ...(stage.parentElement?.querySelectorAll<HTMLElement>(OUTSIDE_PANEL_SELECTOR) ?? []),
  ];
  for (const el of panels) {
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) continue;
    out.push({ x: r.left - origin.left, y: r.top - origin.top, w: r.width, h: r.height });
  }
  return out;
}
/** Replay seconds. */
const FLASH_ENTER_S = 0.15;

/** A function of replay time, so a seek redraws it exactly. */
function flashStyle(t: number, at: number): { opacity: string } {
  const u = Math.min(1, Math.max(0, (t - at) / FLASH_ENTER_S));
  return { opacity: u.toFixed(3) };
}

export function prefersReducedMotion(): boolean {
  return typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function modeLabel(mode: CameraMode, index: ReplayIndex): string {
  if (mode.kind === 'car') return `car:${index.cars[mode.car]?.carId ?? mode.car}`;
  return mode.kind;
}

/** Anything else gets an empty state instead of a crash. */
function playable(replay: Replay): boolean {
  return (
    replay.frame_count > 0 &&
    replay.cars.length > 0 &&
    replay.frames.length === replay.cars.length &&
    replay.frames.every((f) => f.length === replay.frame_count * replay.channels.length)
  );
}

export function RaceStage(props: RaceStageProps) {
  if (!playable(props.replay)) {
    return (
      <div
        className={`stage stage--${props.variant ?? 'full'}`}
        data-testid="race-stage"
        data-ready="false"
      >
        <div className="stage__empty" role="status" data-testid="empty-replay">
          <FilmSlate className="state__glyph" aria-hidden="true" />
          <span className="state__title">Recording has no frames</span>
        </div>
      </div>
    );
  }
  return <PlayableStage {...props} />;
}

function PlayableStage({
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
  titleDetail,
  onEnded,
  ghost,
  hideTower = false,
  onTime,
  raceGhost,
  initialTime,
  look: lookProp,
  carLabel,
  highlightCar = null,
  onHoverCar,
}: RaceStageProps) {
  const inherited = useContext(RaceLook);
  const look = lookProp ?? inherited;
  const minimal = look === 'minimal';
  const raceGhostCar = raceGhost?.car ?? null;
  const index = useMemo(
    () => buildReplayIndex(replay, result, raceGhostCar),
    [replay, result, raceGhostCar],
  );
  const clock = useMemo(() => new PlaybackClock(index.duration), [index]);
  const hostRef = useRef<HTMLDivElement>(null);
  const labelsRef = useRef<HTMLDivElement>(null);
  const leashRef = useRef<SVGSVGElement>(null);
  const ringRef = useRef<HTMLDivElement>(null);
  const markRef = useRef<number | null>(null);
  const minimapRef = useRef<MinimapHandle>(null);
  const rendererRef = useRef<RaceRenderer | null>(null);
  const frameTimes = useMemo(() => new FrameTimes(), []);
  const readyRef = useRef(false);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [playing, setPlaying] = useState(false);
  const [seekTick, setSeekTick] = useState(0);
  const lowerRef = useRef<HTMLDivElement>(null);
  const intervals = useMemo(() => new FrameTimes(), []);
  const defaultMode: CameraMode =
    initialMode ??
    (ghost
      ? { kind: ghost.frame === 'pair' ? 'pair' : 'car', car: ghost.solid }
      : index.cars.length > 1
        ? { kind: 'leader' }
        : { kind: 'car', car: 0 });
  const ghostRef = useRef<GhostReadoutHandle>(null);
  const ghostCar = ghost ? 1 - ghost.solid : index.ghost;
  const ghostCarRef = useRef(ghostCar);
  const ghostFrameRef = useRef(ghost?.frame);
  const startAt = ghost?.startAt ?? Math.max(0, Math.min(initialTime ?? 0, index.duration));
  const isGhost = !!ghost;
  const syncAt = ghost?.syncAt;
  const syncLabel = ghost?.syncLabel;
  const syncMarks = useMemo(
    () =>
      syncAt !== undefined
        ? [{ t: syncAt, kind: 'sync' as const, label: `Level at ${syncLabel ?? ''}` }]
        : undefined,
    [syncAt, syncLabel],
  );
  const [mode, setModeState] = useState<CameraMode>(defaultMode);
  const modeRef = useRef(mode);
  const [overlay, setOverlay] = useState<OverlayState>(() => ({
    tower: computeTower(index, 0),
    lap: lapCounterAt(index, 0),
    fastest: undefined,
    penalties: [],
    contact: undefined,
    subject: leaderCameraCarAt(index, 0),
    t: 0,
  }));
  const lastOverlayWall = useRef(0);
  const lastContactAt = useRef<number | null>(null);
  const dirtyRef = useRef(true);
  const onEndedRef = useLatest(onEnded);

  const computeOverlay = useCallback(
    (t: number): OverlayState => ({
      tower: computeTower(index, t),
      lap: lapCounterAt(index, t),
      fastest: fastestLapAt(index, t),
      penalties: penaltiesShownAt(index, t),
      contact: contactMomentAt(
        index,
        t,
        modeRef.current.kind === 'car' ? modeRef.current.car : null,
      ),
      subject: leaderCameraCarAt(index, t),
      t,
    }),
    [index],
  );

  const updateDomOverlays = useCallback(
    (t: number, view: View, vp: Viewport) => {
      const labels = labelsRef.current;
      if (labels) {
        // Read all boxes before writing, to avoid layout thrash.
        const stage = labels.parentElement;
        const blocked = stage ? panelBoxes(stage, PANEL_SELECTOR) : [];
        const layout = stageLabelLayout(
          index,
          t,
          view,
          vp,
          modeRef.current.kind === 'car' ? modeRef.current.car : null,
          blocked,
          modeRef.current,
          ghostCarRef.current,
        );
        const children = labels.children;
        const leashes = leashRef.current?.children;
        for (let car = 0; car < index.cars.length; car++) {
          const el = children[car] as HTMLElement | undefined;
          const place = layout[car];
          if (!el || !place) continue;
          // Whole pixels, so the raster does not depend on the previous position.
          el.style.transform = `translate(${place.x}px, ${place.y}px)`;
          el.style.opacity = place.visible ? '1' : '0';
          el.dataset.slot = String(place.slot);
          if (place.shared !== undefined) el.dataset.shared = 'true';
          else delete el.dataset.shared;
          const line = leashes?.[car] as SVGLineElement | undefined;
          if (line) {
            if (place.visible && place.leash) {
              line.setAttribute('x1', String(place.leash.x1));
              line.setAttribute('y1', String(place.leash.y1));
              line.setAttribute('x2', String(place.leash.x2));
              line.setAttribute('y2', String(place.leash.y2));
              line.setAttribute('visibility', 'visible');
            } else {
              for (const k of ['x1', 'y1', 'x2', 'y2']) line.removeAttribute(k);
              line.setAttribute('visibility', 'hidden');
            }
          }
        }
      }
      const ring = ringRef.current;
      if (ring) {
        const car = markRef.current;
        if (car === null) ring.style.visibility = 'hidden';
        else {
          const p = poseAt(index, car, t);
          const [sx, sy] = worldToScreen(view, vp, p.x, p.y);
          const [ux, uy] = worldToScreen(view, vp, p.x + 1, p.y);
          // About a car and a half across at any zoom.
          const d = Math.max(24, Math.round(Math.hypot(ux - sx, uy - sy) * 6.5));
          ring.style.width = ring.style.height = `${d}px`;
          ring.style.transform = `translate(${Math.round(sx - d / 2)}px, ${Math.round(sy - d / 2)}px)`;
          ring.style.visibility = 'visible';
        }
      }
      minimapRef.current?.update(t, view, vp);
      ghostRef.current?.update(t, view, vp);
      for (const flash of lowerRef.current?.querySelectorAll<HTMLElement>('[data-at]') ?? []) {
        const at = Number(flash.dataset.at);
        if (Number.isFinite(at)) Object.assign(flash.style, flashStyle(t, at));
      }
    },
    [index],
  );

  // A first frame painted at mount (first-frame.ts) covers the renderer's GPU setup.
  const firstRef = useRef<HTMLCanvasElement | null>(null);
  const onTimeRef = useLatest(onTime);
  const markDrawn = (on: boolean) =>
    hostRef.current?.parentElement?.setAttribute('data-drawn', on ? 'true' : 'false');
  const drawNow = useCallback(
    (forceOverlay: boolean) => {
      const r = rendererRef.current;
      if (!r) return;
      const t0 = performance.now();
      // On seek or pause the React overlay commits first, so frame and overlay share a time.
      if (forceOverlay) {
        lastOverlayWall.current = t0;
        const next = computeOverlay(clock.time);
        flushSync(() => setOverlay(next));
      }
      const stage = hostRef.current?.parentElement;
      if (stage) r.setPanels(panelBoxes(stage, CAMERA_PANEL_SELECTOR));
      const snap = r.render(clock.time);
      updateDomOverlays(snap.t, snap.view, snap.viewport);
      onTimeRef.current?.(snap.t);
      const focus = modeRef.current.kind === 'car' ? modeRef.current.car : null;
      const contactAt = contactMomentAt(index, clock.time, focus)?.at ?? null;
      const newContact = contactAt !== lastContactAt.current;
      lastContactAt.current = contactAt;
      if (!forceOverlay && (newContact || performance.now() - lastOverlayWall.current > 100)) {
        lastOverlayWall.current = performance.now();
        setOverlay(computeOverlay(clock.time));
      }
      frameTimes.push(performance.now() - t0);
      if (!readyRef.current) {
        readyRef.current = true;
        firstRef.current?.remove();
        firstRef.current = null;
        setReady(true);
        markDrawn(true);
      }
    },
    // onTimeRef is a stable ref, listed for the lint rule.
    [clock, computeOverlay, frameTimes, updateDomOverlays, index, onTimeRef],
  );

  useLayoutEffect(() => {
    const host = hostRef.current;
    if (!host || readyRef.current) return;
    if (!sceneKept(index)) {
      markDrawn(false);
      return;
    }
    const stage = host.parentElement;
    const panels = stage
      ? panelBoxes(stage, CAMERA_PANEL_SELECTOR).map((p) => ({
          x: Math.round(p.x),
          y: Math.round(p.y),
          w: Math.round(p.w),
          h: Math.round(p.h),
        }))
      : [];
    try {
      firstRef.current = paintFirst(host, index, modeRef.current, startAt, panels);
    } catch {
      firstRef.current = null;
    }
    markDrawn(!!firstRef.current);
    return () => {
      firstRef.current?.remove();
      firstRef.current = null;
    };
    // Mode and start apply at mount only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [index]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    let cancelled = false;
    let renderer: RaceRenderer | null = null;
    clock.setSpeed(initialSpeed);
    if (startAt > 0) clock.seek(startAt);
    void import('./renderer')
      .then(({ RaceRenderer }) =>
        RaceRenderer.create(host, index, {
          mode: modeRef.current,
          ghostCar: ghostCarRef.current,
          section: ghost?.section ?? null,
        }),
      )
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

  // The frame loop. A hidden page pauses playback and it stays paused until the reader
  // plays again, so a tab left open does not come back to a race that ran on.
  useEffect(() => {
    let raf = 0;
    const frameLoop = new FrameLoop(clock);
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') {
        if (clock.isPlaying) clock.pause();
      } else {
        frameLoop.reanchor();
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    const loopFn = (now: number) => {
      const { intervalMs, wasPlaying, ended } = frameLoop.step(now);
      if (wasPlaying && intervalMs > 0) intervals.push(intervalMs);
      if (ended) {
        if (loop) {
          clock.restart();
        } else {
          onEndedRef.current?.();
        }
      }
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
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [clock, drawNow, loop, onEndedRef, intervals]);

  // Only play/pause reaches React; the time display subscribes on its own.
  useEffect(
    () =>
      clock.subscribe((s, reason) => {
        if (reason === 'tick') return;
        setPlaying(s.playing);
        // A pause freezes the picture, camera included.
        if (!s.playing) {
          rendererRef.current?.snap();
          drawNow(true);
        }
        // A seek, or play restarting from zero, is a cut: the tower snaps instead of animating.
        if (reason === 'seek' || (reason === 'play' && s.time === 0)) setSeekTick((n) => n + 1);
      }),
    [clock, drawNow],
  );

  const setMode = useCallback(
    (m: CameraMode) => {
      modeRef.current = m;
      setModeState(m);
      // Ease only while playing; a paused frame stays a pure function of replay time.
      rendererRef.current?.setMode(m, clock.isPlaying && !prefersReducedMotion());
      rendererRef.current?.setFocus(
        m.kind === 'car' && ghostCarRef.current === null ? m.car : null,
      );
      dirtyRef.current = true;
    },
    [clock],
  );

  const seek = useCallback(
    (t: number) => {
      clock.seek(t);
      rendererRef.current?.snap();
      drawNow(true);
    },
    [clock, drawNow],
  );

  const stateFor = useCallback((): Gt3State => {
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
        penalty: r.penaltyS,
      })),
      view: (() => {
        const r = rendererRef.current;
        const v = r?.view;
        return r && v ? { ...v, ...r.viewport } : null;
      })(),
      cars: index.cars.map((_, car) => {
        const p = poseAt(index, car, t);
        return { x: p.x, y: p.y, heading: p.heading };
      }),
      ...(isGhost
        ? {
            ghost: (() => {
              const g = ghostGap(index.replay, t);
              return {
                ghost_car: ghostCarRef.current ?? 1,
                ahead: g.ahead,
                gap_s: g.seconds,
                gap_m: g.meters,
              };
            })(),
          }
        : {}),
    };
  }, [clock, index, isGhost]);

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
      frameIntervals: () => intervals.values(),
      state: stateFor,
      ready: () => readyRef.current,
    };
    return registerStage(handle);
  }, [testHooks, seek, clock, drawNow, frameTimes, intervals, stateFor]);

  // Swapping the solid car is a cut. A layout effect: with a passive one, a draw between commit
  // and effect (a pause, a seek) would show the old ghost under the new control.
  useLayoutEffect(() => {
    if (ghostCar === null || ghostCarRef.current === ghostCar) return;
    ghostCarRef.current = ghostCar;
    rendererRef.current?.setGhost(ghostCar);
    const m: CameraMode = {
      kind: ghostFrameRef.current === 'pair' ? 'pair' : 'car',
      car: 1 - ghostCar,
    };
    modeRef.current = m;
    setModeState(m);
    rendererRef.current?.setMode(m, false);
    dirtyRef.current = true;
  }, [ghostCar]);

  const toggle = useCallback(() => {
    clock.toggle();
    drawNow(true);
  }, [clock, drawNow]);
  const restart = useCallback(() => {
    // A ghost overlay restarts at its lead-in; a poster frame restarts at the grid.
    if (startAt > 0 && ghost) {
      clock.seek(startAt);
      clock.play();
    } else clock.restart();
    rendererRef.current?.snap();
    drawNow(true);
  }, [clock, drawNow, startAt, ghost]);

  // Keys go through the page's action registry, so a focused field keeps its typing.
  const stepOf = (e?: KeyboardEvent) => (e?.shiftKey ? 1 : 5);
  useActions(
    keyboard
      ? [
          {
            id: 'race.toggle',
            label: playing ? 'Pause the race' : 'Play the race',
            group: 'Race',
            keys: ['Space', 'k'],
            run: () => {
              clock.toggle();
              drawNow(true);
            },
          },
          {
            id: 'race.back',
            label: 'Back 5 s, with Shift 1 s',
            group: 'Race',
            keys: ['ArrowLeft', 'j'],
            run: (e) => seek(clock.time - stepOf(e)),
            menu: false,
          },
          {
            id: 'race.forward',
            label: 'Forward 5 s, with Shift 1 s',
            group: 'Race',
            keys: ['ArrowRight', 'l'],
            run: (e) => seek(clock.time + stepOf(e)),
            menu: false,
          },
          {
            id: 'race.start',
            label: 'To the start',
            group: 'Race',
            keys: ['Home'],
            run: () => seek(0),
          },
          {
            id: 'race.end',
            label: 'To the finish',
            group: 'Race',
            keys: ['End'],
            run: () => seek(clock.length),
          },
          {
            id: 'race.restart',
            label: 'Restart',
            group: 'Race',
            keys: ['r'],
            run: () => restart(),
          },
          ...[1, 2, 3, 4, 5].map((n) => ({
            id: `race.speed-${n}`,
            label: `Speed ${2 ** (n - 1)}x`,
            group: 'Race',
            keys: [String(n)],
            run: () => clock.setSpeed(2 ** (n - 1)),
          })),
          {
            id: 'race.camera',
            label: 'Next camera',
            group: 'Race',
            keys: ['c'],
            run: () => {
              const order: CameraMode['kind'][] = ['leader', 'pack', 'track'];
              const i = order.indexOf(modeRef.current.kind);
              const next = order[(i + 1) % order.length] ?? 'leader';
              setMode({ kind: next } as CameraMode);
            },
          },
        ]
      : [],
  );

  // Minimal look: name the nearest car within reach of the pointer.
  const hoverRef = useRef<number | null>(null);
  const onHoverRef = useLatest(onHoverCar);
  const setHoverCar = (car: number | null) => {
    if (hoverRef.current === car) return;
    const kids = labelsRef.current?.children;
    if (hoverRef.current !== null) kids?.[hoverRef.current]?.classList.remove('is-hover');
    hoverRef.current = car;
    if (car !== null) kids?.[car]?.classList.add('is-hover');
    onHoverRef.current?.(car === null ? null : (index.cars[car]?.carId ?? null));
  };
  const markIndex =
    minimal && highlightCar !== null
      ? (index.cars.find((c) => c.carId === highlightCar && c.index !== raceGhostCar)?.index ??
        null)
      : null;
  useEffect(() => {
    markRef.current = markIndex;
    if (ringRef.current) {
      if (markIndex === null) ringRef.current.style.visibility = 'hidden';
      else {
        const car = index.cars[markIndex];
        const vars = car ? liveryVars(car.primary) : {};
        for (const k of ['--car', '--car-rim'] as const) {
          const v = (vars as Record<string, string | undefined>)[k];
          if (v) ringRef.current.style.setProperty(k, v);
          else ringRef.current.style.removeProperty(k);
        }
      }
    }
    dirtyRef.current = true;
    const r = rendererRef.current;
    const view = r?.view;
    if (r && view) updateDomOverlays(clock.time, view, r.viewport);
  }, [markIndex, index, clock, updateDomOverlays]);
  const onStagePointer = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!minimal || e.pointerType === 'touch') return;
    const r = rendererRef.current;
    const view = r?.view;
    if (!r || !view) return;
    const box = e.currentTarget.getBoundingClientRect();
    const px = e.clientX - box.left;
    const py = e.clientY - box.top;
    let best: number | null = null;
    let bestD = HOVER_PX * HOVER_PX;
    for (let car = 0; car < index.cars.length; car++) {
      const p = poseAt(index, car, clock.time);
      const [sx, sy] = worldToScreen(view, r.viewport, p.x, p.y);
      const d = (sx - px) ** 2 + (sy - py) ** 2;
      if (d < bestD) {
        bestD = d;
        best = car;
      }
    }
    setHoverCar(best);
  };

  // A ghost overlay is not a race: no race moments.
  const fastestFlash =
    !ghost &&
    overlay.fastest &&
    overlay.t - overlay.fastest.at < FLASH_S &&
    overlay.t >= overlay.fastest.at
      ? overlay.fastest
      : undefined;
  const penaltyFlash = ghost ? [] : overlay.penalties;
  const contactFlash =
    !ghost && overlay.contact && !(fastestFlash && penaltyFlash.length > 0)
      ? overlay.contact
      : undefined;
  const code = (car: number) => shortCode(index.cars[car]?.name ?? '');
  const nameOf = (car: number) => {
    const c = index.cars[car];
    if (!c) return '';
    if (car === raceGhostCar) return raceGhost!.label;
    return carLabel ? carLabel({ carId: c.carId, name: c.name }) : c.name;
  };
  const showTower = !ghost && !hideTower && (variant !== 'preview' || index.cars.length > 1);
  const leaderCar = overlay.tower[0]?.car;

  return (
    <div
      className={`stage stage--${variant}${minimal ? ' stage--minimal' : ''}`}
      data-testid="race-stage"
      data-ready={ready ? 'true' : 'false'}
      data-kind={replay.kind}
      data-look={look}
      onPointerMove={minimal ? onStagePointer : undefined}
      onPointerLeave={minimal ? () => setHoverCar(null) : undefined}
    >
      <div className="stage__canvas" ref={hostRef} />
      <svg className="stage__leashes" ref={leashRef} aria-hidden="true">
        {index.cars.map((car) => (
          <line key={car.carId + car.index} visibility="hidden" />
        ))}
      </svg>
      {minimal ? (
        <div className="stage__ring" ref={ringRef} aria-hidden="true" data-testid="car-ring" />
      ) : null}
      <div className="stage__labels" ref={labelsRef} aria-hidden="true">
        {index.cars.map((car) => {
          const row = overlay.tower.find((r) => r.car === car.index);
          return (
            <div
              key={car.carId + car.index}
              className={`car-label${mode.kind === 'car' && mode.car === car.index ? ' is-focus' : ''}${car.index === ghostCar ? ' is-ghost' : ''}${car.index === markIndex ? ' is-mark' : ''}`}
              style={liveryVars(car.primary)}
            >
              {index.cars.length > 1 && row && !ghost && !minimal ? (
                <span className="car-label__pos">{row.position}</span>
              ) : null}
              {minimal ? (
                <span className="car-label__name">
                  {row && index.cars.length > 1 && car.index !== raceGhostCar ? (
                    <span className="car-label__p">P{row.position}</span>
                  ) : null}
                  {nameOf(car.index)}
                </span>
              ) : (
                <span className="car-label__code">
                  {car.index === raceGhostCar ? raceGhost!.label : shortCode(car.name)}
                </span>
              )}
              {car.index === raceGhostCar ? (
                <span className="car-label__ghost" data-testid="race-ghost-label">
                  ghost
                </span>
              ) : null}
              {ghost && !minimal && car.index !== ghostCar && ghostCar !== null ? (
                <span className="car-label__code car-label__also">
                  {shortCode(index.cars[ghostCar]?.name ?? '')}
                </span>
              ) : null}
            </div>
          );
        })}
      </div>

      {showTower ? (
        <TimingTower
          index={index}
          rows={overlay.tower}
          lap={overlay.lap}
          compact={variant !== 'full'}
          focusCar={mode.kind === 'car' ? mode.car : null}
          cameraCar={mode.kind === 'leader' && index.cars.length > 1 ? overlay.subject : null}
          onSelectCar={(car) =>
            setMode(
              mode.kind === 'car' && mode.car === car ? { kind: 'leader' } : { kind: 'car', car },
            )
          }
          {...(title !== undefined ? { title } : {})}
          {...(titleDetail !== undefined ? { titleDetail } : {})}
          {...(variant === 'preview' ? { maxRows: 4 } : {})}
          animate={playing}
          snapKey={seekTick}
          minimal={minimal}
          nameOf={nameOf}
        />
      ) : minimal && !ghost ? (
        <LapChip lap={overlay.lap} single={index.cars.length === 1} />
      ) : null}

      {ghost ? (
        <GhostReadout
          ref={ghostRef}
          index={index}
          solid={ghost.solid}
          onSolid={ghost.onSolid}
          syncLabel={ghost.syncLabel}
          {...(ghost.names ? { names: ghost.names } : {})}
        />
      ) : null}

      {variant !== 'preview' && !minimal ? (
        <Minimap
          ref={minimapRef}
          index={index}
          leader={ghost ? undefined : leaderCar}
          focus={mode.kind === 'car' ? mode.car : null}
          section={ghost?.section ?? null}
          ghostCar={ghostCar}
        />
      ) : null}

      {minimal ? null : (
        <div className="lower-third" ref={lowerRef}>
          {fastestFlash ? (
            <div
              className="fastest-flash"
              data-testid="fastest-lap-flash"
              key={`${fastestFlash.car}-${fastestFlash.at}`}
              data-at={fastestFlash.at}
              style={flashStyle(overlay.t, fastestFlash.at)}
              role="status"
            >
              <span className="fastest-flash__tag">Fastest lap</span>
              <span className="fastest-flash__code">
                {shortCode(index.cars[fastestFlash.car]?.name ?? '')}
              </span>
              <span className="fastest-flash__name">{index.cars[fastestFlash.car]?.name}</span>
              <span className="fastest-flash__time">{formatLapTime(fastestFlash.time)}</span>
              <span className="fastest-flash__lap">Lap {fastestFlash.lap}</span>
            </div>
          ) : null}
          {penaltyFlash.length > 0 ? (
            <div
              className="fastest-flash penalty-flash"
              data-testid="penalty-flash"
              key={`penalty-${penaltyFlash[0]!.car}-${penaltyFlash[0]!.at}`}
              data-at={penaltyFlash[0]!.at}
              style={flashStyle(overlay.t, penaltyFlash[0]!.at)}
              role="status"
            >
              <span className="fastest-flash__tag penalty-flash__tag">
                {penaltyFlash.every((p) => p.source === 'stewards')
                  ? 'Steward penalty'
                  : penaltyFlash.every((p) => p.source === 'track_limits')
                    ? 'Track limits'
                    : 'Penalties'}
              </span>
              {penaltyFlash.map((p) => (
                <span
                  key={`${p.car}-${p.at}`}
                  className="penalty-flash__entry"
                  data-testid="penalty-entry"
                  data-at={p.at}
                  style={flashStyle(overlay.t, p.at)}
                >
                  <span className="fastest-flash__code">{code(p.car)}</span>
                  {penaltyFlash.length === 1 ? (
                    <span className="fastest-flash__name">{index.cars[p.car]?.name}</span>
                  ) : null}
                  <span className="fastest-flash__time penalty-flash__time">
                    {formatPenalty(p.time)}
                  </span>
                  <span className="fastest-flash__lap">
                    {p.source === 'stewards' ? 'From the start' : `Lap ${p.lap}`}
                  </span>
                </span>
              ))}
            </div>
          ) : null}
          {contactFlash ? (
            <div
              className="fastest-flash contact-flash"
              data-testid="contact-flash"
              key={`contact-${contactFlash.car}-${contactFlash.other}-${contactFlash.at}`}
              role="status"
              aria-label={`Contact: ${index.cars[contactFlash.car]?.name ?? ''} hit ${index.cars[contactFlash.other]?.name ?? ''}`}
            >
              <span className="fastest-flash__tag contact-flash__tag">Contact</span>
              <span className="fastest-flash__code" title={index.cars[contactFlash.car]?.name}>
                {code(contactFlash.car)}
              </span>
              <span className="contact-flash__hit">hit</span>
              <span className="fastest-flash__code" title={index.cars[contactFlash.other]?.name}>
                {code(contactFlash.other)}
              </span>
            </div>
          ) : null}
        </div>
      )}

      {variant !== 'preview' ? (
        <PlaybackBar
          minimal={minimal}
          clock={clock}
          index={index}
          mode={mode}
          onMode={setMode}
          onSeek={seek}
          compact={variant === 'compact'}
          onToggle={toggle}
          onRestart={restart}
          {...(syncMarks ? { extraMarks: syncMarks } : {})}
        />
      ) : (
        <button
          type="button"
          className="icon-btn icon-btn--overlay stage__preview-toggle"
          onClick={toggle}
          data-testid="preview-toggle"
          data-state={playing ? 'playing' : 'paused'}
          aria-label={playing ? 'Pause the preview' : 'Play the preview'}
          {...tip(playing ? 'Pause the preview' : 'Play the preview', { delay: 'long' })}
        >
          <PlayGlyph playing={playing} />
        </button>
      )}

      {error ? (
        <div className="stage__error" role="alert">
          <WarningOctagon className="state__glyph" aria-hidden="true" />
          <strong className="state__title">Race view did not start</strong>
          <span className="state__detail">{error}</span>
          <span className="state__detail">
            Needs WebGL: a current Chrome, Edge, Firefox or Safari
          </span>
        </div>
      ) : !ready ? (
        <div className="stage__loading visually-hidden" aria-live="polite">
          Warming up the track
        </div>
      ) : null}
    </div>
  );
}

function LapChip({ lap, single }: { lap: LapCounter; single: boolean }) {
  return (
    <div className="stage-lap" data-testid="lap-counter" aria-live="off">
      {lap.finished && !single ? (
        'Finish'
      ) : (
        <>
          <span className="stage-lap__label">Lap</span>
          <span className="stage-lap__num">
            {lap.lap}
            <span className="stage-lap__of">/{lap.laps}</span>
          </span>
        </>
      )}
    </div>
  );
}
