/**
 * The lab bundle's data, read at one boundary as the showcase's is (src/showcase/data.ts): exactly
 * what `gt3 lab export` writes (schemas/showcase-lab.schema.json and showcase-lab-entry.schema.json,
 * their types generated into @gt3/shared). Each document is checked for the shape the page relies on
 * and narrowed once, through script tags only, so the page runs from disk with no request beyond its
 * own folder:
 *
 *   data/lab-index.js         put('lab-index', ShowcaseLab)
 *   data/lab-<lab_id>.js      put('lab/<lab_id>', ShowcaseLabEntry)
 *   data/lab-reference.js     put('lab/reference', ShowcaseLabEntry), the reference row's
 *   data/replay-<run_id>.js   put('replay/<run_id>', Replay)
 */
import {
  FLAG,
  interpolateCar,
  type LabSummary,
  type Replay,
  type ShowcaseLab,
  type ShowcaseLabEntry,
  type ShowcaseLabReplay,
  type ShowcaseLabRow,
} from '@gt3/shared';
import { ensureRegistry, loadKey } from '../showcase/registry';
import { narrowReplay, ShowcaseDataError } from '../showcase/data';

export type {
  LabJob,
  LabNetwork,
  LabPractice,
  LabProgress,
  LabRun,
  LabSummary,
  ShowcaseAgentStep,
  ShowcaseLab,
  ShowcaseLabEntry,
  ShowcaseLabJob,
  ShowcaseLabLayer,
  ShowcaseLabReplay,
  ShowcaseLabRow,
  ShowcaseLabTrackRow,
} from '@gt3/shared';

/** The page's name for a row and its document: the lab's id, or `reference` for the reference row. */
export type RowKey = string;
export const REFERENCE_KEY = 'reference';
export const rowKey = (row: Pick<ShowcaseLabRow, 'lab_id'>): RowKey => row.lab_id ?? REFERENCE_KEY;

/** Which figures a view shows: the scoring set's, or the public tracks' (reported apart). */
export type FigureSet = 'scoring' | 'public';

/** A row's figures on one set, with the number of runs under each median. */
export interface SetFigures {
  summary: LabSummary;
  raceGapN: number;
  soloGapN: number;
}

export function figuresOf(row: ShowcaseLabRow, set: FigureSet): SetFigures | null {
  const summary = set === 'scoring' ? row.scoring : row.public;
  if (!summary || !row.gap_counts) return null;
  const n = row.gap_counts[set];
  return { summary, raceGapN: n.race, soloGapN: n.solo };
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

function need(cond: unknown, what: string, reason: string): asserts cond {
  if (!cond) throw new ShowcaseDataError(what, reason);
}

function narrowRow(raw: unknown, what: string): ShowcaseLabRow {
  need(isObj(raw), what, 'has a row that is not a document');
  need(
    raw.kind === 'entry' || raw.kind === 'reference',
    what,
    `has a row of kind ${String(raw.kind)}`,
  );
  const name = typeof raw.lab_id === 'string' ? raw.lab_id : REFERENCE_KEY;
  if (raw.kind === 'entry') {
    need(typeof raw.lab_id === 'string', what, 'has an entry without a lab id');
    need(typeof raw.model === 'string', what, `entry ${name} has no model`);
  } else need(raw.lab_id === null, what, 'has a reference row with a lab id');
  need(typeof raw.document === 'string', what, `row ${name} has no document`);
  need(typeof raw.submitted === 'boolean', what, `row ${name} does not say if it submitted`);
  if (raw.submitted)
    need(
      isObj(raw.scoring) && isObj(raw.public) && isObj(raw.gap_counts),
      what,
      `row ${name} is scored without its figures`,
    );
  return raw as unknown as ShowcaseLabRow;
}

export function narrowLabIndex(raw: unknown): ShowcaseLab {
  const what = 'The lab index';
  need(isObj(raw), what, 'is not a document');
  need(raw.format === 'gt3-showcase-lab-1', what, `has format ${String(raw.format)}`);
  need(Array.isArray(raw.leaderboard), what, 'has no leaderboard');
  need(
    isObj(raw.scoring_set) &&
      Array.isArray(raw.scoring_set.tracks) &&
      Array.isArray(raw.scoring_set.designs),
    what,
    'has no scoring set',
  );
  need(Array.isArray(raw.field), what, 'has no race field');
  const rows = (raw.leaderboard as unknown[]).map((r) => narrowRow(r, what));
  need(
    rows.filter((r) => r.kind === 'reference').length === 1,
    what,
    'has no single reference row',
  );
  return raw as unknown as ShowcaseLab;
}

export function narrowLabEntry(raw: unknown, key: RowKey): ShowcaseLabEntry {
  const what = key === REFERENCE_KEY ? 'The reference row' : `Lab ${key}`;
  need(isObj(raw), what, 'is not a document');
  need(raw.format === 'gt3-showcase-lab-entry-1', what, `has format ${String(raw.format)}`);
  for (const k of ['jobs', 'layers', 'tracks', 'replays'])
    need(Array.isArray(raw[k]), what, `${k} is missing`);
  if (key === REFERENCE_KEY) need(raw.kind === 'reference', what, `is of kind ${String(raw.kind)}`);
  else {
    need(raw.kind === 'entry', what, `is of kind ${String(raw.kind)}`);
    need(isObj(raw.lab) && raw.lab.lab_id === key, what, 'holds another lab');
    need(isObj(raw.agent) && Array.isArray(raw.agent.steps), what, 'has no steps');
  }
  return raw as unknown as ShowcaseLabEntry;
}

export interface LabSource {
  index(): Promise<ShowcaseLab>;
  entry(row: ShowcaseLabRow): Promise<ShowcaseLabEntry>;
  replay(runId: string, file: string): Promise<Replay>;
  /** What is already in memory: `lab-index`, `lab/<key>`, `replay/<run>`. */
  peek(key: string): unknown;
}

export const INDEX_KEY = 'lab-index';

/** Reads the lab bundle whose root is at `base`, relative to the page. */
export function labSource(base = ''): LabSource {
  const memo = new Map<string, Promise<unknown>>();
  const settled = new Map<string, unknown>();
  const once = <T>(key: string, file: string, narrow: (raw: unknown) => T): Promise<T> => {
    let p = memo.get(key) as Promise<T> | undefined;
    if (!p) {
      p = loadKey(key, file, base).then(narrow);
      memo.set(key, p);
      p.then(
        (v) => settled.set(key, v),
        () => memo.delete(key),
      );
    }
    return p;
  };
  return {
    peek: (key) => {
      if (settled.has(key)) return settled.get(key);
      if (key === INDEX_KEY) {
        // The page's HTML loads the index before the app, so the first render has it.
        const reg = ensureRegistry();
        if (!(INDEX_KEY in reg.d)) return undefined;
        try {
          const v = narrowLabIndex(reg.d[INDEX_KEY]);
          settled.set(key, v);
          memo.set(key, Promise.resolve(v));
          return v;
        } catch {
          return undefined;
        }
      }
      return undefined;
    },
    index: () => once(INDEX_KEY, 'data/lab-index.js', narrowLabIndex),
    entry: (row) => {
      const key = rowKey(row);
      return once(`lab/${key}`, row.document, (raw) => narrowLabEntry(raw, key));
    },
    replay: (runId, file) => once(`replay/${runId}`, file, (raw) => narrowReplay(raw, runId)),
  };
}

/** A car's index in a replay by its id. */
export function carIndex(replay: Replay, carId: string, what: string): number {
  const i = replay.cars.findIndex((c) => c.car_id === carId);
  need(i >= 0, what, `has no car ${carId}`);
  return i;
}

/**
 * The scored race with the standard driver's car of the same race laid over it as one more car,
 * last: its frames from the ghost's replay (held at its last frame when the race runs longer, cut
 * when it runs shorter), none of its events, so it is drawn and never raced. Its name says what
 * it is.
 */
export function withGhost(race: Replay, ghost: Replay, ghostCar: number): Replay {
  const stride = race.channels.length;
  need(ghost.channels.length === stride, 'The ghost race', 'has other channels than the race');
  need(Math.abs(ghost.dt_s - race.dt_s) < 1e-9, 'The ghost race', 'has another frame rate');
  const src = ghost.frames[ghostCar];
  need(Array.isArray(src) && src.length > 0, 'The ghost race', `has no car ${ghostCar}`);
  const have = Math.floor(src.length / stride);
  const frames: number[] = new Array<number>(race.frame_count * stride);
  for (let f = 0; f < race.frame_count; f++) {
    const from = Math.min(f, have - 1) * stride;
    for (let c = 0; c < stride; c++) frames[f * stride + c] = src[from + c]!;
  }
  const car = ghost.cars[ghostCar]!;
  return {
    ...race,
    cars: [...race.cars, { ...car, car_id: `${car.car_id}#ghost`, name: 'Standard driver' }],
    frames: [...race.frames, frames],
  };
}

/**
 * Where the standard driver's ghost is against the network at time `t`, in a line, from the two
 * cars' recorded race progress (laps times the length plus the distance along the centerline):
 * "Standard driver 84 m ahead", "... 12 m behind", "Level with the standard driver"; once either
 * car has retired or finished, that instead, as a distance after it means nothing.
 */
export function ghostGapText(replay: Replay, net: number, ghost: number, t: number): string {
  const g = ghostGap(replay, net, ghost, t);
  if (g.kind === 'done')
    return `The ${g.who === 'network' ? 'network' : 'standard driver'} has ${g.what}`;
  if (g.m === 0) return 'Level with the standard driver';
  return `Standard driver ${Math.abs(g.m).toLocaleString('en-US')} m ${g.m > 0 ? 'ahead' : 'behind'}`;
}

/**
 * The same as a figure, for the instinct panel's readout: metres the ghost is ahead (positive) or
 * behind, or which car is done and how.
 */
export type GhostGap =
  | { kind: 'gap'; m: number }
  | { kind: 'done'; who: 'network' | 'standard'; what: 'retired' | 'finished' };

export function ghostGap(replay: Replay, net: number, ghost: number, t: number): GhostGap {
  const a = interpolateCar(replay, net, t);
  const b = interpolateCar(replay, ghost, t);
  if (a.flags & FLAG.retired) return { kind: 'done', who: 'network', what: 'retired' };
  if (b.flags & FLAG.retired) return { kind: 'done', who: 'standard', what: 'retired' };
  if (a.flags & FLAG.finished) return { kind: 'done', who: 'network', what: 'finished' };
  if (b.flags & FLAG.finished) return { kind: 'done', who: 'standard', what: 'finished' };
  return { kind: 'gap', m: Math.round((b.progress_cm - a.progress_cm) / 100) };
}

/** A gap as the panel prints it: "84 m ahead", "12 m behind", "Level", "Retired". */
export function ghostGapShort(g: GhostGap): { value: string; who: string } {
  if (g.kind === 'done')
    return {
      value: g.what === 'retired' ? 'Retired' : 'Finished',
      who: g.who === 'network' ? 'Network' : 'Ghost',
    };
  if (g.m === 0) return { value: 'Level', who: 'Ghost' };
  return {
    value: `${Math.abs(g.m).toLocaleString('en-US')} m ${g.m > 0 ? 'ahead' : 'behind'}`,
    who: 'Ghost',
  };
}

/** The scored race with its ghost, as the stage plays it: the network named, the ghost laid over. */
export function mergeRace(
  race: Pick<ShowcaseLabReplay, 'car_id' | 'ghost_car_id'>,
  loaded: readonly [Replay, Replay],
): { replay: Replay; car: number; ghost: number } {
  const car = carIndex(loaded[0], race.car_id, 'The scored race');
  const ghostCar = carIndex(loaded[1], race.ghost_car_id, 'The ghost race');
  const race0 = {
    ...loaded[0],
    cars: loaded[0].cars.map((c, i) => (i === car ? { ...c, name: 'Network' } : c)),
  };
  const replay = withGhost(race0, loaded[1], ghostCar);
  return { replay, car, ghost: replay.cars.length - 1 };
}
