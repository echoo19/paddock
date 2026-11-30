/**
 * An entry's dashboard (SPEC "The driver lab", The lab bundle): its jobs in order, each with its
 * configuration in words, the laps it was charged, its state and, per iteration, the fit's loss and
 * how the network's own rollouts went; the budget used; the submitted network; the practices; and per
 * track the solo and race gaps against the standard driver and against the reference row, with
 * finishes and excursions, and the scored races kept with their replays. A lab that never submitted
 * and a job that failed are shown as they happened.
 */
import { ArrowLeft, CaretRight, FlagCheckered, Warning, X } from '@phosphor-icons/react';
import { EntryTag, entryOf } from '../showcase/entry';
import { formatLapTime } from '../lib/format';
import { GapChart, LossChart } from './charts';
import { labHref } from './route';
import {
  clockUtc,
  configLines,
  count,
  duration,
  GROUP_LABEL,
  ALL_GROUPS,
  int,
  JOB_STATE,
  ofN,
  signedPct,
} from './text';
import type { LabDoc, LabIndex, LabJob, LabRow, NetworkShape, RunFigures } from './types';

export function EntryHead({
  row,
  doc,
  index,
  tab,
}: {
  row: LabRow;
  doc: LabDoc | null;
  index: LabIndex;
  tab: 'entry' | 'steps' | 'race';
}) {
  const entry = entryOf(row.model, row.harness);
  const scored = index.rows.filter((r) => r.state === 'scored').length;
  const lab = row.lab_id!;
  return (
    <header className="le-head">
      <a className="btn btn--ghost le-head__back" href={labHref({ view: 'board' })} data-testid="lab-back">
        <ArrowLeft aria-hidden="true" />
        Leaderboard
      </a>
      <div className="le-head__id">
        <h1 className="le-head__title" data-testid="lab-entry-title">
          <EntryTag entry={entry} className="le-head__entry" />
        </h1>
        <p className="le-head__facts" data-testid="lab-entry-facts">
          {row.rank !== null ? (
            <span>
              Rank {row.rank} of {scored}
            </span>
          ) : (
            <span className="le-head__unsub">Not submitted</span>
          )}
          {doc ? (
            <>
              <span>
                {int(doc.laps_used)} of {int(doc.budget_laps)} laps
              </span>
              <span>
                {doc.practices.length} of {doc.practices_allowed} practices
              </span>
              <span>
                {doc.joined_at ? duration(doc.joined_at, doc.closed_at) : 'never joined'}
                {doc.closed_by === 'deadline' ? ', closed at its deadline' : ''}
              </span>
              <span>Lab seed {doc.seed}</span>
            </>
          ) : null}
        </p>
      </div>
      <nav className="sc-tabs le-head__tabs" aria-label="This entry">
        <a
          className="sc-tabs__tab"
          href={labHref({ view: 'entry', lab })}
          aria-current={tab === 'entry' ? 'page' : undefined}
          data-testid="lab-tab-dashboard"
        >
          Dashboard
        </a>
        <a
          className="sc-tabs__tab"
          href={labHref({ view: 'steps', lab })}
          aria-current={tab === 'steps' ? 'page' : undefined}
          data-testid="lab-tab-steps"
        >
          Steps{doc ? <span className="le-head__n">{doc.steps.length}</span> : null}
        </a>
      </nav>
    </header>
  );
}

export function LabEntry({ row, doc, index }: { row: LabRow; doc: LabDoc; index: LabIndex }) {
  const submitted = doc.submission?.job_id ?? null;
  const tracks = index.scoring.tracks;
  return (
    <div className="le-grid" data-testid="lab-dashboard" data-lab={doc.lab_id}>
      <section className="le-main" aria-labelledby="le-jobs-h">
        <header className="le-sec__head">
          <h2 className="le-sec__title" id="le-jobs-h">
            Jobs
          </h2>
          <span className="le-sec__fact">
            {count(doc.jobs.length, 'job')} in the order started
            {doc.jobs.some((j) => j.state !== 'finished')
              ? `, ${doc.jobs.filter((j) => j.state !== 'finished').length} ended early and refunded`
              : ''}
          </span>
        </header>
        {doc.jobs.length ? (
          <LossChart jobs={doc.jobs} submitted={submitted} />
        ) : (
          <p className="le-empty">No job was started.</p>
        )}
        <ol className="le-jobs">
          {doc.jobs.map((j) => (
            <JobCard key={j.job_id} job={j} submitted={j.job_id === submitted} tracks={tracks} />
          ))}
        </ol>
      </section>

      <aside className="le-side" aria-label="Budget, network and practices">
        <Budget doc={doc} />
        <section className="le-card" aria-labelledby="le-net-h" data-testid="lab-network">
          <h2 className="le-card__title" id="le-net-h">
            Submitted network
          </h2>
          {doc.submission && row.network ? (
            <>
              <p className="le-card__fact">
                Job {doc.jobs.find((j) => j.job_id === submitted)?.n}, submitted{' '}
                {clockUtc(doc.submission.at)}
              </p>
              <NetworkDiagram net={row.network} />
              {doc.submission.note ? <q className="le-note">{doc.submission.note}</q> : null}
            </>
          ) : (
            <p className="le-card__none" data-testid="lab-no-submission">
              Nothing was submitted. The lab closed at its deadline,{' '}
              {clockUtc(doc.deadline_at)}, {doc.jobs.some((j) => j.state === 'stopped') ? 'with a job still running, which was stopped and refunded' : 'with no job chosen'}.
              It is shown as not submitted and was not scored.
            </p>
          )}
        </section>
        <Practices doc={doc} index={index} />
      </aside>

      {doc.score ? (
        <section className="le-wide" aria-labelledby="le-tracks-h" data-testid="lab-tracks">
          <header className="le-sec__head">
            <h2 className="le-sec__title" id="le-tracks-h">
              By track
            </h2>
            <span className="le-sec__fact">
              {index.scoring.designs.length} designs a track, {index.scoring.solo_laps} laps solo and{' '}
              {index.scoring.race_laps} from the back behind{' '}
              {index.scoring.field.map((f) => f.name).join(', ')}; balanced held
            </span>
          </header>
          <div className="le-tracks">
            <table className="le-table" data-testid="lab-track-table">
              <thead>
                <tr>
                  <th scope="col">Track</th>
                  <th scope="col" className="num-col">Races finished</th>
                  <th scope="col" className="num-col">
                    Race gap
                    <span className="lb-th__sub">to standard</span>
                  </th>
                  <th scope="col" className="num-col">
                    Against reference
                  </th>
                  <th scope="col" className="num-col">Solo finished</th>
                  <th scope="col" className="num-col">
                    Solo lap gap
                  </th>
                  <th scope="col" className="num-col">Off track</th>
                </tr>
              </thead>
              <tbody>
                {doc.score.tracks.map((t) => {
                  const name = tracks.find((x) => x.track_id === t.track_id);
                  return (
                    <tr key={t.track_id} data-set={t.set} data-testid="lab-track-row">
                      <th scope="row">
                        {name?.name ?? t.track_id}
                        <span className="le-table__set">{t.set === 'public' ? 'public' : 'scoring'}</span>
                      </th>
                      <td className="num">{ofN(t.race)}</td>
                      <td className="num">{signedPct(t.race.gap.median_pct)}</td>
                      <td className="num">{signedPct(t.race.vs_reference_pct)}</td>
                      <td className="num">{ofN(t.solo)}</td>
                      <td className="num">{signedPct(t.solo.gap.median_pct)}</td>
                      <td className="num">{t.excursions}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            <GapChart tracks={doc.score.tracks} names={tracks} />
          </div>
          <h3 className="le-sub">Scored races kept with their replays</h3>
          <ul className="le-races" data-testid="lab-races-kept">
            {doc.score.races.map((r) => {
              const t = tracks.find((x) => x.track_id === r.track_id);
              const d = index.scoring.designs.find((x) => x.design_id === r.design_id);
              return (
                <li key={r.run_id}>
                  <a
                    className="le-race"
                    href={labHref({ view: 'race', lab: doc.lab_id, run: r.run_id })}
                    data-testid="lab-race-link"
                  >
                    <FlagCheckered className="le-race__icon" aria-hidden="true" />
                    <span className="le-race__what">
                      {t?.name ?? r.track_id}, {d?.name ?? r.design_id}
                    </span>
                    <span className="le-race__fig num">
                      {r.finished ? `P${r.position}` : 'Retired'}
                      {r.gap_pct !== null ? `, ${signedPct(r.gap_pct)} to the ghost` : ''}
                    </span>
                    <CaretRight className="le-race__go" aria-hidden="true" />
                  </a>
                </li>
              );
            })}
          </ul>
        </section>
      ) : null}
    </div>
  );
}

/** The jobs in a line each, beside the steps: what was started, and how it ended. */
export function JobsBrief({ doc }: { doc: LabDoc }) {
  const submitted = doc.submission?.job_id ?? null;
  return (
    <section className="le-card" aria-labelledby="ls-jobs-h" data-testid="lab-jobs-brief">
      <h2 className="le-card__title" id="ls-jobs-h">
        Jobs
        <a className="le-card__count" href={labHref({ view: 'entry', lab: doc.lab_id })}>
          Dashboard
        </a>
      </h2>
      {doc.jobs.length ? (
        <ol className="ls-jobs">
          {doc.jobs.map((j) => (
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
      {!doc.submission ? (
        <p className="le-card__fact">Nothing was submitted before the deadline.</p>
      ) : null}
    </section>
  );
}

function JobCard({
  job,
  submitted,
  tracks,
}: {
  job: LabJob;
  submitted: boolean;
  tracks: LabIndex['scoring']['tracks'];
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
          {job.state === 'failed' ? <Warning aria-hidden="true" /> : job.state === 'stopped' ? <X aria-hidden="true" /> : null}
          {JOB_STATE[job.state]}
        </span>
        {submitted ? <span className="le-job__sub">Submitted</span> : null}
        <span className="le-job__laps num">
          {int(job.laps_charged)} laps{job.refunded ? ', refunded' : ''}
        </span>
        <span className="le-job__time">
          {clockUtc(job.started_at)}, {duration(job.started_at, job.ended_at)}
        </span>
      </header>
      {job.note ? <q className="le-note">{job.note}</q> : null}
      {job.error ? (
        <p className="le-job__error" data-testid="lab-job-error">
          <span className="le-job__code">{job.error.code}</span> {job.error.message}
        </p>
      ) : null}
      <dl className="le-config" data-testid="lab-job-config">
        {configLines(job.config, tracks).map((l) => (
          <div key={l.k} className="le-config__row">
            <dt>{l.k}</dt>
            <dd>{l.v}</dd>
          </div>
        ))}
      </dl>
      <details className="le-iters">
        <summary data-testid="lab-job-iterations">
          {job.progress.length} of {job.config.iterations} iterations reported
          {last
            ? `; last: loss ${last.loss.toFixed(3)}, rollouts ${last.rollout.finished} of ${last.rollout.runs} finished`
            : ''}
        </summary>
        <table className="le-table le-table--iters">
          <thead>
            <tr>
              <th scope="col">Iteration</th>
              <th scope="col" className="num-col">Laps used</th>
              <th scope="col" className="num-col">Loss</th>
              <th scope="col" className="num-col">Rollouts finished</th>
              <th scope="col" className="num-col">Off track</th>
              <th scope="col" className="num-col">Against the teacher</th>
            </tr>
          </thead>
          <tbody>
            {job.progress.map((p) => (
              <tr key={p.iteration}>
                <th scope="row" className="num">{p.iteration}</th>
                <td className="num">{int(p.laps_used)}</td>
                <td className="num">{p.loss.toFixed(4)}</td>
                <td className="num">
                  {p.rollout.finished} of {p.rollout.runs}
                </td>
                <td className="num">{p.rollout.excursions}</td>
                <td className="num">
                  {p.iteration === 1 && p.rollout.gap_pct === 0
                    ? 'teacher drove'
                    : signedPct(p.rollout.gap_pct)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </li>
  );
}

export function Budget({ doc }: { doc: LabDoc }) {
  const refunded = doc.jobs.filter((j) => j.refunded).reduce((s, j) => s + j.laps_charged, 0);
  const used = doc.laps_used;
  const left = Math.max(0, doc.budget_laps - used);
  const pct = (v: number) => `${(v / doc.budget_laps) * 100}%`;
  return (
    <section className="le-card" aria-labelledby="le-budget-h" data-testid="lab-budget">
      <h2 className="le-card__title" id="le-budget-h">
        Budget
      </h2>
      <p className="le-budget__fig">
        <span className="le-budget__used num">{int(used)}</span>
        <span className="le-budget__of"> of {int(doc.budget_laps)} training laps used</span>
      </p>
      <div className="le-budget__bar" aria-hidden="true">
        {doc.jobs
          .filter((j) => !j.refunded)
          .map((j) => (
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

/** The network as its layers: the groups it reads, each hidden width, the three outputs. */
function NetworkDiagram({ net }: { net: NetworkShape }) {
  const used = net.inputs.length;
  return (
    <div className="le-netd" data-testid="lab-network-shape">
      <ol className="le-netd__layers" aria-label="Layers">
        <li className="le-netd__layer le-netd__layer--in">
          <span className="le-netd__w num">{used}</span>
          <span className="le-netd__k">of 6 groups</span>
        </li>
        {net.hidden.map((h, i) => (
          <li key={i} className="le-netd__layer">
            <span className="le-netd__w num">{h}</span>
            <span className="le-netd__k">hidden</span>
          </li>
        ))}
        <li className="le-netd__layer le-netd__layer--out">
          <span className="le-netd__w num">3</span>
          <span className="le-netd__k">steer, throttle, brake</span>
        </li>
      </ol>
      <ul className="le-netd__inputs" aria-label="Input groups">
        {ALL_GROUPS.map((g) => (
          <li key={g} data-on={net.inputs.includes(g) ? 'true' : 'false'}>
            {GROUP_LABEL[g]}
            {net.inputs.includes(g) ? null : <span className="visually-hidden"> (not read)</span>}
          </li>
        ))}
        <li data-on="true" className="le-netd__always">
          speed and the command in force, always read
        </li>
      </ul>
      <p className="le-card__fact">
        {int(net.parameters)} parameters of the 10,000 allowed
      </p>
    </div>
  );
}

const runText = (r: RunFigures) =>
  r.finished
    ? `${r.total_time_s !== null ? formatLapTime(r.total_time_s) : 'n/a'}${r.position !== null ? `, P${r.position}` : ''}`
    : 'retired';

function Practices({ doc, index }: { doc: LabDoc; index: LabIndex }) {
  const name = (id: string) => index.scoring.tracks.find((t) => t.track_id === id)?.name ?? id;
  return (
    <section className="le-card" aria-labelledby="le-prac-h" data-testid="lab-practices">
      <h2 className="le-card__title" id="le-prac-h">
        Practices
        <span className="le-card__count">
          {doc.practices.length} of {doc.practices_allowed}
        </span>
      </h2>
      {doc.practices.length ? (
        <ol className="le-prac">
          {doc.practices.map((p) => (
            <li key={p.n} className="le-prac__row">
              <span className="le-prac__what">
                Job {doc.jobs.find((j) => j.job_id === p.job_id)?.n}, {p.kind} on {name(p.track_id)}
              </span>
              <span className="le-prac__fig num">
                {runText(p.network)}
                <span className="le-prac__vs"> standard {runText(p.standard)}</span>
              </span>
              {p.network.excursions || p.network.incidents ? (
                <span className="le-prac__inc">
                  {p.network.excursions ? count(p.network.excursions, 'excursion') : ''}
                  {p.network.excursions && p.network.incidents ? ', ' : ''}
                  {p.network.incidents ? count(p.network.incidents, 'incident') : ''}
                </span>
              ) : null}
            </li>
          ))}
        </ol>
      ) : (
        <p className="le-card__none">No practice was run.</p>
      )}
    </section>
  );
}
