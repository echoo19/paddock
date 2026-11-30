/**
 * The lab's figures in words: gaps as signed percents, counts with their units, a run as a reader
 * would say it. Pure functions. A job's configuration comes in words from the bundle
 * (`config_words`, the server's labConfigWords), so the page and the record say it alike.
 */
import type { LabJob, LabNetwork, LabRun, ShowcaseLab } from './data';

export type InputGroup = LabNetwork['inputs'][number];

export const GROUP_LABEL: Record<InputGroup, string> = {
  car_dynamics: 'car dynamics',
  line: 'racing line',
  profile: 'speed profile',
  landmarks: 'landmarks',
  cars: 'nearby cars',
  tires: 'tire wear',
};

export const count = (n: number, one: string, many = `${one}s`) =>
  `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;

export const int = (n: number) => n.toLocaleString('en-US');

/** "+1.88%", "−0.43%", "0.00%". */
export function signedPct(v: number | null | undefined, digits = 2): string {
  if (v === null || v === undefined) return 'n/a';
  const r = Number(v.toFixed(digits));
  const sign = r > 0 ? '+' : r < 0 ? '−' : '';
  return `${sign}${Math.abs(r).toFixed(digits)}%`;
}

/** "+0.41 pts", the difference of two percents. */
export function signedPts(v: number | null | undefined, digits = 2): string {
  if (v === null || v === undefined) return 'n/a';
  return `${signedPct(v, digits).replace('%', '')} pts`;
}

/** "35 of 40". */
export const ofN = (finished: number, n: number) => `${finished} of ${n}`;

/** "48 and 32", "one layer of 32". */
export function widths(hidden: readonly number[]): string {
  return hidden.length === 1 ? `one layer of ${hidden[0]}` : `${hidden.join(' and ')}`;
}

/** A setting line of `config_words` ("Network: 16 x 8 ...") as its name and its value. */
export function configLine(line: string): { k: string; v: string } {
  const at = line.indexOf(': ');
  return at > 0 ? { k: line.slice(0, at), v: line.slice(at + 2) } : { k: '', v: line };
}

export const JOB_STATE: Record<LabJob['state'], string> = {
  queued: 'Queued',
  running: 'Running',
  done: 'Finished',
  failed: 'Failed',
  stopped: 'Stopped',
};

/** A job that ended without its weights: failed, stopped, or never finished before the close. */
export const endedEarly = (j: LabJob) => j.state !== 'done';

/** "2 h 14 min", "38 min", "under a minute". */
export function duration(fromIso: string, toIso: string | null): string {
  if (!toIso) return '';
  const s = Math.max(0, (Date.parse(toIso) - Date.parse(fromIso)) / 1000);
  if (s < 60) return 'under a minute';
  const m = Math.round(s / 60);
  const h = Math.floor(m / 60);
  return h ? `${h} h ${m % 60} min` : `${m} min`;
}

/** "14:02 UTC". */
export function clockUtc(iso: string | null): string {
  if (!iso) return '';
  const m = /T(\d{2}:\d{2})/.exec(iso);
  return m ? `${m[1]} UTC` : iso;
}

/** A run in a line: "P3, 5:42.118", "retired on lap 2", "3 laps, best 1:02.797". */
export function runText(r: LabRun, lapTime: (s: number) => string): string {
  if (r.status !== 'finished') return `retired on lap ${r.laps_completed + 1}`;
  if (r.position !== null) return `P${r.position}, ${lapTime(r.total_time_s)}`;
  return r.best_lap_s !== null ? `best lap ${lapTime(r.best_lap_s)}` : lapTime(r.total_time_s);
}

/** A track's name in the bundle, from the scoring set or the public tracks. */
export function trackName(index: ShowcaseLab, id: string): string {
  return (
    [...index.scoring_set.tracks, ...index.scoring_set.public_tracks].find((t) => t.track_id === id)
      ?.name ?? id
  );
}

/** "Design 1" for `score-01`. */
export function designName(id: string): string {
  const m = /^score-(\d+)$/.exec(id);
  return m ? `Design ${Number(m[1])}` : id;
}

/** The field a scored race is run behind, in words: "Optimizer 20, Reference and Random". */
export function fieldText(index: ShowcaseLab): string {
  const names = index.field.map((f) => f.name);
  return names.length <= 1
    ? (names[0] ?? 'no other car')
    : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
}

/** The committed instinct, as the leaderboard names the reference row. */
export const REFERENCE_NAME = 'The committed instinct';
