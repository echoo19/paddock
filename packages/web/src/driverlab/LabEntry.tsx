/**
 * A row's dashboard (SPEC "The driver lab", The lab bundle). An entry's: its jobs in order, each with
 * its configuration in words, the laps it was charged, its state and, per iteration, the fit's loss
 * and how the network's own rollouts went; the budget used; the submitted network's layers; the
 * practices; and per track the solo and race gaps against the standard driver and against the
 * reference row, with finishes and excursions, and the scored races kept with their replays. The
 * reference row's (the committed instinct): its network, its figures by track and its races. A lab
 * that never submitted and a job that ended early are shown as they happened.
 */
import { ArrowLeft, CaretRight, FlagCheckered, Play, Warning, X } from '@phosphor-icons/react';
import { EntryTag, entryOf } from '../showcase/entry';
import { formatLapTime } from '../lib/format';
import { GapChart, LossChart } from './charts';
import {
  rowKey,
  type LabNetwork,
  type ShowcaseLab,
  type ShowcaseLabEntry,
  type ShowcaseLabJob,
  type ShowcaseLabLayer,
  type ShowcaseLabRow,
} from './data';
import { labHref } from './route';
import {
  clockUtc,
  configLine,
  count,
  designName,
  duration,
  fieldText,
  GROUP_LABEL,
  int,
  JOB_STATE,
  ofN,
  keptRaceText,
  raceCountText,
  rankText,
  REFERENCE_NAME,
  runText,
  signedPct,
  signedPts,
  trackName,
  type InputGroup,
} from './text';

type Lab = NonNullable<ShowcaseLabEntry['lab']>;

export function EntryHead({
  row,
  doc,
  index,
  tab,
}: {
  row: ShowcaseLabRow;
  doc: ShowcaseLabEntry | null;
  index: ShowcaseLab;
  tab: 'entry' | 'steps' | 'race';
}) {
  const key = rowKey(row);
  const ranked = index.leaderboard.filter((r) => r.rank !== null).length;
  const lab = doc?.lab ?? null;
  return (
    <header className="le-head">
      <a
        className="btn btn--ghost le-head__back"
        href={labHref({ view: 'board' })}
        data-testid="lab-back"
      >
        <ArrowLeft aria-hidden="true" />
        Leaderboard
      </a>
      <div className="le-head__id">
        <h1 className="le-head__title" data-testid="lab-entry-title">
          {row.kind === 'reference' ? (
            <span className="lb-ref">
              <span className="lb-ref__name">{REFERENCE_NAME}</span>
              <span className="lb-ref__tag">No entry</span>
            </span>
          ) : (
            <EntryTag entry={entryOf(row.model ?? '', row.harness)} className="le-head__entry" />
          )}
        </h1>
        <p className="le-head__facts" data-testid="lab-entry-facts">
          {row.kind === 'reference' ? (
            <span>The network every lab is measured beside, scored on the same runs</span>
          ) : tab === 'entry' ? null : row.rank !== null ? (
            <span data-testid="lab-entry-rank">
              {row.tied ? rankText(row) : `Ranked ${rankText(row)}`} of {ranked}
            </span>
          ) : (
            <span className="le-head__unsub">Not submitted</span>
          )}
          {lab ? (
            <>
              <span>
                {int(lab.budget.used)} of {int(lab.budget.laps)} laps
              </span>
              <span>
                {lab.practices.length} of {lab.practice_budget} practices
              </span>
              <span>
                {lab.joined_at
                  ? `${duration(lab.joined_at, lab.closed_at)} from the join`
                  : 'never joined'}
                {closedText(lab)}
              </span>
              <span>Lab seed {lab.seed}</span>
            </>
          ) : row.budget_used !== null ? (
            <span>{int(row.budget_used)} training laps, as a lab would be charged</span>
          ) : null}
        </p>
      </div>
      {row.kind === 'entry' ? (
        <nav className="sc-tabs le-head__tabs" aria-label="This entry">
          <a
            className="sc-tabs__tab"
            href={labHref({ view: 'entry', lab: key })}
            aria-current={tab === 'entry' ? 'page' : undefined}
            data-testid="lab-tab-dashboard"
          >
            Dashboard
          </a>
          <a
            className="sc-tabs__tab"
            href={labHref({ view: 'steps', lab: key })}
            aria-current={tab === 'steps' ? 'page' : undefined}
            data-testid="lab-tab-steps"
          >
            Steps
            {doc?.agent ? <span className="le-head__n">{doc.agent.steps.length}</span> : null}
          </a>
        </nav>
      ) : null}
    </header>
  );
}

function closedText(lab: Lab): string {
  if (lab.closed_by === 'deadline') return ', closed at its deadline';
  if (lab.closed_by === 'operator') return ', closed by the operator';
  return '';
}

export function LabEntry({
  row,
  doc,
  index,
}: {
  row: ShowcaseLabRow;
  doc: ShowcaseLabEntry;
  index: ShowcaseLab;
}) {
  const lab = doc.lab;
  const submitted = lab?.submission?.job_id ?? null;
  const key = rowKey(row);
  const ended = doc.jobs.filter((j) => j.job.refunded).length;
  return (
    <div className="le-grid" data-testid="lab-dashboard" data-lab={key} data-kind={row.kind}>
      <Result row={row} doc={doc} index={index} />

      {doc.tracks.length ? <ByTrack row={row} doc={doc} index={index} /> : null}

      {lab ? (
        <section className="le-main" aria-labelledby="le-jobs-h" data-testid="lab-training">
          <header className="le-sec__head">
            <h2 className="le-sec__title" id="le-jobs-h">
              Training
            </h2>
            <span className="le-sec__fact">
              {count(doc.jobs.length, 'job')} in the order started
              {ended ? `, ${ended} ended early and refunded` : ''}
            </span>
          </header>
          {doc.jobs.length ? (
            <LossChart jobs={doc.jobs.map((j) => j.job)} submitted={submitted} />
          ) : (
            <p className="le-empty">No job was started.</p>
          )}
          <ol className="le-jobs">
            {doc.jobs.map((j) => (
              <JobCard key={j.job.job_id} job={j} submitted={j.job.job_id === submitted} />
            ))}
          </ol>
        </section>
      ) : null}

      <aside
        className={`le-side${lab ? '' : ' le-side--wide'}`}
        aria-label={lab ? 'Budget, network and practices' : 'Network'}
      >
        {lab ? <Budget lab={lab} jobs={doc.jobs} /> : null}
        {doc.network ? (
          <section className="le-card" aria-labelledby="le-net-h" data-testid="lab-network">
            <h2 className="le-card__title" id="le-net-h">
              {lab ? 'Submitted network' : 'Its network'}
            </h2>
            {lab?.submission ? (
              <p className="le-card__fact">
                Job {doc.jobs.find((j) => j.job.job_id === submitted)?.job.n}, submitted{' '}
                {clockUtc(lab.submission.at)}
              </p>
            ) : (
              <p className="le-card__fact">
                Trained by the repository’s own command from a fixed seed, and committed with the
                simulator.
              </p>
            )}
            <NetworkDiagram net={doc.network} layers={doc.layers} />
            {lab?.submission?.note ? <q className="le-note">{lab.submission.note}</q> : null}
          </section>
        ) : null}
        {lab ? <Practices lab={lab} jobs={doc.jobs} index={index} /> : null}
      </aside>
    </div>
  );
}

/** The kept race the dashboard offers first: the scoring set's, else any. */
function leadRace(doc: ShowcaseLabEntry) {
  return doc.replays.find((r) => r.set === 'scoring') ?? doc.replays[0] ?? null;
}

/**
 * The dashboard's lead: the result where the reader looks first. A scored row's rank (shared when
 * tied), its scoring-set finishes, its median gaps each with their count, its excursions solo and
 * race, and the way to watch its scored race; a lab that never submitted, how it closed.
 */
function Result({
  row,
  doc,
  index,
}: {
  row: ShowcaseLabRow;
  doc: ShowcaseLabEntry;
  index: ShowcaseLab;
}) {
  const key = rowKey(row);
  const lab = doc.lab;
  if (lab && !row.submitted) {
    const stopped = doc.jobs.filter((j) => j.job.state === 'stopped');
    const back = stopped.reduce((a, j) => a + (j.job.refunded ? j.job.laps_charged : 0), 0);
    return (
      <section
        className="le-result le-result--closed"
        aria-labelledby="le-result-h"
        data-testid="lab-result"
      >
        <div className="le-result__rank">
          <h2 className="le-result__k" id="le-result-h">
            Result
          </h2>
          <span className="le-result__big">Not submitted</span>
          <span className="le-result__of">not scored, so not ranked</span>
        </div>
        <p className="le-result__closed" data-testid="lab-no-submission">
          Nothing was submitted.{' '}
          {lab.closed_by === 'operator'
            ? `The operator closed the lab at ${clockUtc(lab.closed_at)}`
            : `The lab closed at its deadline, ${clockUtc(lab.deadline_at)}`}
          {stopped.length
            ? `, with ${stopped.map((j) => `job ${j.job.n}`).join(' and ')} still running: it was stopped and ${back ? `its ${count(back, 'lap')}` : 'its laps'} refunded`
            : ', with no job chosen'}
          . It had used {int(lab.budget.used)} of its {int(lab.budget.laps)} training laps.
        </p>
      </section>
    );
  }
  const s = row.scoring;
  if (!s) return null;
  const ranked = index.leaderboard.filter((r) => r.rank !== null).length;
  const race = leadRace(doc);
  const rc = raceCountText(s);
  return (
    <section className="le-result" aria-labelledby="le-result-h" data-testid="lab-result">
      <div className="le-result__rank" data-testid="lab-rank">
        <h2 className="le-result__k" id="le-result-h">
          {row.kind === 'reference' ? 'Reference row' : 'Rank'}
        </h2>
        <span className="le-result__big">
          {row.kind === 'reference' ? 'Unranked' : (rankText(row) ?? '')}
        </span>
        <span className="le-result__of">
          {row.kind === 'reference' ? 'no entry, measured the same way' : `of ${ranked} ranked`}
        </span>
      </div>
      <dl className="le-result__figs" aria-label="On the scoring set">
        <div className="le-fig" data-testid="lab-result-races">
          <dt>Races finished</dt>
          <dd>
            <span className="le-fig__v num">{ofN(s.races_finished, s.races)}</span>
            <span className="le-fig__n">on the scoring set</span>
          </dd>
        </div>
        <div className="le-fig" data-testid="lab-result-race-gap">
          <dt>Median race gap</dt>
          <dd>
            <span className="le-fig__v num">{signedPct(s.median_race_gap_pct)}</span>
            <span className="le-fig__n">
              {rc.n}
              {rc.unequal ? `, ${rc.unequal}` : ''}
            </span>
          </dd>
        </div>
        <div className="le-fig">
          <dt>Median solo lap gap</dt>
          <dd>
            <span className="le-fig__v num">{signedPct(s.median_solo_gap_pct)}</span>
            <span className="le-fig__n">n {s.solo_gap_count}</span>
          </dd>
        </div>
        <div className="le-fig" data-testid="lab-result-excursions">
          <dt>Excursions</dt>
          <dd>
            <span className="le-fig__v num">{s.excursions}</span>
            <span className="le-fig__n">
              {s.excursions_solo} solo + {s.excursions_race} race
            </span>
          </dd>
        </div>
      </dl>
      {race ? (
        <div className="le-result__watch">
          <a
            className="btn btn--primary"
            href={labHref({ view: 'race', lab: key, run: race.run_id })}
            data-testid="lab-watch"
          >
            <Play weight="fill" aria-hidden="true" />
            Watch scored race
          </a>
          <span className="le-result__race">
            {trackName(index, race.track_id)}, {designName(race.design_id)}:{' '}
            {keptRaceText(race).replace(/^Retired/, 'retired')}
          </span>
        </div>
      ) : null}
    </section>
  );
}

/**
 * The figures on each track: every figure a median gap to the standard driver over the runs both
 * finished, with its own count; this network's and the committed instinct's side by side, each over
 * its own finishes, so their difference is a difference of medians and never a matched gap.
 */
function ByTrack({
  row,
  doc,
  index,
}: {
  row: ShowcaseLabRow;
  doc: ShowcaseLabEntry;
  index: ShowcaseLab;
}) {
  const key = rowKey(row);
  const self = row.kind === 'reference';
  return (
    <section className="le-wide" aria-labelledby="le-tracks-h" data-testid="lab-tracks">
      <header className="le-sec__head">
        <h2 className="le-sec__title" id="le-tracks-h">
          By track
        </h2>
        <span className="le-sec__fact">
          {index.scoring_set.size.designs} designs a track, {index.solo_laps} laps solo and{' '}
          {index.race_laps} from the back behind {fieldText(index)}; balanced held
        </span>
      </header>
      <p className="le-tracks__lede">
        Each figure is a median gap to the standard driver in the same car, over the runs both
        finished, with its count (n).
        {self
          ? ''
          : ' This network and the committed instinct are each measured over their own finishes, so the difference between them is a difference of medians, not a gap on matched runs.'}
      </p>
      <div className="le-gaps">
        <GapChart tracks={doc.tracks} kind="race" self={self} />
        <GapChart tracks={doc.tracks} kind="solo" self={self} />
      </div>
      <div className="le-table-wrap">
        <table className="le-table le-table--tracks" data-testid="lab-track-table">
          <thead>
            <tr className="le-table__group">
              <td />
              <th scope="colgroup" className="le-g" colSpan={self ? 2 : 3}>
                Races
              </th>
              <th scope="colgroup" className="le-g" colSpan={self ? 2 : 3}>
                Solo runs
              </th>
              <th scope="colgroup" className="le-g" colSpan={2}>
                Excursions
              </th>
            </tr>
            <tr>
              <th scope="col">Track</th>
              <th scope="col" className="num-col le-g">
                Finished
              </th>
              <th scope="col" className="num-col">
                Median gap
              </th>
              {self ? null : (
                <th scope="col" className="num-col">
                  Difference
                  <span className="lb-th__sub">of medians</span>
                </th>
              )}
              <th scope="col" className="num-col le-g">
                Finished
              </th>
              <th scope="col" className="num-col">
                Median lap gap
              </th>
              {self ? null : (
                <th scope="col" className="num-col">
                  Difference
                  <span className="lb-th__sub">of medians</span>
                </th>
              )}
              <th scope="col" className="num-col le-g">
                Solo
              </th>
              <th scope="col" className="num-col">
                Race
              </th>
            </tr>
          </thead>
          <tbody>
            {doc.tracks.map((t) => {
              const n = t.network;
              const rc = raceCountText(n);
              return (
                <tr key={`${t.set}/${t.track_id}`} data-set={t.set} data-testid="lab-track-row">
                  <th scope="row">
                    {t.name}
                    <span className="le-table__set">{t.set}</span>
                  </th>
                  <td className="num le-g">{ofN(n.races_finished, n.races)}</td>
                  <td className="num" data-testid="lab-track-race-gap">
                    {signedPct(n.median_race_gap_pct)}
                    <span className="le-table__n">
                      {rc.n}
                      {rc.unequal ? `, ${rc.unequal}` : ''}
                    </span>
                  </td>
                  {self ? null : (
                    <td className="num" data-testid="lab-track-diff">
                      {signedPts(t.vs_reference?.race_gap_pts)}
                    </td>
                  )}
                  <td className="num le-g">{ofN(n.solo_finished, n.solo_runs)}</td>
                  <td className="num">
                    {signedPct(n.median_solo_gap_pct)}
                    <span className="le-table__n">n {n.solo_gap_count}</span>
                  </td>
                  {self ? null : <td className="num">{signedPts(t.vs_reference?.solo_gap_pts)}</td>}
                  <td className="num le-g" data-testid="lab-track-exc-solo">
                    {n.excursions_solo}
                  </td>
                  <td className="num" data-testid="lab-track-exc-race">
                    {n.excursions_race}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <h3 className="le-sub">Scored races kept with their replays</h3>
      {doc.replays.length ? (
        <ul className="le-races" data-testid="lab-races-kept">
          {doc.replays.map((r) => (
            <li key={r.run_id}>
              <a
                className="le-race"
                href={labHref({ view: 'race', lab: key, run: r.run_id })}
                data-testid="lab-race-link"
              >
                <FlagCheckered className="le-race__icon" aria-hidden="true" />
                <span className="le-race__what">
                  {trackName(index, r.track_id)}, {designName(r.design_id)}
                </span>
                <span className="le-race__fig num">{keptRaceText(r)}</span>
                <CaretRight className="le-race__go" aria-hidden="true" />
              </a>
            </li>
          ))}
        </ul>
      ) : (
        <p className="le-empty">No race of this row was kept in the bundle.</p>
      )}
    </section>
  );
}

/** The jobs in a line each, beside the steps: what was started, and how it ended. */
export function JobsBrief({ doc, lab }: { doc: ShowcaseLabEntry; lab: Lab }) {
  const submitted = lab.submission?.job_id ?? null;
  return (
    <section className="le-card" aria-labelledby="ls-jobs-h" data-testid="lab-jobs-brief">
      <h2 className="le-card__title" id="ls-jobs-h">
        Jobs
        <a className="le-card__count" href={labHref({ view: 'entry', lab: lab.lab_id })}>
          Dashboard
        </a>
      </h2>
      {doc.jobs.length ? (
        <ol className="ls-jobs">
          {doc.jobs.map(({ job: j }) => (
            <li key={j.job_id}>
              <span data-state={j.state}>
                Job {j.n}, {JOB_STATE[j.state].toLowerCase()}
                {j.job_id === submitted ? ', submitted' : ''}
              </span>
              <span className="ls-jobs__meta num">
                {int(j.laps_charged)} laps{j.refunded ? ' back' : ''}
              </span>
            </li>
          ))}
        </ol>
      ) : (
        <p className="le-card__none">No job was started.</p>
      )}
      {!lab.submission ? <p className="le-card__fact">Nothing was submitted.</p> : null}
    </section>
  );
}

function JobCard({
  job: { job, config_words },
  submitted,
}: {
  job: ShowcaseLabJob;
  submitted: boolean;
}) {
  const last = job.progress.at(-1);
  return (
    <li
      className="le-job"
      data-testid="lab-job"
      data-job={job.job_id}
      data-state={job.state}
      data-submitted={submitted ? 'true' : undefined}
    >
      <header className="le-job__head">
        <span className="le-job__n">Job {job.n}</span>
        <span className="le-job__state" data-state={job.state}>
          {job.state === 'failed' ? (
            <Warning aria-hidden="true" />
          ) : job.state === 'stopped' ? (
            <X aria-hidden="true" />
          ) : null}
          {JOB_STATE[job.state]}
        </span>
        {submitted ? <span className="le-job__sub">Submitted</span> : null}
        <span className="le-job__laps num">
          {int(job.laps_charged)} laps{job.refunded ? ', refunded' : ''}
        </span>
        <span className="le-job__time">
          {clockUtc(job.started_at)}
          {job.ended_at ? `, ${duration(job.started_at, job.ended_at)}` : ''}
        </span>
      </header>
      {job.note ? <q className="le-note">{job.note}</q> : null}
      {job.error ? (
        <p className="le-job__error" data-testid="lab-job-error">
          {job.error}
        </p>
      ) : null}
      <details className="le-iters le-cfg">
        <summary data-testid="lab-job-config-summary">
          Configuration
          {config_words[0] ? (
            <span className="le-cfg__lead">{configLine(config_words[0]).v}</span>
          ) : null}
        </summary>
        <dl className="le-config" data-testid="lab-job-config">
          {config_words.map((line) => {
            const l = configLine(line);
            return (
              <div key={line} className="le-config__row">
                <dt>{l.k}</dt>
                <dd>{l.v}</dd>
              </div>
            );
          })}
        </dl>
      </details>
      <details className="le-iters">
        <summary data-testid="lab-job-iterations">
          {job.progress.length} of {job.config.iterations} iterations reported
          {last
            ? `; last: loss ${last.loss.toFixed(3)}, rollouts ${last.rollouts.finished} of ${last.rollouts.runs} finished`
            : ''}
        </summary>
        <table className="le-table le-table--iters">
          <thead>
            <tr>
              <th scope="col">Iteration</th>
              <th scope="col" className="num-col">
                Laps used
              </th>
              <th scope="col" className="num-col">
                Loss
              </th>
              <th scope="col" className="num-col">
                Rollouts finished
              </th>
              <th scope="col" className="num-col">
                Excursions
              </th>
              <th scope="col" className="num-col">
                Against the teacher
              </th>
            </tr>
          </thead>
          <tbody>
            {job.progress.map((p) => (
              <tr key={p.iteration}>
                <th scope="row" className="num">
                  {p.iteration}
                </th>
                <td className="num">{int(p.laps_used)}</td>
                <td className="num">{p.loss.toFixed(4)}</td>
                <td className="num">
                  {p.iteration === 1 ? 'teacher drove' : ofN(p.rollouts.finished, p.rollouts.runs)}
                </td>
                <td className="num">{p.iteration === 1 ? '' : p.rollouts.excursions}</td>
                <td className="num">
                  {p.iteration === 1 ? '' : signedPct(p.rollouts.time_vs_teacher_pct)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </li>
  );
}

export function Budget({ lab, jobs }: { lab: Lab; jobs: readonly ShowcaseLabJob[] }) {
  const refunded = jobs.filter((j) => j.job.refunded).reduce((s, j) => s + j.job.laps_charged, 0);
  const { laps, used, left } = lab.budget;
  const pct = (v: number) => `${(v / Math.max(1, laps)) * 100}%`;
  return (
    <section className="le-card" aria-labelledby="le-budget-h" data-testid="lab-budget">
      <h2 className="le-card__title" id="le-budget-h">
        Budget
      </h2>
      <p className="le-budget__fig">
        <span className="le-budget__used num">{int(used)}</span>
        <span className="le-budget__of"> of {int(laps)} training laps used</span>
      </p>
      <div className="le-budget__bar" aria-hidden="true">
        {jobs
          .filter((j) => !j.job.refunded)
          .map(({ job: j }) => (
            <span
              key={j.job_id}
              className="le-budget__seg"
              style={{ width: pct(j.laps_charged) }}
              title={`Job ${j.n}: ${int(j.laps_charged)} laps`}
            />
          ))}
      </div>
      <p className="le-card__fact">
        {int(left)} left
        {refunded ? `; ${int(refunded)} refunded from jobs that ended early` : ''}. A job is charged
        iterations times runs times laps when it starts.
      </p>
    </section>
  );
}

const isGroup = (g: string): g is InputGroup => g in GROUP_LABEL;

/** The network as its layers: the groups it reads, each hidden width, the three outputs. */
function NetworkDiagram({ net, layers }: { net: LabNetwork; layers: readonly ShowcaseLabLayer[] }) {
  const input = layers.find((l) => l.kind === 'input');
  const read = new Map((input?.groups ?? []).map((g) => [g.group, g.units] as const));
  const always = (input?.groups ?? []).filter((g) => !isGroup(g.group));
  return (
    <div className="le-netd" data-testid="lab-network-shape">
      <ol className="le-netd__layers" aria-label="Layers">
        {layers.map((l, i) => (
          <li
            key={i}
            className={`le-netd__layer${l.kind === 'input' ? ' le-netd__layer--in' : l.kind === 'output' ? ' le-netd__layer--out' : ''}`}
          >
            <span className="le-netd__w num">{l.units}</span>
            <span className="le-netd__k">
              {l.kind === 'input'
                ? 'inputs'
                : l.kind === 'hidden'
                  ? 'hidden'
                  : 'steer, throttle, brake'}
            </span>
          </li>
        ))}
      </ol>
      <ul className="le-netd__inputs" aria-label="Input groups">
        {(Object.keys(GROUP_LABEL) as InputGroup[]).map((g) => (
          <li key={g} data-on={read.has(g) ? 'true' : 'false'}>
            {GROUP_LABEL[g]}
            {read.has(g) ? (
              <span className="le-netd__u num"> {read.get(g)}</span>
            ) : (
              <span className="visually-hidden"> (not read)</span>
            )}
          </li>
        ))}
        <li data-on="true" className="le-netd__always">
          {always.length
            ? `${always.map((g) => g.group).join(' and ')}, always read`
            : 'speed and the command in force, always read'}
        </li>
      </ul>
      <p className="le-card__fact">{int(net.parameters)} parameters of the 10,000 allowed</p>
    </div>
  );
}

function Practices({
  lab,
  jobs,
  index,
}: {
  lab: Lab;
  jobs: readonly ShowcaseLabJob[];
  index: ShowcaseLab;
}) {
  const jobN = (id: string) => jobs.find((j) => j.job.job_id === id)?.job.n;
  return (
    <section className="le-card" aria-labelledby="le-prac-h" data-testid="lab-practices">
      <h2 className="le-card__title" id="le-prac-h">
        Practices
        <span className="le-card__count">
          {lab.practices.length} of {lab.practice_budget}
        </span>
      </h2>
      {lab.practices.length ? (
        <ol className="le-prac">
          {lab.practices.map((p) => {
            const c = p.network.crashes;
            const marks = [
              c.off_track ? count(c.off_track, 'excursion') : null,
              c.spin ? count(c.spin, 'spin') : null,
              c.contact ? count(c.contact, 'contact') : null,
            ].filter((x): x is string => x !== null);
            return (
              <li key={p.n} className="le-prac__row">
                <span className="le-prac__what">
                  Job {jobN(p.job_id)}, {p.kind} on {trackName(index, p.track_id)}
                </span>
                <span className="le-prac__fig num">
                  {runText(p.network, formatLapTime)}
                  <span className="le-prac__vs">
                    {' '}
                    standard {runText(p.standard, formatLapTime)}
                  </span>
                </span>
                {marks.length ? <span className="le-prac__inc">{marks.join(', ')}</span> : null}
              </li>
            );
          })}
        </ol>
      ) : (
        <p className="le-card__none">No practice was run.</p>
      )}
    </section>
  );
}
