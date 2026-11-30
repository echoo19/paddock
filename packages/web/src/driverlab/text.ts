/**
 * The lab's figures in words: a configuration as a reader would say it, gaps as signed percents,
 * counts with their units. Pure functions.
 */
import type {
  GapFigure,
  InputGroup,
  LabJob,
  LabTrainConfig,
  NetworkShape,
  RunCount,
  ScoringTrack,
} from './types';

export const GROUP_LABEL: Record<InputGroup, string> = {
  car_dynamics: 'car dynamics',
  line: 'racing line',
  profile: 'speed profile',
  landmarks: 'landmarks',
  cars: 'nearby cars',
  tires: 'tire wear',
};

export const ALL_GROUPS: InputGroup[] = [
  'car_dynamics',
  'line',
  'profile',
  'landmarks',
  'cars',
  'tires',
];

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

/** "35 of 40". */
export const ofN = (c: Pick<RunCount, 'finished' | 'n'>) => `${c.finished} of ${c.n}`;

export const gapText = (g: GapFigure) => signedPct(g.median_pct);

/** "48 and 32", "a single layer of 32". */
export function widths(hidden: readonly number[]): string {
  return hidden.length === 1 ? `one layer of ${hidden[0]}` : `${hidden.join(' and ')}`;
}

/** Which input groups, in words: "every group", or the list, or "none beyond speed and command". */
export function groupsText(inputs: readonly InputGroup[]): string {
  if (inputs.length === ALL_GROUPS.length) return 'every input group';
  if (inputs.length === 0) return 'speed and the command alone';
  const names = ALL_GROUPS.filter((g) => inputs.includes(g)).map((g) => GROUP_LABEL[g]);
  return names.length === 1 ? names[0]! : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
}

/** "48 and 32 units, every input group, 5,987 parameters". */
export function networkText(n: NetworkShape): string {
  return `${widths(n.hidden)} units, ${groupsText(n.inputs)}, ${int(n.parameters)} parameters`;
}

const pct = (v: number) => `${Math.round(v * 100)}`;

/**
 * A configuration as sentences, one per part: the network, the DAgger schedule, the cars, the
 * tracks, the runs, the manners, the fit and the seed.
 */
export function configLines(
  c: LabTrainConfig,
  tracks: readonly ScoringTrack[],
): { k: string; v: string }[] {
  const nameOf = (id: string) => tracks.find((t) => t.track_id === id)?.name ?? id;
  const cars = [
    c.training_cars.reference ? 'the reference design' : null,
    c.training_cars.baselines ? 'the baseline entries' : null,
    c.training_cars.random_designs > 0
      ? count(c.training_cars.random_designs, 'random design')
      : null,
  ].filter((x): x is string => !!x);
  const trackParts = [
    c.tracks.public.length ? c.tracks.public.map(nameOf).join(', ') : null,
    c.tracks.generated > 0 ? count(c.tracks.generated, 'generated track') : null,
  ].filter((x): x is string => !!x);
  const share = c.race_share;
  const rc = c.race_cars ?? { min: 1, max: 4 };
  const runs =
    share === 0
      ? 'every run solo'
      : `${share === 1 ? 'every run a race' : `${pct(share)}% of runs races`}, with ${rc.min === rc.max ? rc.min : `${rc.min} to ${rc.max}`} other ${rc.max === 1 ? 'car' : 'cars'}`;
  const extras = [
    (c.noise ?? true) ? 'noise on' : 'no noise',
    (c.kicks ?? true) ? 'steering kicks on' : 'no kicks',
  ].join(', ');
  const m = c.manners;
  const sum = m.push + m.balanced + m.save_tires + m.defend || 1;
  const share100 = (v: number) => Math.round((v / sum) * 100);
  return [
    { k: 'Network', v: `${widths(c.hidden)} units over ${groupsText(c.inputs)}` },
    {
      k: 'DAgger',
      v: `${count(c.iterations, 'iteration')} of ${count(c.runs, 'run')}, ${count(c.laps, 'lap')} each`,
    },
    { k: 'Cars', v: cars.length ? cars.join(', ') : 'none' },
    { k: 'Tracks', v: trackParts.join(' and ') || 'none' },
    { k: 'Runs', v: `${runs}; ${extras}` },
    {
      k: 'Manners',
      v: `push ${share100(m.push)}, balanced ${share100(m.balanced)}, save the tires ${share100(m.save_tires)}, defend ${share100(m.defend)}`,
    },
    {
      k: 'Fit',
      v: `${count(c.fit.epochs, 'epoch')} an iteration, ${c.fit.final_epochs} at the end; learning rate ${sci(c.fit.lr_start)} to ${sci(c.fit.lr_end)}; batch ${c.fit.batch}`,
    },
    { k: 'Seed', v: String(c.seed) },
  ];
}

/** 0.003 -> "0.003", 0.00015 -> "1.5e-4". */
export function sci(v: number): string {
  if (v >= 0.001) return String(Number(v.toPrecision(3)));
  const e = Math.floor(Math.log10(v));
  return `${Number((v / 10 ** e).toPrecision(3))}e${e}`;
}

export const JOB_STATE: Record<LabJob['state'], string> = {
  finished: 'Finished',
  failed: 'Failed',
  stopped: 'Stopped',
};

/** "2 h 14 min", "38 min". */
export function duration(fromIso: string, toIso: string): string {
  const m = Math.max(0, Math.round((Date.parse(toIso) - Date.parse(fromIso)) / 60_000));
  const h = Math.floor(m / 60);
  return h ? `${h} h ${m % 60} min` : `${m} min`;
}

/** "14:02 UTC". */
export function clockUtc(iso: string | null): string {
  if (!iso) return '';
  const m = /T(\d{2}:\d{2})/.exec(iso);
  return m ? `${m[1]} UTC` : iso;
}

/** A model label as the leaderboard names the reference row. */
export const REFERENCE_NAME = 'The committed instinct';
