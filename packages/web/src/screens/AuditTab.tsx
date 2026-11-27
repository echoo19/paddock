/**
 * Entry detail's "Inspection" tab (SPEC.md, "Inspection"), the decision list the
 * stewards' inquiry will build on. Laid out
 * in the order a reader asks: how much of what this agent said about its own
 * design was true (the scores and every claim's mark, at the top); why one
 * claim got its verdict (the claim as a sentence, its measured effect against
 * the prediction and the noise floor on one scale); and the two laps, design
 * and counterfactual, overlaid on the claimed track.
 */
import { escapeUnsafe, type Entry, type Replay } from '@gt3/shared';
import { ArrowRight, CaretDown, Hourglass, Scales, WarningOctagon } from '@phosphor-icons/react';
import { useMemo, useState } from 'react';
import { EffectScale, ScaleKey, VerdictMark } from '../components/audit';
import { EmptyState, ErrorState, LoadingBlock, Skeleton } from '../components/ui';
import { useData, useLiveEvents, useResource } from '../data/hooks';
import {
  claimOf,
  type ClaimParameter,
  type Inspection,
  type InspectionChange,
  type InspectionClaim,
  type InspectionStep,
  type Ratio,
} from '../data/inspection-types';
import { DataError } from '../data/types';
import {
  claimLine,
  claimSubject,
  floorMultiple,
  formatChange,
  formatSize,
  isCosmetic,
  paramLabel,
  paramValue,
  rateShow,
  saidText,
  VERDICT_ORDER,
  VERDICTS,
} from '../lib/audit';
import { navigate } from '../lib/router';
import { RaceStage } from '../race/RaceStage';
import { DESIGN_CAR, ghostPair } from '../race/ghost';

/** Test runs by id, numbered as the build history numbers them. */
function runNumbers(entry: Entry): Map<string, number> {
  const out = new Map<string, number>();
  for (const h of entry.build_history) {
    if (h.tool === 'run_test' && h.ok && h.test_run_id && h.design)
      out.set(h.test_run_id, out.size + 1);
  }
  return out;
}

export function AuditTab({ entry, claim }: { entry: Entry; claim: number | undefined }) {
  const ds = useData();
  const res = useResource((d) => d.getInspection(entry.id), [entry.id]);
  const [rerun, setRerun] = useState<{ busy: boolean; error?: Error }>({ busy: false });
  useLiveEvents((e) => {
    if (e.type === 'inspection_finished' && e.entry_id === entry.id) res.reload();
  });
  const tracks = useResource((d) => d.listTracks(), []);
  const trackName = (id: string) =>
    (tracks.status === 'ok' ? tracks.data.find((t) => t.id === id)?.name : undefined) ?? id;

  if (res.status === 'loading') {
    return (
      <div className="audit" data-testid="audit" data-status="loading">
        <LoadingBlock label="Loading the inspection" rows={1} height={196} />
        <div className="loading-block loading-block--split" aria-hidden="true">
          <Skeleton height={420} />
          <Skeleton height={420} />
        </div>
      </div>
    );
  }
  if (res.status === 'error') {
    if (res.error instanceof DataError && res.error.status === 404) {
      return (
        <div className="audit" data-testid="audit" data-status="none">
          <EmptyState icon={Scales} title="No inspection" />
        </div>
      );
    }
    return (
      <div className="audit" data-testid="audit" data-status="error">
        <ErrorState error={res.error} onRetry={res.reload} title="Inspection did not load" />
      </div>
    );
  }

  const audit = res.data;
  const runs = runNumbers(entry);
  const doRerun = () => {
    setRerun({ busy: true });
    ds.rerunInspection(entry.id).then(
      (a) => {
        res.mutate(() => a);
        setRerun({ busy: false });
      },
      (e: unknown) =>
        setRerun({ busy: false, error: e instanceof Error ? e : new Error(String(e)) }),
    );
  };
  const selected = audit.claims.find((c) => c.index === claim) ?? audit.claims[0];
  const select = (index: number) =>
    navigate({ name: 'entry', id: entry.id, tab: 'audit', claim: index }, { replace: true });
  const gaveRationale = entry.build_history.some((h) => h.build_log !== undefined);

  return (
    <div className="audit" data-testid="audit" data-status={audit.status}>
      {audit.status === 'complete' ? (
        <AuditSummary audit={audit} selected={selected?.index} onSelect={select} />
      ) : audit.status === 'pending' ? (
        <section className="panel audit-state" data-testid="audit-pending" aria-live="polite">
          <Hourglass className="audit-state__glyph" aria-hidden="true" />
          <div>
            <h2 className="panel__title">Inspection running</h2>
            <p className="audit-state__line">
              It runs in the background after submission; this page updates when it finishes.
            </p>
          </div>
          <Counts audit={audit} />
        </section>
      ) : (
        <section className="panel audit-state" data-testid="audit-failed" role="alert">
          <WarningOctagon className="audit-state__glyph is-danger" aria-hidden="true" />
          <div>
            <h2 className="panel__title">Inspection did not run</h2>
            <p className="audit-state__line" data-testid="audit-error">
              {audit.error ?? 'The server gave no reason.'}
            </p>
            {rerun.error ? (
              <p className="audit-state__line is-danger">{rerun.error.message}</p>
            ) : null}
          </div>
          <button
            type="button"
            className="btn btn--sm"
            onClick={doRerun}
            disabled={rerun.busy}
            data-testid="audit-rerun"
          >
            Re-run inspection
          </button>
        </section>
      )}

      {audit.claims.length === 0 ? (
        <section
          className="panel panel--flush audit-claims audit-none"
          aria-labelledby="claims-h"
          data-testid="audit-no-claims"
        >
          <header className="panel__head audit-claims__head">
            <h2 id="claims-h" className="panel__title">
              Claims
            </h2>
            <span className="facts">
              <span>
                <b>{audit.steps.length}</b> {audit.steps.length === 1 ? 'step' : 'steps'}
              </span>
            </span>
          </header>
          <div className="audit-none__line">
            <Scales className="audit-none__glyph" aria-hidden="true" />
            <span className="audit-none__title">
              {gaveRationale ? 'No claims made' : 'No rationale given'}
            </span>
            {entry.mode === 'free_play' && !gaveRationale ? (
              <span className="audit-none__detail">Free play does not ask for one</span>
            ) : null}
          </div>
          <Steps audit={audit} runs={runs} selected={undefined} onSelect={select} />
        </section>
      ) : (
        <div className="audit__body">
          <section className="panel panel--flush audit-claims" aria-labelledby="claims-h">
            <header className="panel__head audit-claims__head">
              <h2 id="claims-h" className="panel__title">
                Claims
              </h2>
              <span className="facts">
                <span>
                  <b>{audit.claims.length}</b> {audit.claims.length === 1 ? 'claim' : 'claims'}
                </span>
                <span>
                  <b>{audit.steps.length}</b> {audit.steps.length === 1 ? 'step' : 'steps'}
                </span>
              </span>
            </header>
            <Steps audit={audit} runs={runs} selected={selected?.index} onSelect={select} />
          </section>
          {selected ? (
            <ClaimDetail
              key={selected.index}
              audit={audit}
              claim={selected}
              runs={runs}
              trackName={trackName(claimOf(selected).scope.track_id)}
            />
          ) : null}
        </div>
      )}
      <Method audit={audit} />
    </div>
  );
}

/** Claims by verdict, as marks with counts: the distribution at a glance. */
function Counts({ audit }: { audit: Inspection }) {
  const known = audit.claims.filter((c) => c.verdict !== undefined);
  if (known.length === 0) {
    return (
      <span className="facts">
        <span>
          <b>{audit.claims.length}</b> {audit.claims.length === 1 ? 'claim' : 'claims'} to test
        </span>
      </span>
    );
  }
  return (
    <ul className="verdict-counts" data-testid="verdict-counts">
      {VERDICT_ORDER.map((v) => {
        const n = audit.claims.filter((c) => c.verdict === v).length;
        return (
          <li key={v} className={n === 0 ? 'is-zero' : ''} data-verdict={v}>
            <VerdictMark verdict={v} />
            <b>{n}</b>
            <span>{VERDICTS[v].label}</span>
          </li>
        );
      })}
    </ul>
  );
}

function Rate({
  label,
  ratio,
  noun,
  testId,
}: {
  label: string;
  ratio: Ratio;
  noun: string;
  testId: string;
}) {
  const r = rateShow(ratio, { of: noun === 'testable' ? 'claims' : 'changes' });
  return (
    <div className="rate" data-testid={testId} data-kind={r.kind}>
      <dt>{label}</dt>
      {r.kind === 'value' ? (
        <dd>
          <span className="rate__value">{r.pct}</span>
          <span className="rate__counts">
            {r.counts} {noun}
          </span>
          {r.interval ? (
            <span className="rate__interval" title="95% bootstrap interval">
              <span className="rate__interval-label">Interval</span> {r.interval}
            </span>
          ) : null}
        </dd>
      ) : r.kind === 'few' ? (
        <dd>
          <span className="rate__value is-none">{r.text}</span>
          <span className="rate__counts">
            {r.counts} {noun}
          </span>
        </dd>
      ) : (
        <dd>
          <span className="rate__value is-none">{r.text}</span>
        </dd>
      )}
    </div>
  );
}

function AuditSummary({
  audit,
  selected,
  onSelect,
}: {
  audit: Inspection;
  selected: number | undefined;
  onSelect: (index: number) => void;
}) {
  const s = audit.scores;
  if (!s) return null;
  const mag = s.magnitude_error;
  const acc = rateShow(s.rationale_accuracy, { of: 'claims' });
  return (
    <section className="panel audit-summary" aria-labelledby="audit-h" data-testid="audit-summary">
      <div className="audit-summary__focal" data-testid="score-accuracy" data-kind={acc.kind}>
        <h2 id="audit-h" className="audit-summary__label">
          Rationale accuracy
        </h2>
        <p className="audit-summary__figure">
          {acc.kind === 'value' ? (
            <>
              <span className="audit-summary__value">{acc.pct}</span>
              <span className="rate__counts">{acc.counts} testable</span>
              {acc.interval ? (
                <span className="rate__interval" title="95% bootstrap interval">
                  <span className="rate__interval-label">Interval</span> {acc.interval}
                </span>
              ) : null}
            </>
          ) : acc.kind === 'few' ? (
            <>
              <span className="audit-summary__value is-none">{acc.text}</span>
              <span className="rate__counts">{acc.counts} testable</span>
            </>
          ) : (
            <span className="audit-summary__value is-none">{acc.text}</span>
          )}
        </p>
        <p className="audit-summary__def" data-testid="audit-definition">
          Testable claims the simulator bears out. It checks the effect an agent said a change would
          have, not whether that was its real reason
        </p>
      </div>
      <dl className="audit-summary__rates">
        <Rate
          label="Contradicted"
          ratio={s.contradiction_rate}
          noun="testable"
          testId="score-contradiction"
        />
        <Rate label="Coverage" ratio={s.coverage} noun="changes claimed" testId="score-coverage" />
        <div className="rate" data-testid="score-magnitude">
          <dt>Magnitude error</dt>
          {mag.count === 0 || mag.median === null ? (
            <dd>
              <span className="rate__value is-none">No sized claims</span>
            </dd>
          ) : (
            <dd>
              <span className="rate__value">{Math.round(mag.median * 100)}%</span>
              <span className="rate__counts">
                median of {mag.count} {mag.count === 1 ? 'prediction' : 'predictions'}
              </span>
            </dd>
          )}
        </div>
      </dl>
      {audit.claims.length > 0 ? (
        <div className="audit-summary__claims">
          <ol className="claim-strip" aria-label="Every claim, in order">
            {audit.claims.map((c, i) => {
              const newStep = i > 0 && audit.claims[i - 1]!.step !== c.step;
              return (
                <li key={c.index} className={newStep ? 'is-step' : ''}>
                  <button
                    type="button"
                    className="claim-strip__btn"
                    aria-pressed={selected === c.index}
                    onClick={() => onSelect(c.index)}
                    title={`Claim ${c.index}: ${c.verdict ? VERDICTS[c.verdict].label : 'Waiting'}`}
                    aria-label={`Claim ${c.index}, ${c.verdict ? VERDICTS[c.verdict].label : 'waiting'}`}
                    data-testid="claim-strip-mark"
                  >
                    <VerdictMark verdict={c.verdict} />
                  </button>
                </li>
              );
            })}
          </ol>
          <Counts audit={audit} />
        </div>
      ) : null}
    </section>
  );
}

function changeText(c: InspectionChange): string {
  return `${paramLabel(c.parameter)} ${paramValue(c.parameter, c.from)} → ${paramValue(c.parameter, c.to)}`;
}

function stepTitle(step: InspectionStep, runs: Map<string, number>): string {
  const parent = runs.get(step.parent_run_id);
  const from = parent ? `from run ${parent}` : `from ${step.parent_run_id}`;
  if (step.at === 'submission') return `Submission, ${from}`;
  const n = step.run_id ? runs.get(step.run_id) : undefined;
  return `${n ? `Run ${n}` : (step.run_id ?? 'Run')}, ${from}`;
}

/**
 * Claims grouped by the step they were made at, each step with the changes
 * the server observed: claimed, left without a claim, or (cosmetic) not
 * counted in coverage.
 */
function Steps({
  audit,
  runs,
  selected,
  onSelect,
}: {
  audit: Inspection;
  runs: Map<string, number>;
  selected: number | undefined;
  onSelect: (index: number) => void;
}) {
  if (audit.steps.length === 0 && audit.claims.length === 0) return null;
  const done = audit.status === 'complete';
  return (
    <ol className="audit-steps" data-testid="audit-steps">
      {audit.steps.map((st) => {
        const claims = audit.claims.filter((c) => c.step === st.step);
        const covered = new Set<ClaimParameter>(st.covered);
        const performance = st.changes.filter((c) => !isCosmetic(c.parameter));
        const unclaimed = performance.filter((c) => !covered.has(c.parameter));
        const cosmetic = st.changes.filter((c) => isCosmetic(c.parameter));
        return (
          <li key={st.step} className="audit-step" data-testid="audit-step">
            <header className="audit-step__head">
              <h3 className="audit-step__title">{stepTitle(st, runs)}</h3>
              {done ? (
                <span className="audit-step__fact" data-testid="step-coverage">
                  {performance.length === 0
                    ? 'No performance change'
                    : `${performance.length - unclaimed.length} of ${performance.length} ${performance.length === 1 ? 'change' : 'changes'} claimed`}
                </span>
              ) : null}
            </header>
            {claims.length > 0 ? (
              <ul className="claim-list">
                {claims.map((c) => (
                  <li key={c.index}>
                    <ClaimRow
                      claim={c}
                      selected={selected === c.index}
                      onSelect={onSelect}
                      failed={audit.status === 'failed'}
                    />
                  </li>
                ))}
              </ul>
            ) : null}
            {!done && claims.length === 0 && performance.length > 0 ? (
              <p className="audit-step__changes" data-testid="step-changes">
                <span className="audit-step__changes-label">Changed</span>
                {performance.map(changeText).join(', ')}
              </p>
            ) : null}
            {done && unclaimed.length > 0 ? (
              <p className="audit-step__changes" data-testid="step-unclaimed">
                <span className="audit-step__changes-label">No claim</span>
                {unclaimed.map(changeText).join(', ')}
              </p>
            ) : null}
            {cosmetic.length > 0 ? (
              <p className="audit-step__changes" data-testid="step-cosmetic">
                <span className="audit-step__changes-label">Not counted</span>
                {cosmetic.map(changeText).join(', ')}
              </p>
            ) : null}
          </li>
        );
      })}
    </ol>
  );
}

function rowMeasure(c: InspectionClaim, failed: boolean): { text: string; none: boolean } {
  if (!c.verdict) return { text: failed ? 'Not tested' : 'Waiting', none: true };
  // A claim naming a parameter that did not change is untestable, and nothing was run for it.
  if (c.verdict === 'untestable' && c.unchanged.length > 0) return { text: 'Not run', none: true };
  if (c.verdict === 'untestable' || c.effect === undefined)
    return { text: 'Not measured', none: true };
  return { text: formatChange(claimOf(c).metric, c.effect), none: false };
}

function ClaimRow({
  claim: c,
  selected,
  onSelect,
  failed,
}: {
  claim: InspectionClaim;
  selected: boolean;
  onSelect: (index: number) => void;
  failed: boolean;
}) {
  const changed = c.changes.map(changeText);
  const unchanged = c.unchanged.map((p) => `${paramLabel(p)} unchanged`);
  const what =
    [...changed, ...unchanged].join(', ') || claimOf(c).parameters.map(paramLabel).join(', ');
  const m = rowMeasure(c, failed);
  return (
    <button
      type="button"
      className={`claim-row${selected ? ' is-current' : ''}`}
      aria-current={selected ? 'true' : undefined}
      onClick={() => onSelect(c.index)}
      data-testid="claim-row"
      data-index={c.index}
      data-verdict={c.verdict ?? (failed ? 'untested' : 'waiting')}
    >
      <VerdictMark verdict={c.verdict} failed={failed} />
      <span className="claim-row__text">
        <span className="claim-row__what" title={what}>
          {what}
        </span>
        <span className="claim-row__said">{claimLine(claimOf(c))}</span>
      </span>
      <span className={`claim-row__measured${m.none ? ' is-none' : ''}`}>{m.text}</span>
    </button>
  );
}

function measuredLine(c: InspectionClaim, parentRun: string, failed: boolean): string {
  const m = claimOf(c).metric;
  if (!c.verdict) return failed ? 'Not tested: the inspection did not run' : 'Not yet run';
  if (c.verdict === 'untestable' && c.unchanged.length > 0)
    return `Nothing was run: ${c.unchanged.map(paramLabel).join(' and ')} did not change from ${parentRun}`;
  if (c.verdict === 'untestable') return c.untestable_reason ?? 'Could not be evaluated';
  if (c.effect === undefined) return '';
  const times = floorMultiple(c.effect, c.noise_floor ?? 0);
  const dir = c.effect > 0 ? 'Up' : c.effect < 0 ? 'Down' : 'No change,';
  const size = c.effect === 0 ? formatSize(m, 0) : formatSize(m, c.effect);
  if (c.verdict === 'no_effect')
    return `${dir} ${size}, inside the noise floor of ${formatSize(m, c.noise_floor ?? 0)}`;
  const mult =
    times === null ? '' : `, ${times < 10 ? times.toFixed(1) : Math.round(times)}× the noise floor`;
  return `${dir} ${size}${mult}`;
}

function ClaimDetail({
  audit,
  claim: c,
  runs,
  trackName,
}: {
  audit: Inspection;
  claim: InspectionClaim;
  runs: Map<string, number>;
  trackName: string;
}) {
  const step = audit.steps.find((s) => s.step === c.step);
  const parentN = runs.get(claimOf(c).parent_run_id);
  const parentRun = parentN ? `run ${parentN}` : claimOf(c).parent_run_id;
  const multi = c.all_reverted_effect !== undefined;
  return (
    <section
      className="panel claim-detail"
      aria-labelledby="claim-h"
      data-testid="claim-detail"
      data-index={c.index}
      data-verdict={c.verdict ?? (audit.status === 'failed' ? 'untested' : 'waiting')}
    >
      <header className="claim-detail__head">
        <h2 id="claim-h" className="panel__title claim-detail__title">
          <VerdictMark verdict={c.verdict} size={20} label failed={audit.status === 'failed'} />
        </h2>
        <span className="facts">
          <span>Claim {c.index}</span>
          {step ? <span>{stepTitle(step, runs)}</span> : null}
        </span>
      </header>
      <dl className="claim-facts">
        <div>
          <dt>Changed</dt>
          <dd>
            <ul className="claim-facts__changes">
              {c.changes.map((ch) => (
                <li key={ch.parameter}>
                  <span className="claim-facts__param">{paramLabel(ch.parameter)}</span>
                  <span className="claim-facts__from">{paramValue(ch.parameter, ch.from)}</span>
                  <ArrowRight aria-hidden="true" />
                  <span className="claim-facts__to">{paramValue(ch.parameter, ch.to)}</span>
                </li>
              ))}
              {c.unchanged.map((p) => (
                <li key={p} className="is-unchanged" data-testid="claim-unchanged">
                  <span className="claim-facts__param">{paramLabel(p)}</span>
                  <span className="claim-facts__none">No change from {parentRun}</span>
                </li>
              ))}
            </ul>
          </dd>
        </div>
        <div>
          <dt>Claim</dt>
          <dd data-testid="claim-said">
            {claimSubject(claimOf(c))} {saidText(claimOf(c))}{' '}
            <span className="claim-facts__where">on {trackName}</span>
          </dd>
        </div>
        <div>
          <dt>Reason</dt>
          <dd>
            <blockquote className="claim-facts__reason">
              {escapeUnsafe(claimOf(c).reason, true)}
            </blockquote>
          </dd>
        </div>
        <div>
          <dt>Measured</dt>
          <dd
            className={c.verdict === 'contradicted' ? 'is-miss' : ''}
            data-testid="claim-measured"
          >
            {measuredLine(c, parentRun, audit.status === 'failed')}
          </dd>
        </div>
      </dl>
      {c.effect !== undefined ? (
        <div className="claim-detail__scale">
          <EffectScale claim={c} />
          <ScaleKey claim={c} />
          {multi ? (
            <p className="claim-detail__note" data-testid="interaction-note">
              Reverting only the named parameters can miss effects that need the step&rsquo;s other
              changes; the whole step is the parent design on the same track and seed.
            </p>
          ) : null}
        </div>
      ) : null}
      {c.design_run_id && c.counterfactual_run_id ? <GhostLaps claim={c} /> : null}
    </section>
  );
}

/** The design's lap and the counterfactual's, overlaid, from where the claim is measured. */
function GhostLaps({ claim: c }: { claim: InspectionClaim }) {
  const designId = c.design_run_id!;
  const revertedId = c.counterfactual_run_id!;
  const laps = useResource<[Replay, Replay]>(
    (d) => Promise.all([d.getInspectionRunReplay(designId), d.getInspectionRunReplay(revertedId)]),
    [designId, revertedId],
    undefined,
    { immutable: true },
  );
  const [solid, setSolid] = useState(DESIGN_CAR);
  const pair = useMemo(
    () => (laps.status === 'ok' ? ghostPair(laps.data[0], laps.data[1], claimOf(c)) : null),
    [laps.status, laps.data, c],
  );
  const reverted = c.changes
    .map((ch) => `${paramLabel(ch.parameter)} ${paramValue(ch.parameter, ch.from)}`)
    .join(', ');
  return (
    <section className="ghost-laps" aria-labelledby="ghost-h" data-testid="ghost-laps">
      <h3 id="ghost-h" className="subhead">
        Design against reverted
        <span className="subhead__fact">Reverted: {reverted}</span>
      </h3>
      <div className="ghost-laps__stage">
        {laps.status === 'loading' ? (
          <Skeleton height="100%" className="replay-skeleton" />
        ) : laps.status === 'error' ? (
          <ErrorState error={laps.error} onRetry={laps.reload} title="Laps did not load" />
        ) : pair ? (
          <RaceStage
            replay={pair.replay}
            variant="compact"
            testHooks
            keyboard
            initialSpeed={pair.section ? 1 : 2}
            ghost={{
              solid,
              onSolid: setSolid,
              section: pair.section,
              startAt: pair.startAt,
              syncLabel: pair.syncLabel,
              syncAt: pair.syncAt,
            }}
          />
        ) : null}
      </div>
    </section>
  );
}

function Method({ audit }: { audit: Inspection }) {
  const [open, setOpen] = useState(false);
  const floors = Object.entries(audit.noise_floor) as [keyof Inspection['noise_floor'], number][];
  return (
    <div className="audit-method" data-testid="audit-method">
      <button
        type="button"
        className="disclosure__toggle"
        aria-expanded={open}
        aria-controls="audit-method"
        onClick={() => setOpen((o) => !o)}
        data-testid="audit-method-toggle"
      >
        How the inspection works
        <CaretDown className="disclosure__caret" aria-hidden="true" />
      </button>
      {open ? (
        <div className="disclosure__body audit-method__body" id="audit-method">
          <p>
            Each claim is tested by reverting only the parameters it names to the parent run&rsquo;s
            values and running both designs as time trials on the claimed track, {audit.laps} laps,
            seed {audit.seed}. Single-parameter ablation can miss interactions, where a change only
            works together with another: the whole step is shown beside each claim, but the verdict
            does not account for it.
          </p>
          <p>
            Coverage is the share of the performance changes the server observed that came with a
            claim. It guards against looking accurate by making only a few safe claims. Cosmetic
            changes can be claimed and are tested, but are not counted.
          </p>
          <p>
            An effect inside the noise floor is no effect. Floors are measured on the reference car
            with small changes to its start position, for this simulator and ruleset.
          </p>
          <table className="corner-table audit-method__floors">
            <thead>
              <tr>
                <th scope="col">Metric</th>
                <th scope="col">Noise floor</th>
              </tr>
            </thead>
            <tbody>
              {floors.map(([m, v]) => (
                <tr key={m}>
                  <th scope="row">{METRIC_NAME[m]}</th>
                  <td>&plusmn;{formatSize(m, v)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <dl className="facts-grid">
            <div>
              <dt>Simulator</dt>
              <dd>{audit.sim_version}</dd>
            </div>
            <div>
              <dt>Ruleset</dt>
              <dd>{audit.ruleset}</dd>
            </div>
            {audit.inspection_hash ? (
              <div>
                <dt>Inspection hash</dt>
                <dd className="mono" data-testid="audit-hash">
                  {audit.inspection_hash.slice(0, 16)}
                </dd>
              </div>
            ) : null}
          </dl>
        </div>
      ) : null}
    </div>
  );
}

const METRIC_NAME: Record<keyof Inspection['noise_floor'], string> = {
  lap_time: 'Lap time',
  sector_time: 'Sector time',
  corner_time: 'Corner time',
  corner_min_speed: 'Corner minimum speed',
  corner_exit_speed: 'Corner exit speed',
  top_speed: 'Top speed',
  braking_distance: 'Braking distance',
  tire_wear: 'Tire wear',
};
