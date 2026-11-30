/**
 * The lab's figures in words: gaps as signed percents, counts with their units, a run as a reader
 * would say it. Pure functions. A job's configuration comes in words from the bundle
 * (`config_words`, the server's labConfigWords), so the page and the record say it alike.
 */
import type {
  LabJob,
  LabNetwork,
  LabRun,
  LabSummary,
  ShowcaseLab,
  ShowcaseLabReplay,
  ShowcaseLabRow,
} from './data';
import { rowKey, type RowKey } from './data';
import { entryOf } from '../showcase/entry';
import { REFERENCE_LIVERY, toneLiveries } from '../showcase/livery';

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

const WORDS = [
  'no',
  'one',
  'two',
  'three',
  'four',
  'five',
  'six',
  'seven',
  'eight',
  'nine',
  'ten',
  'eleven',
  'twelve',
];

/** "three", "ten", "14": a small count in words, as prose says it. */
export const words = (n: number) => WORDS[n] ?? int(n);

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** "1st", "2nd", "3rd", "11th", "22nd". */
export function ordinal(n: number): string {
  const t = n % 100;
  const u = n % 10;
  const s = t >= 11 && t <= 13 ? 'th' : u === 1 ? 'st' : u === 2 ? 'nd' : u === 3 ? 'rd' : 'th';
  return `${n}${s}`;
}

/** A rank as the board says it: "1st", "Tied 2nd"; null for a row with no rank. */
export function rankText(row: { rank: number | null; tied: boolean }): string | null {
  if (row.rank === null) return null;
  return row.tied ? `Tied ${ordinal(row.rank)}` : ordinal(row.rank);
}

/**
 * The leaderboard's opening, from the bundle alone: the budget only when every lab had the same
 * one, how many of the labs submitted a network, and what each submitted network drove.
 */
export function openingText(index: ShowcaseLab): string[] {
  const { total, submitted } = index.labs;
  const size = index.scoring_set.size;
  const budget =
    index.budgets_equal && index.budget_laps !== null
      ? `Each lab had a training budget of ${int(index.budget_laps)} laps.`
      : 'The labs had budgets of their own; each dashboard gives its lab’s.';
  const subs =
    submitted === total
      ? total === 1
        ? 'It submitted a network.'
        : `All ${words(total)} submitted a network.`
      : submitted === 0
        ? `None of the ${words(total)} submitted a network.`
        : `${cap(words(submitted))} of ${words(total)} submitted a network.`;
  const drove =
    submitted === 0
      ? null
      : `${submitted === 1 ? 'It' : 'Each submitted network'} then drove the same ${words(size.designs)} cars on ${words(size.tracks)} ${size.tracks === 1 ? 'track' : 'tracks'} no agent saw: ${count(size.solo_runs, 'solo run')} and ${count(size.races, 'race')} from the back of the grid.`;
  return [
    `Each agent, alone, guided the training of one driver network. ${budget}`,
    [subs, drove].filter(Boolean).join(' '),
  ];
}

/**
 * A scored race pair's outcome against the standard driver, in words: the gap when both covered
 * the same distance, the lap deficit when one was lapped, or null when either did not finish.
 */
export function pairGapText(gapPct: number | null, lapDeficit: number | null): string | null {
  if (gapPct !== null) return `${signedPct(gapPct)} to the standard driver`;
  if (lapDeficit === null || lapDeficit === 0) return null;
  const n = Math.abs(lapDeficit);
  return lapDeficit > 0
    ? `${count(n, 'lap')} down on the standard driver, no gap`
    : `the standard driver ${count(n, 'lap')} down, no gap`;
}

/** A kept race's outcome in a line: its place or retirement, and its gap or lap deficit. */
export function keptRaceText(r: ShowcaseLabReplay): string {
  const place =
    r.network.status === 'finished'
      ? `P${r.network.position}`
      : `Retired on lap ${r.network.laps_completed + 1}`;
  const vs = pairGapText(r.gap_pct, r.lap_deficit);
  return vs ? `${place}, ${vs}` : place;
}

/** A race median's count line: "n 5", with the pairs left out for unequal distance after it. */
export function raceCountText(s: Pick<LabSummary, 'race_gap_count' | 'races_unequal_distance'>) {
  return {
    n: `n ${s.race_gap_count}`,
    unequal:
      s.races_unequal_distance > 0 ? `${s.races_unequal_distance} at unequal distance` : null,
  };
}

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

/**
 * A track's name on the page: a scoring track is "Track 1", "Track 2", ... in the scoring set's
 * order (its generated name is a seed, which says nothing to a reader; it stays in `trackSeed`), a
 * public track its own name.
 */
export function trackName(index: ShowcaseLab, id: string): string {
  const i = index.scoring_set.tracks.findIndex((t) => t.track_id === id);
  if (i >= 0) return `Track ${i + 1}`;
  return index.scoring_set.public_tracks.find((t) => t.track_id === id)?.name ?? id;
}

/** A document's track rows with the page's names for them (`trackName`). */
export function namedTracks<T extends { track_id: string; name: string }>(
  index: ShowcaseLab,
  tracks: readonly T[],
): T[] {
  return tracks.map((t) => ({ ...t, name: trackName(index, t.track_id) }));
}

/** A scoring track's generated name, for a tooltip; null for a public track. */
export function trackSeed(index: ShowcaseLab, id: string): string | null {
  return index.scoring_set.tracks.find((t) => t.track_id === id)?.name ?? null;
}

/**
 * Each row's network car colour on the races, by row key: an entry's tone (two rows of one entry a
 * lightness step apart, in board order), the reference row's network a neutral light grey.
 */
export function labTones(index: Pick<ShowcaseLab, 'leaderboard'>): Map<RowKey, string> {
  const out = toneLiveries(
    index.leaderboard
      .filter((r) => r.kind === 'entry')
      .map((r) => ({ key: rowKey(r), tone: entryOf(r.model ?? '', r.harness).tone })),
  );
  for (const r of index.leaderboard)
    if (r.kind === 'reference') out.set(rowKey(r), REFERENCE_LIVERY);
  return out;
}

/** One row's network car colour, or null to keep its livery (an entry of an unknown model). */
export function labCarColor(
  index: Pick<ShowcaseLab, 'leaderboard'>,
  row: Pick<ShowcaseLabRow, 'lab_id'>,
): string | null {
  return labTones(index).get(rowKey(row)) ?? null;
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

/** "32 × 16": a network's hidden widths as a figure. */
export const shape = (hidden: readonly number[]) => hidden.join(' × ');

/** A span of seconds as a tile's figure and unit: 5.6 s, 38 min, 2.2 h. */
export function spanParts(s: number): { value: string; unit: string } {
  if (s < 60) return { value: s < 10 ? s.toFixed(1) : String(Math.round(s)), unit: 's' };
  if (s < 3600) return { value: String(Math.round(s / 60)), unit: 'min' };
  return { value: (s / 3600).toFixed(1), unit: 'h' };
}

/** A kept race's outcome as figures: each car's place or retirement, and the gap between them. */
export function raceFigures(r: ShowcaseLabReplay): {
  network: string;
  standard: string;
  gap: string | null;
} {
  const place = (x: ShowcaseLabReplay['network']) =>
    x.status === 'finished' ? `P${x.position}` : `Retired, lap ${x.laps_completed + 1}`;
  const gap =
    r.gap_pct !== null
      ? signedPct(r.gap_pct)
      : r.lap_deficit
        ? r.lap_deficit > 0
          ? `${count(r.lap_deficit, 'lap')} down`
          : `${count(-r.lap_deficit, 'lap')} up`
        : null;
  return { network: place(r.network), standard: place(r.standard), gap };
}
