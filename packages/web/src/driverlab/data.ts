/**
 * The lab bundle's data, read at one boundary as the showcase's is (src/showcase/data.ts): each
 * document is checked for the shape the page relies on and narrowed once, through script tags only,
 * so the page runs from disk with no request beyond its own folder.
 */
import type { Replay } from '@gt3/shared';
import { ensureRegistry, loadKey } from '../showcase/registry';
import { narrowReplay, ShowcaseDataError } from '../showcase/data';
import type { LabDoc, LabIndex, LabRow } from './types';

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

function need(cond: unknown, what: string, reason: string): asserts cond {
  if (!cond) throw new ShowcaseDataError(what, reason);
}

function narrowRow(raw: unknown, what: string): LabRow {
  need(isObj(raw), what, 'has a row that is not a document');
  need(
    raw.kind === 'entry' || raw.kind === 'reference',
    what,
    `has a row of kind ${String(raw.kind)}`,
  );
  need(typeof raw.model === 'string', what, 'has a row without its model');
  need(
    raw.state === 'scored' || raw.state === 'not_submitted',
    what,
    `has a row in state ${String(raw.state)}`,
  );
  if (raw.kind === 'entry') {
    need(typeof raw.lab_id === 'string', what, 'has an entry without a lab id');
    need(typeof raw.document === 'string', what, `entry ${String(raw.lab_id)} has no document`);
  }
  if (raw.state === 'scored')
    need(
      isObj(raw.scoring),
      what,
      `row ${typeof raw.lab_id === 'string' ? raw.lab_id : 'reference'} is scored without its figures`,
    );
  return raw as unknown as LabRow;
}

export function narrowLabIndex(raw: unknown): LabIndex {
  const what = 'The lab index';
  need(isObj(raw), what, 'is not a document');
  need(raw.format === 'gt3-showcase-lab-1', what, `has format ${String(raw.format)}`);
  need(Array.isArray(raw.rows), what, 'has no leaderboard rows');
  need(isObj(raw.scoring) && Array.isArray(raw.scoring.tracks), what, 'has no scoring set');
  for (const r of raw.rows as unknown[]) narrowRow(r, what);
  need(narrowRow(raw.reference, what).kind === 'reference', what, 'has no reference row');
  return raw as unknown as LabIndex;
}

export function narrowLabDoc(raw: unknown, labId: string): LabDoc {
  const what = `Lab ${labId}`;
  need(isObj(raw), what, 'is not a document');
  need(raw.format === 'gt3-showcase-lab-entry-1', what, `has format ${String(raw.format)}`);
  need(raw.lab_id === labId, what, `holds lab ${String(raw.lab_id)}`);
  for (const k of ['jobs', 'practices', 'steps'])
    need(Array.isArray(raw[k]), what, `${k} is missing`);
  return raw as unknown as LabDoc;
}

export interface LabSource {
  index(): Promise<LabIndex>;
  lab(row: LabRow): Promise<LabDoc>;
  replay(runId: string, file: string): Promise<Replay>;
  /** What is already in memory: `index`, `lab/<id>`, `replay/<run>`. */
  peek(key: string): unknown;
}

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
      if (key === 'index') {
        const reg = ensureRegistry();
        if (!('index' in reg.d)) return undefined;
        try {
          const v = narrowLabIndex(reg.d.index);
          settled.set(key, v);
          memo.set(key, Promise.resolve(v));
          return v;
        } catch {
          return undefined;
        }
      }
      return undefined;
    },
    index: () => once('index', 'data/index.js', narrowLabIndex),
    lab: (row) => {
      if (!row.lab_id || !row.document)
        return Promise.reject(new Error('The reference row has no record'));
      const id = row.lab_id;
      return once(`lab/${id}`, row.document, (raw) => narrowLabDoc(raw, id));
    },
    replay: (runId, file) => once(`replay/${runId}`, file, (raw) => narrowReplay(raw, runId)),
  };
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
