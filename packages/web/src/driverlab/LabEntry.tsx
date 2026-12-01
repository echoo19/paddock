/**
 * A row's dashboard (SPEC "The driver lab", The lab bundle; DESIGN.md section 19), on the dashboard
 * shell: a back button, the Steps control, and nothing else in the chrome. It leads with its scored
 * race, playing from its first frame: the network's car against the standard driver's ghost of the
 * same race, the minimal tower, the instinct beside it. Then the KPI tiles (races finished, the
 * median gaps with their counts, the budget, the network), then the charts: the gap by track
 * against the committed instinct, the training record, the budget by job, the network, and the
 * jobs, each opening its configuration. The steps open over it in the popup player.
 *
 * The reference row's (the committed instinct) has the same lead, its figures by track and its
 * network; a lab that never submitted leads with how it closed, on its session's timeline.
 */
import { useState } from 'react';
import { ArrowsOut, ListBullets } from '@phosphor-icons/react';
import { ActivityList, type ActivityItem } from '../dash/ActivityList';
import { DashCell, DashGrid, DashShell } from '../dash/DashShell';
import { Kpi, KpiRow } from '../dash/Kpi';
import { Label } from '../dash/Term';
import { tip } from '../interact/Tooltip';
import { EntryTag, entryOf } from '../showcase/entry';
import { BudgetDonut, GapChart, NetworkChart, TrainingRecord } from './charts';
import {
  rowKey,
  type LabSource,
  type ShowcaseLab,
  type ShowcaseLabEntry,
  type ShowcaseLabJob,
  type ShowcaseLabReplay,
  type ShowcaseLabRow,
} from './data';
import { RacePanel } from './RacePanel';
import { labHref } from './route';
import { secondsAt, Session, sessionClock, sessionSpan } from './Session';
import { StepsPlayer } from './LabSteps';
import {
  clockUtc,
  configLine,
  count,
  designName,
  int,
  JOB_STATE,
  rankText,
  shape,
  signedPct,
  labCarColor,
  namedTracks,
  spanParts,
  trackName,
  trackSeed,
} from './text';

type Lab = NonNullable<ShowcaseLabEntry['lab']>;

/** The colour the entry's marks are drawn in: its tone, or ink for a model with none. */
export function toneOf(row: Pick<ShowcaseLabRow, 'kind' | 'model' | 'harness'>): string {
  if (row.kind === 'reference') return 'var(--series-1)';
  const t = entryOf(row.model ?? '', row.harness).tone;
  return t ? (TONES[t - 1] ?? 'var(--ink)') : 'var(--ink)';
}

const TONES = [
  'var(--entry-1)',
  'var(--entry-2)',
  'var(--entry-3)',
  'var(--entry-4)',
  'var(--entry-5)',
  'var(--entry-6)',
];

/** The kept race the dashboard plays first: the scoring set's, else any. */
export function leadRace(doc: ShowcaseLabEntry): ShowcaseLabReplay | null {
  return doc.replays.find((r) => r.set === 'scoring') ?? doc.replays[0] ?? null;
}

/** The reference row's mark: the ring the charts draw it with. */
export function RefMark() {
  return <span className="lab-ref-dot" aria-hidden="true" />;
}

/** Who the dashboard is of, and where it ranks. */
function Identity({ row, index }: { row: ShowcaseLabRow; index: ShowcaseLab }) {
  const ranked = index.leaderboard.filter((r) => r.rank !== null).length;
  return (
    <div className="le-id" data-testid="lab-entry-title">
      {row.kind === 'reference' ? (
        <span className="le-id__ref">
          <RefMark />
          Committed instinct
        </span>
      ) : (
        <EntryTag entry={entryOf(row.model ?? '', row.harness)} className="le-id__entry" compact />
      )}
      <span className="le-rank" data-testid="lab-rank">
        {row.kind === 'reference' ? (
          <Label def="The driver’s own network, scored on the same runs as every entry: no entry, no rank.">
            Reference
          </Label>
        ) : row.rank !== null ? (
          <>
            <span className="le-rank__v">{rankText(row)}</span>
            <span className="le-rank__of">of {ranked}</span>
          </>
        ) : (
          <span className="le-rank__v le-rank__v--none">Not submitted</span>
        )}
      </span>
    </div>
  );
}

/** A scoring track's generated name, in the tooltip of its "Track 1". */
function seedTip(index: ShowcaseLab, id: string) {
  const seed = trackSeed(index, id);
  return seed ? tip(seed, { delay: 'quick' }) : {};
}

function RaceCaption({ race, index }: { race: ShowcaseLabReplay; index: ShowcaseLab }) {
  return (
    <span className="le-race" data-testid="lab-hero-race">
      <span {...seedTip(index, race.track_id)}>{trackName(index, race.track_id)}</span>
      <span className="le-race__d">{designName(race.design_id)}</span>
    </span>
  );
}

export function LabEntry({
  row,
  doc,
  index,
  source,
  stepsOpen = false,
  step,
  onStep,
  onCloseSteps,
}: {
  row: ShowcaseLabRow;
  doc: ShowcaseLabEntry;
  index: ShowcaseLab;
  source: LabSource;
  stepsOpen?: boolean;
  step?: number | undefined;
  onStep?: (step: number) => void;
  onCloseSteps?: () => void;
}) {
  const key = rowKey(row);
  const lab = doc.lab;
  const tone = toneOf(row);
  const race = row.submitted ? leadRace(doc) : null;
  const steps = doc.agent?.steps.length ?? 0;
  const entry = row.kind === 'entry' ? entryOf(row.model ?? '', row.harness) : null;
  const controls = (
    <>
      {index.demonstration ? (
        <span
          className="fs-ctl fs-quiet"
          tabIndex={0}
          data-testid="lab-demonstration"
          {...tip('Scripted demonstration: the mock agent played these labs, not a model.', {
            delay: 'quick',
          })}
        >
          Demo
        </span>
      ) : null}
      {lab ? (
        <a
          className="fs-ctl"
          href={labHref({ view: 'steps', lab: key })}
          data-testid="lab-tab-steps"
          aria-label={`Steps, ${steps}`}
          {...tip('Calls, results and reasoning', { delay: 'quick' })}
        >
          <ListBullets aria-hidden="true" />
          <span className="fs-ctl__word">Steps</span>
          <span className="le-n">{steps}</span>
        </a>
      ) : null}
    </>
  );
  return (
    <DashShell
      back={{ href: labHref({ view: 'board' }), label: 'Leaderboard', testid: 'lab-back' }}
      controls={controls}
      testid="lab-dash"
      className="le-dash"
    >
      <div className="le" data-testid="lab-dashboard" data-lab={key} data-kind={row.kind}>
        <div className="le-top">
          {race ? (
            <section className="le-lead" aria-label="Scored race" data-testid="lab-result">
              <RacePanel
                source={source}
                race={race}
                mode="hero"
                color={labCarColor(index, row)}
                suspended={stepsOpen}
                side={
                  <div className="le-head">
                    <Identity row={row} index={index} />
                    <RaceCaption race={race} index={index} />
                  </div>
                }
                corner={
                  <a
                    className="icon-btn icon-btn--overlay lp-open"
                    href={labHref({ view: 'race', lab: key, run: race.run_id })}
                    data-testid="lab-watch"
                    aria-label="Watch the race full size"
                    {...tip('Full race', { delay: 'quick' })}
                  >
                    <ArrowsOut aria-hidden="true" />
                  </a>
                }
              />
            </section>
          ) : lab && !row.submitted ? (
            <Closed row={row} doc={doc} lab={lab} index={index} tone={tone} />
          ) : (
            <section className="le-lead le-lead--none" data-testid="lab-result">
              <div className="le-head">
                <Identity row={row} index={index} />
              </div>
            </section>
          )}
          <Tiles row={row} doc={doc} />
        </div>
        <DashGrid testid="lab-charts">
          {row.submitted && doc.tracks.length ? (
            <>
              <DashCell testid="lab-tracks-race">
                <GapChart
                  tracks={namedTracks(index, doc.tracks)}
                  kind="race"
                  self={row.kind === 'reference'}
                  tone={tone}
                  raceHref={(id) => {
                    const r = doc.replays.find((x) => x.track_id === id);
                    return r ? labHref({ view: 'race', lab: key, run: r.run_id }) : undefined;
                  }}
                />
              </DashCell>
              <DashCell testid="lab-tracks-solo">
                <GapChart
                  tracks={namedTracks(index, doc.tracks)}
                  kind="solo"
                  self={row.kind === 'reference'}
                  tone={tone}
                />
              </DashCell>
            </>
          ) : null}
          {lab && doc.jobs.length ? (
            <DashCell testid="lab-training">
              <TrainingRecord
                jobs={doc.jobs.map((j) => j.job)}
                submitted={lab.submission?.job_id ?? null}
                tone={tone}
              />
            </DashCell>
          ) : null}
          {lab ? (
            <DashCell testid="lab-budget-cell">
              <BudgetDonut
                jobs={doc.jobs}
                used={lab.budget.used}
                laps={lab.budget.laps}
                submitted={lab.submission?.job_id ?? null}
                tone={tone}
              />
            </DashCell>
          ) : null}
          {doc.network && row.submitted ? (
            <DashCell testid="lab-network-cell">
              <NetworkChart net={doc.network} layers={doc.layers} tone={tone} />
            </DashCell>
          ) : null}
          {lab ? (
            <DashCell testid="lab-jobs">
              <Jobs lab={lab} jobs={doc.jobs} tone={tone} />
            </DashCell>
          ) : null}
        </DashGrid>
      </div>
      {stepsOpen && lab ? (
        <StepsPlayer
          doc={doc}
          lab={lab}
          title={entry?.modelLabel ?? 'Steps'}
          tone={tone}
          step={step}
          onStep={(n) => onStep?.(n)}
          onClose={() => onCloseSteps?.()}
        />
      ) : null}
    </DashShell>
  );
}

/** The KPI tiles: the scoring set's figures, the budget and the network; how a closed lab spent its time. */
function Tiles({ row, doc }: { row: ShowcaseLabRow; doc: ShowcaseLabEntry }) {
  const lab = doc.lab;
  const s = row.scoring;
  const kept = doc.jobs.filter((j) => !j.job.refunded);
  const spark =
    kept.length > 1 ? [0, ...cumulative(kept.map((j) => j.job.laps_charged))] : undefined;
  if (!row.submitted && lab) {
    const span = sessionSpan(lab);
    const sp = spanParts(Math.max(0, (span.to - span.from) / 1000));
    return (
      <KpiRow testid="lab-kpis">
        <Kpi
          label="Budget"
          def="Training laps charged and not refunded, of the lab’s budget."
          value={int(lab.budget.used)}
          unit={`of ${int(lab.budget.laps)}`}
          sub="laps"
          {...(spark ? { spark } : {})}
          testid="lab-kpi-budget"
        />
        <Kpi
          label="Jobs"
          value={String(doc.jobs.length)}
          sub={endedText(doc.jobs)}
          testid="lab-kpi-jobs"
        />
        <Kpi
          label="Practices"
          def="Runs of a finished job’s network beside the standard driver, on a public track."
          value={String(lab.practices.length)}
          unit={`of ${lab.practice_budget}`}
          testid="lab-kpi-practices"
        />
        <Kpi
          label="Session"
          def="From the join to the close."
          value={sp.value}
          unit={sp.unit}
          testid="lab-kpi-session"
        />
      </KpiRow>
    );
  }
  if (!s) return null;
  const net = doc.network ?? row.network;
  return (
    <KpiRow testid="lab-kpis">
      <Kpi
        label="Finished"
        def="Races finished of those run on the scoring set. The board is ranked on this, then on the race gap; entries equal on both share a rank."
        value={String(s.races_finished)}
        unit={`of ${s.races}`}
        sub="races"
        testid="lab-kpi-races"
      />
      <Kpi
        label="Race gap"
        def="Median gap to the standard driver in the same car, over the races both finished the same laps of. A race one car was lapped in has no time gap and is counted apart. Negative is faster."
        value={s.median_race_gap_pct === null ? 'None' : signedPct(s.median_race_gap_pct)}
        sub={`n ${s.race_gap_count}${s.races_unequal_distance ? `, ${s.races_unequal_distance} lapped` : ''}`}
        testid="lab-kpi-race-gap"
      />
      <Kpi
        label="Solo gap"
        def="Median lap gap to the standard driver in the same car, over the solo runs both finished. Negative is faster."
        value={s.median_solo_gap_pct === null ? 'None' : signedPct(s.median_solo_gap_pct)}
        sub={`n ${s.solo_gap_count}`}
        testid="lab-kpi-solo-gap"
      />
      {lab ? (
        <Kpi
          label="Budget"
          def="Training laps charged and not refunded, of the lab’s budget: a job costs iterations times runs times laps."
          value={int(lab.budget.used)}
          unit={`of ${int(lab.budget.laps)}`}
          sub={count(doc.jobs.length, 'job')}
          {...(spark ? { spark } : {})}
          testid="lab-kpi-budget"
        />
      ) : row.budget_used !== null ? (
        <Kpi
          label="Training"
          def="The laps its own training took, counted as a lab’s job is charged."
          value={int(row.budget_used)}
          unit="laps"
          testid="lab-kpi-budget"
        />
      ) : null}
      {net ? (
        <Kpi
          label="Network"
          def="Weights and biases over the whole network, of the 10,000 allowed; its hidden widths under it."
          value={int(net.parameters)}
          sub={`params, ${shape(net.hidden)}`}
          testid="lab-kpi-network"
        />
      ) : null}
    </KpiRow>
  );
}

const cumulative = (xs: readonly number[]) => {
  let s = 0;
  return xs.map((x) => (s += x));
};

function endedText(jobs: readonly ShowcaseLabJob[]): string {
  const ended = jobs.filter((j) => j.job.state !== 'done').length;
  return ended ? `${ended} ended early` : 'all finished';
}

/** A lab that never submitted: how it closed, and its session as it happened. */
function Closed({
  row,
  doc,
  lab,
  index,
  tone,
}: {
  row: ShowcaseLabRow;
  doc: ShowcaseLabEntry;
  lab: Lab;
  index: ShowcaseLab;
  tone: string;
}) {
  const stopped = doc.jobs.filter((j) => j.job.state === 'stopped' || j.job.state === 'running');
  const back = doc.jobs.reduce((a, j) => a + (j.job.refunded ? j.job.laps_charged : 0), 0);
  return (
    <section className="le-lead le-closed" aria-label="How it closed" data-testid="lab-result">
      <div className="le-closed__stage">
        <Session
          lab={lab}
          jobs={doc.jobs.map((j) => j.job)}
          submitted={null}
          tone={tone}
          height={220}
        />
      </div>
      <div className="lp-side le-closed__side">
        <div className="le-head">
          <Identity row={row} index={index} />
        </div>
        <dl className="le-facts" data-testid="lab-no-submission">
          <div>
            <dt>Closed</dt>
            <dd>
              {lab.closed_by === 'operator'
                ? 'By the operator'
                : lab.closed_by === 'deadline'
                  ? 'At its deadline'
                  : 'Closed'}
              <span className="le-facts__t">
                {clockUtc(lab.closed_by === 'deadline' ? lab.deadline_at : lab.closed_at)}
              </span>
            </dd>
          </div>
          <div>
            <dt>Stopped</dt>
            <dd>{stopped.length ? stopped.map((j) => `Job ${j.job.n}`).join(', ') : 'None'}</dd>
          </div>
          <div>
            <dt>Refunded</dt>
            <dd>{back ? count(back, 'lap') : 'None'}</dd>
          </div>
        </dl>
      </div>
    </section>
  );
}

/** The jobs in order, each a line; the one picked opens its configuration in the record's words. */
function Jobs({ lab, jobs, tone }: { lab: Lab; jobs: readonly ShowcaseLabJob[]; tone: string }) {
  const submitted = lab.submission?.job_id ?? null;
  const clk = sessionClock(lab);
  const [current, setCurrent] = useState<string | null>(
    () => submitted ?? jobs.at(-1)?.job.job_id ?? null,
  );
  const items: ActivityItem[] = jobs.map(({ job: j, config_words }) => ({
    id: j.job_id,
    time: clk(secondsAt(lab, j.started_at)),
    who: { label: `Job ${j.n}`, ...(j.job_id === submitted ? { color: tone } : {}) },
    kind: j.job_id === submitted ? 'Submitted' : JOB_STATE[j.state],
    text: `${shape(j.config.hidden)}, ${int(j.laps_charged)} laps${j.refunded ? ' refunded' : ''}`,
    ...(j.state !== 'done' ? { tone: 'muted' as const } : {}),
    attrs: {
      'data-testid': 'lab-job',
      'data-job': j.job_id,
      'data-state': j.state,
      'data-submitted': j.job_id === submitted ? 'true' : undefined,
    },
    detail: (
      <div className="lc-job">
        {j.error ? (
          <p className="lc-job__error" data-testid="lab-job-error">
            {j.error}
          </p>
        ) : null}
        {j.note ? <q className="lc-job__note">{j.note}</q> : null}
        <dl className="lc-cfg" data-testid="lab-job-config">
          {config_words.map((line) => {
            const l = configLine(line);
            return (
              <div key={line} className="lc-cfg__row">
                <dt>{l.k}</dt>
                <dd>{l.v}</dd>
              </div>
            );
          })}
        </dl>
      </div>
    ),
  }));
  return (
    <figure className="dc-frame lc-jobs">
      <figcaption className="dc-head">
        <span className="dc-title">
          <Label def="Every training job in the order started; pick one for its configuration.">
            Jobs
          </Label>
        </span>
      </figcaption>
      <ActivityList
        items={items}
        current={current}
        onPick={setCurrent}
        label="Jobs"
        empty="No job was started"
        testid="lab-jobs-list"
      />
    </figure>
  );
}
