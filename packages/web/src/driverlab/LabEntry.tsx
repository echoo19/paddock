/**
 * A row's dashboard (SPEC "The driver lab", The lab bundle). An entry's: its jobs in order, each with
 * its configuration in words, the laps it was charged, its state and, per iteration, the fit's loss
 * and how the network's own rollouts went; the budget used; the submitted network's layers; the
 * practices; and per track the solo and race gaps against the standard driver and against the
 * reference row, with finishes and excursions, and the scored races kept with their replays. The
 * reference row's (the committed instinct): its network, its figures by track and its races. A lab
 * that never submitted and a job that ended early are shown as they happened.
 */
import { ArrowLeft, CaretRight, FlagCheckered, Warning, X } from '@phosphor-icons/react';
import { labGapPct } from '@gt3/shared';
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
          ) : row.rank !== null ? (
            <span>
              Rank {row.rank} of {ranked}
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
  return (
    <div className="le-grid" data-testid="lab-dashboard" data-lab={key} data-kind={row.kind}>
      {lab ? (
        <section className="le-main" aria-labelledby="le-jobs-h">
          <header className="le-sec__head">
            <h2 className="le-sec__title" id="le-jobs-h">
              Jobs
            </h2>
            <span className="le-sec__fact">
              {count(doc.jobs.length, 'job')} in the order started
              {doc.jobs.some((j) => j.job.refunded)
                ? `, ${doc.jobs.filter((j) => j.job.refunded).length} ended early and refunded`
                : ''}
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
        <section className="le-card" aria-labelledby="le-net-h" data-testid="lab-network">
          <h2 className="le-card__title" id="le-net-h">
            {lab ? 'Submitted network' : 'Its network'}
          </h2>
          {doc.network ? (
            <>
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
            </>
          ) : lab ? (
            <p className="le-card__none" data-testid="lab-no-submission">
              Nothing was submitted.{' '}
              {lab.closed_by === 'operator'
                ? `The operator closed the lab at ${clockUtc(lab.closed_at)}`
                : `The lab closed at its deadline, ${clockUtc(lab.deadline_at)}`}
              {doc.jobs.some((j) => j.job.state === 'stopped')
                ? ', with a job still running, which was stopped and refunded'
                : ', with no job chosen'}
              . It is shown as not submitted and was not scored.
            </p>
          ) : null}
        </section>
        {lab ? <Practices lab={lab} jobs={doc.jobs} index={index} /> : null}
      </aside>

      {doc.tracks.length ? (
        <section className="le-wide" aria-labelledby="le-tracks-h" data-testid="lab-tracks">
          <header className="le-sec__head">
            <h2 className="le-sec__title" id="le-tracks-h">
              By track
            </h2>
            <span className="le-sec__fact">
              {index.scoring_set.designs.length} designs a track, {index.solo_laps} laps solo and{' '}
              {index.race_laps} from the back behind {fieldText(index)}; balanced held
            </span>
          </header>
          <div className="le-tracks">
            <table className="le-table" data-testid="lab-track-table">
              <thead>
                <tr>
                  <th scope="col">Track</th>
                  <th scope="col" className="num-col">
                    Races finished
                  </th>
                  <th scope="col" className="num-col">
                    Race gap
                    <span className="lb-th__sub">to standard</span>
                  </th>
                  {row.kind === 'entry' ? (
                    <th scope="col" className="num-col">
                      Against reference
                      <span className="lb-th__sub">race gap</span>
                    </th>
                  ) : null}
                  <th scope="col" className="num-col">
                    Solo finished
                  </th>
                  <th scope="col" className="num-col">
                    Solo lap gap
                  </th>
                  <th scope="col" className="num-col">
                    Off track
                  </th>
                </tr>
              </thead>
              <tbody>
                {doc.tracks.map((t) => (
                  <tr key={`${t.set}/${t.track_id}`} data-set={t.set} data-testid="lab-track-row">
                    <th scope="row">
                      {t.name}
                      <span className="le-table__set">{t.set}</span>
                    </th>
                    <td className="num">
                      {ofN(t.network.races_finished, t.network.races)}
                    </td>
                    <td className="num">{signedPct(t.network.median_race_gap_pct)}</td>
                    {row.kind === 'entry' ? (
                      <td className="num">{signedPts(t.vs_reference?.race_gap_pts)}</td>
                    ) : null}
                    <td className="num">
                      {ofN(t.network.solo_finished, t.network.solo_runs)}
                    </td>
                    <td className="num">{signedPct(t.network.median_solo_gap_pct)}</td>
                    <td className="num">{t.network.excursions}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <GapChart tracks={doc.tracks} self={row.kind === 'reference'} />
          </div>
          <h3 className="le-sub">Scored races kept with their replays</h3>
          {doc.replays.length ? (
            <ul className="le-races" data-testid="lab-races-kept">
              {doc.replays.map((r) => {
                const gap = labGapPct('race', r.network, r.standard);
                return (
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
                      <span className="le-race__fig num">
                        {r.network.status === 'finished'
                          ? `P${r.network.position}`
                          : `Retired on lap ${r.network.laps_completed + 1}`}
                        {gap !== null ? `, ${signedPct(gap)} to the standard driver` : ''}
                      </span>
                      <CaretRight className="le-race__go" aria-hidden="true" />
                    </a>
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="le-empty">No race of this row was kept in the bundle.</p>
          )}
        </section>
      ) : null}
    </div>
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

function JobCard({ job: { job, config_words }, submitted }: { job: ShowcaseLabJob; submitted: boolean }) {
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
                Off track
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
function NetworkDiagram({
  net,
  layers,
}: {
  net: LabNetwork;
  layers: readonly ShowcaseLabLayer[];
}) {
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
              {l.kind === 'input' ? 'inputs' : l.kind === 'hidden' ? 'hidden' : 'steer, throttle, brake'}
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
