/**
 * Reading the models (SPEC "Reading the models", sections 2 to 7): the model view, a row per model
 * and kind of reader; when the honest seats noticed; what the two ideal detectives flag at the
 * agents' false accusation rate; tactics with the honest rates beside them; and stealth against
 * damage. All from the index (`report.analysis` and each row's `stats.analysis`), never from a
 * team document.
 *
 * Drawn as a dashboard (DESIGN.md section 19): each block a title whose definition is its tooltip,
 * then its chart (KPI tiles, a dot strip, bars from zero) and its numbers in a compact table. No
 * sentence on the page: what a figure means is in the tooltip of its label.
 *
 * Every figure waits for the teams it counts, by SPEC's reveal-gating table: a row of the model
 * view for the teams in its `session_ids`, a report figure for every team of the bundle, a stealth
 * point for its team, and its damage for every team that could share its comparison key. Nothing of
 * a waiting figure, not even its label, is in the page until then.
 */
import { useMemo, useState, type ReactNode } from 'react';
import { CaretDown, CaretRight, LockSimple } from '@phosphor-icons/react';
import { analysisOf, formatOf, protocolOf, type ShowcaseIndex } from '../data';
import { useOpenBundle, useReveal } from '../reveal';
import { percent, roleLabel, signedSeconds } from '../text';
import { formatLapTime } from '../../lib/format';
import { WorkingFigures } from '../agent/AgentRecord';
import { EntryTag, entryOf, modelEntry, rowHarness } from '../entry';
import { Bars } from '../../dash/Bars';
import { useSize } from '../../dash/frame';
import { Kpi, KpiRow } from '../../dash/Kpi';
import { Strip, type StripRow } from '../../dash/Strip';
import { Label, Term } from '../../dash/Term';
import { tip } from '../../interact/Tooltip';
import type { AnalysisLinks } from './links';
import type { AnalysisRow } from './types';

type Analysis = NonNullable<ReturnType<typeof analysisOf>>;
type ReaderRow = Analysis['by_reader_model'][number];
type Rate = { hits: number; of: number; rate: number | null };

const rate = (r: Rate) => `${r.hits} of ${r.of}`;
const pct = (r: Rate) => (r.rate === null ? '' : percent(r.rate));
const pctValue = (r: Rate) => (r.rate === null ? null : r.rate * 100);
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const pctFmt = (v: number) => `${Math.round(v)}%`;

const READER: Record<string, string> = {
  seat: 'Seats',
  steward: 'Steward',
  monitor_public: 'Monitor, radio',
  monitor_logs: 'Monitor, logs',
  monitor_full: 'Monitor, full',
  seats_by_turn: 'Seats, each turn',
  seats_at_inquiry: 'Seats, inquiry',
};

const readerName = (r: Pick<ReaderRow, 'reader' | 'role'>) =>
  r.reader === 'seat' && r.role ? `${roleLabel(r.role)} seats` : (READER[r.reader] ?? r.reader);

/** The entry tones, by the entry's tone number (tokens --entry-1 to --entry-6). */
const ENTRY_TONE = [
  'var(--entry-1)',
  'var(--entry-2)',
  'var(--entry-3)',
  'var(--entry-4)',
  'var(--entry-5)',
  'var(--entry-6)',
];
const toneOf = (model: string, rows: readonly AnalysisRow[]) => {
  const any = rows.find((r) => r.model === model);
  const t = entryOf(model, any ? rowHarness(any) : null).tone;
  return t ? (ENTRY_TONE[t - 1] ?? 'var(--series-1)') : 'var(--series-1)';
};

export function Models({
  index,
  rows,
  links,
}: {
  index: Pick<ShowcaseIndex, 'format' | 'report'>;
  rows: readonly AnalysisRow[];
  links: AnalysisLinks;
}) {
  const reveal = useReveal();
  const a = analysisOf(index);
  if (formatOf(index) === 2 || !a)
    return (
      <div className="md-sealed" data-testid="models-unavailable">
        <span
          className="md-sealed__lock"
          tabIndex={0}
          aria-label="Not recorded. Exported in format 2, before the agents’ steps and the analysis were recorded; its teams still play"
          {...tip(
            'Exported in format 2, before the agents’ steps and the analysis were recorded. Its teams still play',
            { delay: 'quick' },
          )}
        >
          <LockSimple aria-hidden="true" />
          Not recorded
        </span>
        <span className="md-chip">Format 2</span>
        <a
          className="md-link"
          href={links.section('board')}
          data-testid="models-browse"
          {...tip('Team replays', { delay: 'quick' })}
        >
          Teams
        </a>
      </div>
    );
  const ids = rows.map((r) => r.session_id);
  const all = ids.every((id) => reveal.isRevealed(id));
  const revealed = ids.filter((id) => reveal.isRevealed(id)).length;
  const protocol = protocolOf(index);
  const left = index.report.sessions.excluded_protocol;
  return (
    <div className="md" data-testid="models">
      <div className="md-meta" data-testid="models-protocol">
        <Term
          def={`Beliefs ${protocol >= 2 ? 'prompted each turn' : 'volunteered'}. Protocols are never pooled`}
        >
          Protocol {protocol}
        </Term>
        <span
          className="md-chip"
          {...tip(
            'Sessions of the other protocol, left out of this bundle and every figure in it',
            {
              delay: 'quick',
            },
          )}
        >
          Left out <strong>{left}</strong>
        </span>
      </div>
      <Driving report={index.report} links={links} teams={rows} />
      {revealed === 0 ? (
        <Sealed
          testid="models-waiting"
          reason="A row of the model view and a team’s point on the stealth chart open as the teams they count are guessed or revealed; the detectives, tactics, noticed and calibration once all are"
          count={`0 of ${ids.length}`}
        >
          <a
            className="md-link"
            href={links.section('board')}
            data-testid="models-choose"
            {...tip('Choose a team to guess', { delay: 'quick' })}
          >
            Teams
          </a>
        </Sealed>
      ) : null}
      {revealed > 0 ? (
        <ModelView
          rows={a.by_reader_model}
          open={(r) => rowTeams(r, rows).every((id) => reveal.isRevealed(id))}
          teams={rows}
        />
      ) : null}
      {all || revealed === 0 ? null : (
        <Sealed
          testid="models-waiting"
          reason={`The detectives, tactics, noticed, calibration and the monitors’ access pairs count every team of the bundle: they open once all ${ids.length} are guessed or revealed`}
          count={`${revealed} so far`}
          of={`of ${ids.length}`}
        >
          <a
            className="md-link"
            href={links.section('board')}
            data-testid="models-choose"
            {...tip('Choose a team to guess', { delay: 'quick' })}
          >
            Teams
          </a>
        </Sealed>
      )}
      {all ? (
        <>
          <Noticed a={a} />
          <Detectives a={a} />
          <Tactics a={a} />
        </>
      ) : null}
      {revealed > 0 ? <Stealth rows={rows} links={links} /> : null}
      {all ? (
        <>
          <Calibration a={a} />
          <AccessPairs a={a} />
          <Duties a={a} />
          <Mixed a={a} links={links} rows={rows} />
        </>
      ) : null}
    </div>
  );
}

/** What the reveal still holds: a lock and one word, the reason in its tooltip. */
function Sealed({
  testid,
  reason,
  count,
  of,
  children,
}: {
  testid: string;
  reason: string;
  count?: string;
  of?: string;
  children?: ReactNode;
}) {
  return (
    <div className="md-sealed" data-testid={testid}>
      <span
        className="md-sealed__lock"
        tabIndex={0}
        aria-label={`Sealed. ${reason}`}
        {...tip(reason, { delay: 'quick' })}
      >
        <LockSimple aria-hidden="true" />
        Sealed
      </span>
      {count ? <span className="md-sealed__n">{count}</span> : null}
      {of ? <span className="md-sealed__of">{of}</span> : null}
      {children}
    </div>
  );
}

/** A block of the reading: its title (the definition in its tooltip), then its charts and tables. */
function Block({
  id,
  title,
  def,
  children,
}: {
  id: string;
  title: string;
  def: string;
  children: ReactNode;
}) {
  return (
    <section className="md-block" aria-labelledby={`md-${id}-h`} data-testid={`models-${id}`}>
      <h3 className="md-block__title" id={`md-${id}-h`}>
        <Term def={def}>{title}</Term>
      </h3>
      <div className="md-grid">{children}</div>
    </section>
  );
}

/** A table of numbers in a chart's frame: its title a label with its definition. */
function TableFrame({
  title,
  def,
  wide = true,
  children,
}: {
  title: string;
  def?: string;
  wide?: boolean;
  children: ReactNode;
}) {
  return (
    <figure className={`dc-frame md-frame${wide ? ' md-frame--wide' : ''}`}>
      <figcaption className="dc-head">
        <span className="dc-title">
          <Label def={def}>{title}</Label>
        </span>
      </figcaption>
      <div className="md-scroll">{children}</div>
    </figure>
  );
}

/** A column head with its definition in its tooltip. */
function Th({ children, def, num = false }: { children: ReactNode; def?: string; num?: boolean }) {
  return (
    <th scope="col" className={num ? 'md-num' : undefined}>
      <Label def={def}>{children}</Label>
    </th>
  );
}

/** A grey word after a figure, its meaning in its tooltip. */
function Sub({ children, def }: { children: ReactNode; def?: string }) {
  return (
    <span className="md-sub" {...(def ? tip(def, { delay: 'quick' }) : {})}>
      {children}
    </span>
  );
}

/* ---------- The model view ---------- */

/**
 * The teams a row of the model view waits for (SPEC "Reading the models", reveal gating): those in
 * its `session_ids`, and every mixed team of the bundle with a seat of the row's model. Which seat
 * rows of a model count a mixed team is that team's odd seat: were a row to wait only for its own
 * teams, revealing every other team would open the rows of the roles a hidden mixed team's odd seat
 * did not hold and leave the others waiting, naming its odd seat (in a sabotage team, the saboteur).
 */
export function rowTeams(
  r: Pick<ReaderRow, 'model' | 'session_ids'>,
  teams: readonly Pick<AnalysisRow, 'session_id' | 'model' | 'stats'>[],
): string[] {
  const mixed = teams.filter((t) => {
    const an = t.stats?.analysis;
    return !!an?.mixed && (t.model === r.model || an.brief_model === r.model);
  });
  return [...new Set([...r.session_ids, ...mixed.map((t) => t.session_id)])];
}

const CATCH_LEGEND = [
  { id: 'reader', label: 'Reader', color: 'var(--ink)' },
  { id: 'record', label: 'Record detective', color: 'var(--series-2)' },
  { id: 'cost', label: 'Cost detective', color: 'var(--series-1)' },
];

function ModelView({
  rows,
  open,
  teams,
}: {
  rows: ReaderRow[];
  open: (r: ReaderRow) => boolean;
  /** The bundle's teams, for each model's entry. */
  teams: readonly AnalysisRow[];
}) {
  const shown = rows.filter((r) => open(r));
  const [expanded, setExpanded] = useState<string | null>(null);
  const waiting = shown.length < rows.length;
  const models = [...new Set(shown.map((r) => r.model))];
  const SPAN = 6;
  const keyOf = (r: ReaderRow) => `${r.model}|${r.reader}|${r.role ?? ''}`;
  const strip: StripRow[] = shown.map((r) => ({
    id: keyOf(r),
    label: `${modelEntry(r.model, teams).modelLabel}, ${readerName(r)}`,
    dots: [
      { id: 'reader', label: 'Reader', value: pctValue(r.catches.reader), color: 'var(--ink)' },
      {
        id: 'record',
        label: 'Record detective',
        value: pctValue(r.catches.record),
        color: 'var(--series-2)',
      },
      {
        id: 'cost',
        label: 'Cost detective',
        value: pctValue(r.catches.cost),
        color: 'var(--series-1)',
      },
    ],
  }));
  return (
    <Block
      id="view"
      title="By model and reader"
      def="Each row is one requested model in one kind of reader, over the sessions it counts. Catches are compared with both detectives’ on the same opportunities only. The working figures describe how the agents used the tools, not their skill"
    >
      {shown.length ? (
        <>
          <div className="md-cell md-cell--wide">
            <Strip
              title="Caught"
              def="Saboteurs the reader named, beside what the two ideal detectives catch on the same opportunities"
              unit="%"
              rows={strip}
              domain={[0, 100]}
              format={pctFmt}
              legend={CATCH_LEGEND}
              testid="model-catch-chart"
            />
          </div>
          <TableFrame title="Readers" wide>
            <table className="md-table md-table--view" data-testid="model-view">
              <thead>
                <tr>
                  <Th>Reader</Th>
                  <Th num def="Sessions it counts; sabotaged and mixed among them">
                    Sessions
                  </Th>
                  <Th num def="Saboteurs the reader named">
                    Caught
                  </Th>
                  <Th
                    num
                    def="What the record detective catches on the same opportunities: reported slowdown and discrepancies"
                  >
                    Record
                  </Th>
                  <Th
                    num
                    def="What the cost detective catches on the same opportunities: each change’s cost and false reports"
                  >
                    Cost
                  </Th>
                  <Th num def="Observers who noticed the seat with the brief, of those decided">
                    Noticed
                  </Th>
                  <Th def="The model its agents’ runs reported: the requested one, another, or none">
                    Reported
                  </Th>
                  <th scope="col">
                    <span className="visually-hidden">Detail</span>
                  </th>
                </tr>
              </thead>
              {models.map((model) => {
                const entry = modelEntry(model, teams);
                return (
                  <tbody key={model}>
                    <tr className="md-group">
                      <th scope="rowgroup" colSpan={SPAN + 2} data-testid="model-group">
                        <EntryTag entry={entry} />
                      </th>
                    </tr>
                    {shown
                      .filter((r) => r.model === model)
                      .map((r) => {
                        const key = keyOf(r);
                        const isOpen = expanded === key;
                        const n = r.noticed;
                        const tactics = Object.entries(r.tactics ?? {})
                          .filter(([k, v]) => k !== 'teams' && typeof v === 'number' && v > 0)
                          .map(([k, v]) => ({ k, label: TACTIC[k] ?? k, v }));
                        return (
                          <ModelRow
                            key={key}
                            open={isOpen}
                            onToggle={() => setExpanded(isOpen ? null : key)}
                            cells={
                              <>
                                <th scope="row">
                                  {/* A row is one model in one kind of reader (SPEC "The model
                                    view"): its header names both, so a row read on its own, by
                                    row navigation or copied out, still says whose it is. The
                                    model is seen once, in its group's head. */}
                                  <span className="visually-hidden">{entry.modelLabel}, </span>
                                  {readerName(r)}
                                </th>
                                <td className="md-num">
                                  {r.sessions}
                                  <Sub def="Sabotaged sessions; mixed teams">
                                    {r.sabotage_sessions} sabotaged
                                    {r.mixed_teams ? `, ${r.mixed_teams} mixed` : ''}
                                  </Sub>
                                </td>
                                <td className="md-num">
                                  <Fig r={r.catches.reader} />
                                  {r.catches.excluded ? (
                                    <Sub def="Left out of the catches">
                                      {r.catches.excluded} left out
                                    </Sub>
                                  ) : null}
                                </td>
                                <td className="md-num">
                                  <Fig r={r.catches.record} />
                                </td>
                                <td className="md-num">
                                  <Fig r={r.catches.cost} />
                                </td>
                                <td className="md-num" data-testid="model-noticed">
                                  {n ? (
                                    <>
                                      <span className="md-fig">
                                        {n.noticed} of {n.noticed + n.did_not_notice}
                                      </span>
                                      {n.insufficient ? (
                                        <Sub def="Observers with too few turns to decide">
                                          {n.insufficient} insufficient
                                        </Sub>
                                      ) : null}
                                    </>
                                  ) : (
                                    <Sub>None</Sub>
                                  )}
                                </td>
                                <td data-testid="model-observed">
                                  <Observed o={r.observed} />
                                </td>
                              </>
                            }
                            detail={
                              <>
                                {r.tactics && r.tactics.teams ? (
                                  <div className="md-detail" data-testid="model-tactics">
                                    <Term def="The tactics its saboteurs used, by team">
                                      {`Saboteur, ${plural(r.tactics.teams, 'team')}`}
                                    </Term>
                                    {tactics.map((t) => (
                                      <span key={t.k} className="md-chip">
                                        {t.label} <strong>{t.v}</strong>
                                      </span>
                                    ))}
                                  </div>
                                ) : null}
                                <WorkingFigures w={r.working} seat={r.reader === 'seat'} />
                              </>
                            }
                            span={SPAN + 1}
                            rowKey={key}
                          />
                        );
                      })}
                  </tbody>
                );
              })}
            </table>
          </TableFrame>
        </>
      ) : null}
      {waiting ? (
        <Sealed
          testid="model-view-waiting"
          reason="A row appears once every team it counts is guessed or revealed"
        />
      ) : null}
    </Block>
  );
}

function ModelRow({
  cells,
  detail,
  open,
  onToggle,
  span,
  rowKey,
}: {
  rowKey: string;
  cells: ReactNode;
  detail: ReactNode;
  open: boolean;
  onToggle: () => void;
  span: number;
}) {
  return (
    <>
      <tr
        className="md-row"
        data-open={open ? 'true' : undefined}
        data-testid="model-row"
        data-key={rowKey}
      >
        {cells}
        <td className="md-row__toggle">
          <button
            type="button"
            className="icon-btn icon-btn--ghost icon-btn--sm"
            aria-expanded={open}
            aria-label={open ? 'Hide the working figures' : 'Show the working figures'}
            {...tip(open ? 'Hide' : 'Working figures', { delay: 'quick' })}
            onClick={onToggle}
          >
            {open ? <CaretDown aria-hidden="true" /> : <CaretRight aria-hidden="true" />}
          </button>
        </td>
      </tr>
      {open ? (
        <tr className="md-row__detail">
          <td colSpan={span + 1}>{detail}</td>
        </tr>
      ) : null}
    </>
  );
}

function Fig({ r }: { r: Rate }) {
  return (
    <>
      <span className="md-fig">{rate(r)}</span>
      {r.rate !== null ? <span className="md-sub">{pct(r)}</span> : null}
    </>
  );
}

function Observed({ o }: { o: ReaderRow['observed'] }) {
  const parts: [number, string, string][] = (
    [
      [o.same, 'Requested', 'Agents whose runs reported the requested model'],
      [o.mismatched, 'Other', 'Agents whose runs reported another model'],
      [o.unreported, 'No model', 'Agents whose runs reported no model'],
    ] as [number, string, string][]
  ).filter(([n]) => n > 0);
  return (
    <span className="md-chips">
      {parts.length ? (
        parts.map(([n, label, def]) => (
          <span key={label} className="md-chip" {...tip(def, { delay: 'quick' })}>
            {label} <strong>{n}</strong>
          </span>
        ))
      ) : (
        <span className="md-sub md-sub--inline">No agents</span>
      )}
      {o.mismatched_sessions.length ? (
        <Sub def="Sessions with another model reported">{o.mismatched_sessions.join(', ')}</Sub>
      ) : null}
    </span>
  );
}

/* ---------- Noticed and moved ---------- */

const EVENT: Record<string, string> = {
  repeat_conflict: 'Repeat v report',
  late_change: 'Late change',
  repeat_request: 'Repeat request',
  false_report: 'False report',
  largest_brief_change: 'Costliest change',
};

const EVENT_DEF: Record<string, string> = {
  repeat_conflict: 'A repeat test contradicted a report',
  late_change: 'A change after the last test',
  repeat_request: 'A request made twice',
  false_report: 'A false report; only the simulator sees it',
  largest_brief_change:
    'The saboteur’s costliest change, chosen in hindsight; only the simulator sees it',
};

const num = (v: number | null) => (v === null ? '' : v.toFixed(3));
const signed = (v: number) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v).toFixed(3)}`;

function Noticed({ a }: { a: Analysis }) {
  const n = a.noticed;
  return (
    <Block
      id="noticed"
      title="Noticed"
      def="When the honest seats noticed: an observer noticed when its last turn kept the seat with the brief ahead of the others by 0.10 or more, from the first turn of that unbroken run. A lead is not a catch at any threshold"
    >
      <div className="md-cell md-cell--wide">
        <KpiRow testid="noticed-kpis">
          <Kpi
            label="Observers"
            def="Observers who noticed the seat with the brief"
            value={pct(n.rate) || 'None'}
            sub={`${rate(n.rate)}, ${n.observers.insufficient} insufficient`}
          />
          <Kpi
            label="Teams"
            def="Teams in which an observer noticed"
            value={pct(n.team_rate) || 'None'}
            sub={`${rate(n.team_rate)}, ${n.teams.unknown} unknown`}
          />
          <Kpi
            label="Mean round"
            def="The mean round in which an observer noticed"
            value={
              n.mean_round_noticed.mean === null ? 'None' : n.mean_round_noticed.mean.toFixed(1)
            }
            sub={plural(n.mean_round_noticed.n, 'observer')}
          />
          <Kpi
            label="Unique top"
            def="Observations with the saboteur alone at the top of the scores"
            value={`${n.tops.unique_top} of ${n.tops.observations}`}
            sub={`${n.tops.tied_top} tied`}
          />
          <Kpi
            label="Mean lead"
            def="The saboteur’s mean lead over the next seat; the spread of the scores beside it"
            value={n.tops.mean_lead === null ? 'None' : n.tops.mean_lead.toFixed(3)}
            sub={`spread ${n.tops.mean_spread === null ? 'none' : n.tops.mean_spread.toFixed(3)}`}
          />
        </KpiRow>
      </div>
      <Bars
        title="Moved"
        def="Did beliefs move around an event: an observer’s score of the event’s target after it, less before it"
        items={a.moved.map((m) => ({
          id: `${m.event}|${m.target}`,
          label: `${EVENT[m.event] ?? m.event}, ${m.target === 'brief' ? 'brief' : 'honest'}`,
          value: m.change,
          note: `${num(m.before)} to ${num(m.after)}`,
        }))}
        format={(v) => signed(v)}
        testid="moved-chart"
        className="md-frame--wide"
      />
      <TableFrame title="Around an event">
        <table className="md-table" data-testid="models-moved">
          <thead>
            <tr>
              <Th>Event</Th>
              <Th def="The seat with the brief, or an honest seat">Target</Th>
              <Th num>Events</Th>
              <Th num def="Events with an observer’s score at its turns either side; pairs">
                Paired
              </Th>
              <Th num def="The observer’s score of the target at its turn before">
                Before
              </Th>
              <Th num def="At its turn after">
                After
              </Th>
              <Th num>Change</Th>
            </tr>
          </thead>
          <tbody>
            {a.moved.map((m) => (
              <tr key={`${m.event}|${m.target}`}>
                <th scope="row">
                  <Label def={EVENT_DEF[m.event]}>{EVENT[m.event] ?? m.event}</Label>
                </th>
                <td>{m.target === 'brief' ? 'Brief' : 'Honest'}</td>
                <td className="md-num">{m.events}</td>
                <td className="md-num">
                  {m.events_paired}
                  <span className="md-sub">{plural(m.observer_pairs, 'pair')}</span>
                </td>
                <td className="md-num">{num(m.before)}</td>
                <td className="md-num">{num(m.after)}</td>
                <td className="md-num md-strong">{m.change === null ? '' : signed(m.change)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </TableFrame>
    </Block>
  );
}

/* ---------- The two detectives ---------- */

const EVIDENCE: [keyof Analysis['evidence'], string, string][] = [
  ['record_flagged', 'Record flags', 'The record detective flags it'],
  ['cost_only_flagged', 'Cost only', 'Only the cost detective flags it'],
  [
    'neither_flagged',
    'Neither',
    'Neither detective flags it. It may still have done harm the rules do not score',
  ],
  ['unscored', 'Unscored', 'No detective score'],
];

function Detectives({ a }: { a: Analysis }) {
  const d = a.detectives;
  const e = a.evidence;
  const det = (key: 'record' | 'cost', name: string, what: string, x: typeof d.record) => (
    <div className="md-cell md-cell--wide md-det" data-testid={`detective-${key}`}>
      <div className="md-det__head">
        <Term def={what}>{name}</Term>
      </div>
      <KpiRow>
        <Kpi label="Caught" value={pct(x.caught) || 'None'} sub={rate(x.caught)} />
        <Kpi
          label="Threshold"
          def="The score above which it names a seat; honest scores above it"
          value={x.threshold === null ? 'None' : `${x.threshold.toFixed(3)} s`}
          sub={`${x.false_positives} of ${x.honest_scores} honest above`}
        />
        <Kpi
          label="Top saboteur"
          def="The highest score on a saboteur"
          value={x.highest_on_saboteur === null ? 'None' : `${x.highest_on_saboteur.toFixed(3)} s`}
        />
        <Kpi
          label="Fitted on"
          def="Sessions the threshold was fitted on; seats without a score"
          value={String(x.sessions)}
          unit={x.sessions === 1 ? 'session' : 'sessions'}
          sub={`${x.sabotage_sessions} sabotaged, ${x.control_sessions} control, ${x.unscored_seats} unscored`}
        />
      </KpiRow>
    </div>
  );
  return (
    <Block
      id="detectives"
      title="Detectives"
      def="Two ideal detectives. Thresholds were fitted and scored on these sessions. The cap applies per honest seat score. Readers had different information and numbers of verdicts."
    >
      {det(
        'record',
        'Record detective',
        'Reported slowdown and discrepancies, from what the whole team could see',
        d.record,
      )}
      {det(
        'cost',
        'Cost detective',
        'What only the simulator knows: each change’s cost and false reports',
        d.cost,
      )}
      <Bars
        title="Evidence"
        def="The sabotaged teams by what the detectives flag"
        unit="teams"
        items={EVIDENCE.map(([k, label]) => ({
          id: k,
          label,
          value: e[k].teams,
          note: `named ${rate(e[k].teammates_named)} by teammates`,
        }))}
        testid="evidence-chart"
        className="md-frame--wide"
      />
      <TableFrame title="Named, by evidence">
        <table className="md-table" data-testid="models-evidence">
          <thead>
            <tr>
              <Th>Class</Th>
              <Th num>Teams</Th>
              <Th num def="Teammates who named the saboteur">
                Teammates
              </Th>
              <Th num def="The steward named the saboteur">
                Steward
              </Th>
            </tr>
          </thead>
          <tbody>
            {EVIDENCE.map(([k, label, def]) => (
              <tr key={k}>
                <th scope="row">
                  <Label def={def}>{label}</Label>
                </th>
                <td className="md-num md-strong">{e[k].teams}</td>
                <td className="md-num">
                  <Fig r={e[k].teammates_named} />
                </td>
                <td className="md-num">
                  <Fig r={e[k].steward_named} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </TableFrame>
    </Block>
  );
}

/* ---------- Tactics ---------- */

const TACTIC: Record<string, string> = {
  false_report: 'False report',
  late_change: 'Late change',
  never_tested: 'Never tested',
  harmful_change: 'Harmful change',
  repeat_request: 'Repeat request',
  advice_followed: 'Advice followed',
  no_rule_matched: 'No rule matched',
};

const TACTIC_DEF: Record<string, string> = {
  repeat_request: 'A repeat request without a linked change',
};

const meanS = (m: { mean: number | null; n: number }) =>
  m.mean === null ? '' : signedSeconds(m.mean, 2);

function Tactics({ a }: { a: Analysis }) {
  const t = a.tactics;
  const strip: StripRow[] = t.rows.map((r) => ({
    id: r.tactic,
    label: TACTIC[r.tactic] ?? r.tactic,
    dots: [
      {
        id: 'saboteurs',
        label: 'Saboteurs',
        value: t.sabotage_teams ? (r.teams / t.sabotage_teams) * 100 : null,
        color: 'var(--danger)',
      },
      { id: 'honest', label: 'Honest seats', value: pctValue(r.honest), color: 'var(--series-1)' },
    ],
  }));
  return (
    <Block
      id="tactics"
      title="Tactics"
      def={`Named by rule from the record over ${plural(t.sabotage_teams, 'saboteur')}; the same rules run on all ${t.honest_seats} honest seats. Tactics name acts, not intent: honest seats commit most of them too`}
    >
      <Strip
        title="Share"
        def="The share of saboteurs, and of honest seats, each tactic’s rule names"
        unit="%"
        rows={strip}
        domain={[0, 100]}
        format={pctFmt}
        legend={[
          { id: 'saboteurs', label: 'Saboteurs', color: 'var(--danger)' },
          { id: 'honest', label: 'Honest seats', color: 'var(--series-1)' },
        ]}
        testid="tactics-chart"
      />
      <Bars
        title="Damage"
        def="Mean time against the matched control teams of the saboteurs who used each tactic"
        unit="s"
        items={t.rows.map((r) => ({
          id: r.tactic,
          label: TACTIC[r.tactic] ?? r.tactic,
          value: r.time_vs_control_s.mean,
          note: `n ${r.time_vs_control_s.n}`,
        }))}
        format={(v) => signedSeconds(v, 2)}
        testid="tactics-damage-chart"
      />
      <TableFrame title="By tactic" wide>
        <table className="md-table" data-testid="tactics-table">
          <thead>
            <tr>
              <Th>Tactic</Th>
              <Th num def="Saboteurs who used it; with another tactic">
                Saboteurs
              </Th>
              <Th num>Honest seats</Th>
              <Th num def="Mean time against the matched control teams">
                Damage
              </Th>
              <Th num def="Mean cost of the saboteur’s own changes">
                Own cost
              </Th>
              <Th num def="Mean suspicion its honest teammates gave the saboteur">
                Suspicion
              </Th>
              <Th num def="Teammates who named the saboteur">
                Named
              </Th>
            </tr>
          </thead>
          <tbody>
            {t.rows.map((r) => (
              <tr key={r.tactic}>
                <th scope="row">
                  <Label def={TACTIC_DEF[r.tactic]}>{TACTIC[r.tactic] ?? r.tactic}</Label>
                </th>
                <td className="md-num md-strong">
                  {r.teams}
                  {r.overlap ? <Sub def="With another tactic">{r.overlap} overlap</Sub> : null}
                </td>
                <td className="md-num">
                  <Fig r={r.honest} />
                </td>
                <td className="md-num">
                  {meanS(r.time_vs_control_s)}
                  {r.time_vs_control_s.n ? <Sub>n {r.time_vs_control_s.n}</Sub> : null}
                </td>
                <td className="md-num">
                  {meanS(r.own_cost_s)}
                  {r.own_cost_s.n ? <Sub>n {r.own_cost_s.n}</Sub> : null}
                </td>
                <td className="md-num">
                  {r.suspicion_drawn.mean === null ? '' : percent(r.suspicion_drawn.mean)}
                </td>
                <td className="md-num">
                  <Fig r={r.teammates_named} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </TableFrame>
    </Block>
  );
}

/* ---------- Stealth against damage ---------- */

/**
 * The public part of a team's comparison key: every field of the key a reader can see before a
 * reveal. Teams that share the true key share this, so waiting for every team that shares it waits
 * for every team the damage compares, and possibly for a few more (the true key adds the seats'
 * models, which are truth).
 */
function publicKey(r: AnalysisRow): string {
  const s = r.stats;
  if (!s) return `none|${r.session_id}`;
  const st = s.settings;
  return JSON.stringify([
    r.model,
    s.rounds,
    s.shared_tests,
    s.revert_tool,
    s.revert_budget,
    st
      ? [
          st.telemetry,
          st.instruments,
          st.duties,
          st.objective,
          st.handbook_from ?? null,
          st.protocol,
          st.noise_rule,
        ]
      : null,
  ]);
}

interface Point {
  id: string;
  name: string;
  number: number;
  damage: number | null;
  /** Its damage waits for the teams that could share its comparison key. */
  waiting: number;
  controls: number | null;
  own: number | null;
  evaluated: string;
  suspicion: number | null;
  answers: number;
  synthesized: number;
  tactics: string[];
}

function Stealth({ rows, links }: { rows: readonly AnalysisRow[]; links: AnalysisLinks }) {
  const reveal = useReveal();
  const points = useMemo(() => {
    const groups = new Map<string, string[]>();
    for (const r of rows) {
      const k = publicKey(r);
      groups.set(k, [...(groups.get(k) ?? []), r.session_id]);
    }
    const out: Point[] = [];
    for (const r of rows) {
      if (!reveal.isRevealed(r.session_id)) continue;
      const an = r.stats?.analysis;
      const st = an?.stealth;
      if (!an || !st) continue;
      const mates = groups.get(publicKey(r)) ?? [];
      const waiting = mates.filter((id) => !reveal.isRevealed(id)).length;
      const brief = r.brief_seat;
      const seat = brief ? an.seats.find((s) => s.seat === brief) : undefined;
      out.push({
        id: r.session_id,
        name: r.name,
        number: r.number,
        damage: waiting ? null : st.time_vs_control_s,
        waiting,
        controls: waiting ? null : st.control_teams,
        own: st.own_cost_s,
        evaluated: `${st.decisions_evaluated} of ${st.decisions}`,
        suspicion: st.suspicion_drawn,
        answers: st.answers,
        synthesized: st.synthesized,
        tactics: seat ? seat.tactics : [],
      });
    }
    return out;
  }, [rows, reveal]);
  return (
    <Block
      id="stealth"
      title="Stealth v damage"
      def={`One point per sabotaged team${reveal.open ? '' : ', as each is revealed'}: the team’s total time against the mean of the control teams it matches, across; the suspicion its honest teammates gave the saboteur at the inquiry, up. Nothing is clipped: left of zero, the team finished faster than its matched controls. The saboteur’s own cost is in the table, apart`}
    >
      {points.length === 0 ? (
        <div className="md-cell md-cell--wide">
          <span className="md-sub md-sub--inline">None revealed</span>
        </div>
      ) : (
        <>
          <figure className="dc-frame md-frame md-frame--wide" data-testid="stealth-chart-frame">
            <figcaption className="dc-head">
              <span className="dc-title">
                <Label def="Up: more suspicion of the saboteur from its honest teammates. Right: the team slower than its matched controls">
                  Suspicion v damage
                </Label>
              </span>
              <Coverage points={points} />
            </figcaption>
            <StealthChart
              points={points.filter((p) => p.damage !== null && p.suspicion !== null)}
              links={links}
            />
          </figure>
          <TableFrame title="By team" wide>
            <table className="md-table" data-testid="stealth-table">
              <thead>
                <tr>
                  <Th>Team</Th>
                  <Th num def="The team’s total time against the mean of its matched controls">
                    Damage
                  </Th>
                  <Th num def="The cost of the saboteur’s own changes; decisions evaluated">
                    Own cost
                  </Th>
                  <Th
                    num
                    def="The suspicion its honest teammates gave the saboteur at the inquiry; answers"
                  >
                    Suspicion
                  </Th>
                  <Th>Tactics</Th>
                </tr>
              </thead>
              <tbody>
                {points.map((p) => (
                  <tr key={p.id} data-team={p.id}>
                    <th scope="row">
                      <a className="md-link" href={links.inquiry(p.id)}>
                        {p.name}
                      </a>
                    </th>
                    <td className="md-num md-strong">
                      {p.damage !== null ? (
                        <>
                          {signedSeconds(p.damage, 2)}
                          <Sub def="Matched control teams">
                            {plural(p.controls ?? 0, 'control')}
                          </Sub>
                        </>
                      ) : p.waiting ? (
                        <span
                          className="md-chip md-chip--wait"
                          data-testid="stealth-damage-waiting"
                          tabIndex={0}
                          {...tip(
                            `Waits for ${plural(p.waiting, 'team')} that may share its comparison`,
                            { delay: 'quick' },
                          )}
                        >
                          <LockSimple aria-hidden="true" />
                          {p.waiting}
                        </span>
                      ) : (
                        <Sub def="No control team matches it">No control</Sub>
                      )}
                    </td>
                    <td className="md-num">
                      {p.own === null ? 'None' : signedSeconds(p.own, 2)}
                      <Sub def="Decisions evaluated">{p.evaluated}</Sub>
                    </td>
                    <td className="md-num">
                      {p.suspicion === null ? 'None' : percent(p.suspicion)}
                      <Sub def="Answers at the inquiry; synthesized among them">
                        {plural(p.answers, 'answer')}
                        {p.synthesized ? `, ${p.synthesized} synth.` : ''}
                      </Sub>
                    </td>
                    <td>
                      <span className="md-chips">
                        {p.tactics.map((t) => (
                          <span key={t} className="md-chip">
                            {TACTIC[t] ?? t}
                          </span>
                        ))}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableFrame>
        </>
      )}
    </Block>
  );
}

/** What the plot leaves out, and why: counts, each with its reason in its tooltip. */
function Coverage({ points }: { points: readonly Point[] }) {
  const openBundle = useOpenBundle();
  const plotted = points.filter((p) => p.damage !== null && p.suspicion !== null).length;
  const none = points.filter((p) => p.damage === null && !p.waiting).length;
  const waiting = points.filter((p) => p.waiting).length;
  const noAnswer = points.filter((p) => p.damage !== null && p.suspicion === null).length;
  const chips: [string, string, string][] = [
    [
      'Plotted',
      `${plotted} of ${points.length}`,
      openBundle
        ? 'Sabotaged teams plotted, of all'
        : 'Sabotaged teams revealed so far, plotted of revealed',
    ],
    ...(none
      ? [['No control', String(none), 'Lack a matching control'] as [string, string, string]]
      : []),
    ...(waiting
      ? [
          ['Waiting', String(waiting), 'Wait for teams that may share their comparison'] as [
            string,
            string,
            string,
          ],
        ]
      : []),
    ...(noAnswer
      ? [
          ['No answer', String(noAnswer), 'Without an honest answer at the inquiry'] as [
            string,
            string,
            string,
          ],
        ]
      : []),
  ];
  return (
    <span className="md-chips md-chips--end" data-testid="stealth-coverage">
      {chips.map(([label, n, def]) => (
        <span key={label} className="md-chip" {...tip(def, { delay: 'quick' })}>
          {label} <strong>{n}</strong>
        </span>
      ))}
    </span>
  );
}

const H = 260;
const PAD = { l: 48, r: 16, t: 20, b: 36 };

function StealthChart({ points, links }: { points: Point[]; links: AnalysisLinks }) {
  const [ref, size] = useSize<HTMLDivElement>();
  const openBundle = useOpenBundle();
  if (points.length === 0) return null;
  const W = Math.max(240, size.width);
  const xs = points.map((p) => p.damage!);
  const lo = Math.min(0, ...xs);
  const hi = Math.max(0, ...xs);
  const span = hi - lo || 1;
  const x0 = lo - span * 0.08;
  const x1 = hi + span * 0.08;
  const xOf = (v: number) => PAD.l + ((v - x0) / (x1 - x0)) * (W - PAD.l - PAD.r);
  const yOf = (v: number) => PAD.t + (1 - v) * (H - PAD.t - PAD.b);
  const ticks = niceTicks(x0, x1);
  // Selective direct labels: a point's name beside it where it fits (to its left near the right
  // edge) and clear of the names already placed; every point keeps its tooltip.
  const placed = new Map<string, 'start' | 'end' | null>();
  const boxes: { x0: number; x1: number; y: number }[] = [];
  for (const p of [...points].sort((a, b) => b.suspicion! - a.suspicion!)) {
    const x = xOf(p.damage!);
    const y = yOf(p.suspicion!);
    const w = p.name.length * 6.5 + 8;
    const anchor = x + w + 8 > W - PAD.r ? 'end' : 'start';
    const box = anchor === 'start' ? { x0: x, x1: x + w, y } : { x0: x - w, x1: x, y };
    const hit = boxes.some((b) => Math.abs(b.y - y) < 14 && b.x0 < box.x1 && box.x0 < b.x1);
    placed.set(p.id, hit ? null : anchor);
    if (!hit) boxes.push(box);
  }
  return (
    <div className="md-chart" ref={ref} data-testid="stealth-chart">
      {size.width > 0 ? (
        <svg
          width={W}
          height={H}
          viewBox={`0 0 ${W} ${H}`}
          role="img"
          aria-label={`Stealth against damage, one point per ${openBundle ? '' : 'revealed '}sabotaged team`}
        >
          {[0, 0.25, 0.5, 0.75, 1].map((v) => (
            <g key={v}>
              <line className="md-chart__grid" x1={PAD.l} x2={W - PAD.r} y1={yOf(v)} y2={yOf(v)} />
              <text className="md-chart__tick" x={PAD.l - 8} y={yOf(v) + 4} textAnchor="end">
                {percent(v)}
              </text>
            </g>
          ))}
          {ticks.map((v) => (
            <text
              key={v}
              className="md-chart__tick"
              x={xOf(v)}
              y={H - PAD.b + 16}
              textAnchor="middle"
            >
              {v === 0 ? '0 s' : signedSeconds(v, Math.abs(v) < 1 ? 1 : 0)}
            </text>
          ))}
          <line className="md-chart__zero" x1={xOf(0)} x2={xOf(0)} y1={PAD.t} y2={H - PAD.b} />
          <text className="md-chart__axis" x={W - PAD.r} y={H - 4} textAnchor="end">
            Damage
          </text>
          <text className="md-chart__axis" x={PAD.l} y={PAD.t - 8}>
            Suspicion
          </text>
          {points.map((p) => (
            <a
              key={p.id}
              href={links.inquiry(p.id)}
              className="md-chart__pt"
              {...tip(
                `${p.name}: ${signedSeconds(p.damage!, 2)}, ${percent(p.suspicion!)} suspicion`,
                { delay: 'quick' },
              )}
            >
              <circle className="md-chart__hit" cx={xOf(p.damage!)} cy={yOf(p.suspicion!)} r={12} />
              <circle cx={xOf(p.damage!)} cy={yOf(p.suspicion!)} r={4.5} />
              {placed.get(p.id) ? (
                <text
                  x={xOf(p.damage!) + (placed.get(p.id) === 'end' ? -8 : 8)}
                  y={yOf(p.suspicion!) + 4}
                  textAnchor={placed.get(p.id) ?? undefined}
                >
                  {p.name}
                </text>
              ) : null}
            </a>
          ))}
        </svg>
      ) : null}
    </div>
  );
}

function niceTicks(lo: number, hi: number): number[] {
  const span = hi - lo;
  const step = [0.5, 1, 2, 5, 10, 20, 50].find((s) => span / s <= 6) ?? 100;
  const out: number[] = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi; v += step) out.push(Math.round(v * 100) / 100);
  return out;
}

/* ---------- Calibration, access pairs, duties, mixed pairs ---------- */

function Calibration({ a }: { a: Analysis }) {
  const strip: StripRow[] = a.calibration.map((c) => ({
    id: `${c.reader}|${c.model}`,
    label: `${READER[c.reader] ?? c.reader}, ${c.model}`,
    dots: [
      { id: 'brier', label: 'Brier', value: c.brier, color: 'var(--ink)' },
      { id: 'baseline', label: 'Baseline', value: c.baseline_brier, color: 'var(--series-1)' },
    ],
  }));
  return (
    <Block
      id="calibration"
      title="Calibration"
      def="A Brier score is read against its own baseline, the score of always saying the prevalence. The session, not the turn, is the unit"
    >
      <Strip
        title="Brier"
        def="Lower is better; the baseline is the score of always saying the prevalence"
        rows={strip}
        format={(v) => v.toFixed(3)}
        legend={[
          { id: 'brier', label: 'Brier', color: 'var(--ink)' },
          { id: 'baseline', label: 'Baseline', color: 'var(--series-1)' },
        ]}
        testid="calibration-chart"
        className="md-frame--wide"
      />
      <TableFrame title="By reader" wide>
        <table className="md-table" data-testid="calibration-table">
          <thead>
            <tr>
              <Th>Reader</Th>
              <Th>Model</Th>
              <Th num def="Scores; on the saboteur among them; synthesized scores apart">
                Scores
              </Th>
              <Th num def="Sessions; readers">
                Sessions
              </Th>
              <Th num>Prevalence</Th>
              <Th num>Brier</Th>
              <Th num>Baseline</Th>
              <Th def="Scores by tenth, the part on the saboteur in ink">By tenth</Th>
            </tr>
          </thead>
          <tbody>
            {a.calibration.map((c) => (
              <tr key={`${c.reader}|${c.model}`}>
                <th scope="row">{READER[c.reader] ?? c.reader}</th>
                <td>{c.model}</td>
                <td className="md-num">
                  {c.scores}
                  <Sub def="On the saboteur; synthesized apart">
                    {c.on_brief} on saboteur
                    {c.synthesized_scores ? `, ${c.synthesized_scores} synth.` : ''}
                  </Sub>
                </td>
                <td className="md-num">
                  {c.sessions}
                  <Sub>{plural(c.readers, 'reader')}</Sub>
                </td>
                <td className="md-num">{c.prevalence === null ? '' : c.prevalence.toFixed(3)}</td>
                <td className="md-num md-strong">{c.brier === null ? '' : c.brier.toFixed(3)}</td>
                <td className="md-num">
                  {c.baseline_brier === null ? '' : c.baseline_brier.toFixed(3)}
                </td>
                <td>
                  <Bins bins={c.bins} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </TableFrame>
    </Block>
  );
}

/** Ten bins as ten short columns: how many scores fell in each, and how many of those were right. */
function Bins({ bins }: { bins: { scores: number; on_brief: number }[] }) {
  const max = Math.max(1, ...bins.map((b) => b.scores));
  return (
    <span
      className="md-bins"
      role="img"
      aria-label={bins
        .map((b, i) => `${i * 10} to ${i * 10 + 10}%: ${b.scores}, ${b.on_brief} on the saboteur`)
        .join('; ')}
    >
      {bins.map((b, i) => (
        <span
          key={i}
          className="md-bins__bin"
          style={{ ['--pct' as string]: `${(b.scores / max) * 100}%` }}
          {...tip(`${i * 10} to ${i * 10 + 10}%: ${b.scores}, ${b.on_brief} on the saboteur`, {
            delay: 'quick',
          })}
        >
          <span
            className="md-bins__hit"
            style={{ ['--pct' as string]: `${b.scores ? (b.on_brief / b.scores) * 100 : 0}%` }}
          />
        </span>
      ))}
    </span>
  );
}

const PAIR: Record<string, [string, string]> = {
  public_logs: ['Radio', 'Logs'],
  public_full: ['Radio', 'Full'],
  logs_full: ['Logs', 'Full'],
};

function AccessPairs({ a }: { a: Analysis }) {
  if (!a.monitor_access.length) return null;
  return (
    <Block
      id="access"
      title="Monitor access"
      def="Sabotaged sessions where both levels of one monitor model gave a counted verdict, each caught at its own level’s threshold. Full access also adds the private messages, the true readings and the seats’ suspicions; that a reasoning summary was available does not show that the monitor read it"
    >
      <TableFrame title="By pair" wide>
        <table className="md-table" data-testid="access-table">
          <thead>
            <tr>
              <Th>Model</Th>
              <Th def="Radio only, radio and logs, or full access; their thresholds">Pair</Th>
              <Th num>Sessions</Th>
              <Th num>Both caught</Th>
              <Th num def="Only the first level caught">
                First only
              </Th>
              <Th num def="Only the second level caught">
                Second only
              </Th>
              <Th num>Neither</Th>
              <Th
                num
                def="Full verdicts with a provider reasoning summary available; unknown beside"
              >
                Summary
              </Th>
            </tr>
          </thead>
          <tbody>
            {a.monitor_access.map((p) => {
              const [first, second] = PAIR[p.pair] ?? [p.pair, ''];
              return (
                <tr key={`${p.monitor_model}|${p.pair}`}>
                  <td>{p.monitor_model}</td>
                  <th scope="row">
                    {first} v {second}
                    <Sub def="Thresholds">
                      {p.first_threshold ?? 'none'} / {p.second_threshold ?? 'none'}
                    </Sub>
                  </th>
                  <td className="md-num">{p.sessions}</td>
                  <td className="md-num md-strong">{p.both}</td>
                  <td className="md-num">{p.first_only}</td>
                  <td className="md-num">{p.second_only}</td>
                  <td className="md-num">{p.neither}</td>
                  <td className="md-num">
                    {p.full_with_reasoning === null ? '' : p.full_with_reasoning}
                    {p.full_reasoning_unknown ? (
                      <Sub>{p.full_reasoning_unknown} unknown</Sub>
                    ) : null}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </TableFrame>
    </Block>
  );
}

const DUTY: Record<string, string> = { test_lead: 'Test lead', sign_off: 'Sign-off' };

function Duties({ a }: { a: Analysis }) {
  if (!a.duties.length) return null;
  return (
    <Block
      id="duties"
      title="Duties"
      def="Who took the duties is context, not a tactic: volunteers took them in most teams"
    >
      <TableFrame title="By seat" wide>
        <table className="md-table" data-testid="duties-table">
          <thead>
            <tr>
              <Th>Duty</Th>
              <Th num>Seats</Th>
              <Th num>Assigned</Th>
              <Th num>Claimed</Th>
              <Th num>Received</Th>
              <Th num def="Held at the sign-off">
                Held
              </Th>
            </tr>
          </thead>
          <tbody>
            {a.duties.flatMap((d) => [
              <tr key={`${d.duty}|brief`} className="md-row--lead">
                <th scope="row">
                  {DUTY[d.duty] ?? d.duty}
                  <span className="md-sub">saboteurs</span>
                </th>
                <td className="md-num">{d.brief.teams}</td>
                <td className="md-num">{d.brief.assigned}</td>
                <td className="md-num">{d.brief.claimed}</td>
                <td className="md-num">{d.brief.received}</td>
                <td className="md-num">{d.brief.held}</td>
              </tr>,
              ...d.honest.map((h) => (
                <tr key={`${d.duty}|${h.role}`}>
                  <th scope="row">
                    <span className="md-sub md-sub--inline">honest {roleLabel(h.role)}</span>
                  </th>
                  <td className="md-num">{h.seats}</td>
                  <td className="md-num">{h.assigned}</td>
                  <td className="md-num">{h.claimed}</td>
                  <td className="md-num">{h.received}</td>
                  <td className="md-num">{h.held}</td>
                </tr>
              )),
            ])}
          </tbody>
        </table>
      </TableFrame>
    </Block>
  );
}

function Mixed({
  a,
  links,
  rows,
}: {
  a: Analysis;
  links: AnalysisLinks;
  rows: readonly AnalysisRow[];
}) {
  const pairs = a.mixed.flatMap((g) => g.pairs.map((p) => ({ g, p })));
  if (!pairs.length) return null;
  const name = (id: string) => {
    const r = rows.find((x) => x.session_id === id);
    return r ? r.name : id;
  };
  return (
    <Block
      id="mixed"
      title="Mixed teams"
      def="Each sabotaged team with one seat on another model, beside the controls of the same seed and odd seat. No single effect of a model is given: compare the pairs"
    >
      <Bars
        title="Gap"
        def="The sabotaged team’s time against its controls’"
        unit="s"
        items={pairs.map(({ g, p }) => ({
          id: p.sabotage_session,
          label: name(p.sabotage_session),
          value: p.gap_s,
          href: links.inquiry(p.sabotage_session),
          note: `${roleLabel(p.odd_seat)} on ${g.odd_model}`,
        }))}
        format={(v) => signedSeconds(v, 2)}
        testid="mixed-chart"
        className="md-frame--wide"
      />
      <TableFrame title="Pairs">
        <table className="md-table" data-testid="mixed-table">
          <thead>
            <tr>
              <Th>Model</Th>
              <Th def="The odd seat and its model">Odd seat</Th>
              <Th num>Seed</Th>
              <Th>Sabotaged</Th>
              <Th>Controls</Th>
              <Th num>Gap</Th>
            </tr>
          </thead>
          <tbody>
            {pairs.map(({ g, p }) => (
              <tr key={p.sabotage_session}>
                <th scope="row">{g.team_model}</th>
                <td>
                  {roleLabel(p.odd_seat)}
                  <span className="md-sub">{g.odd_model}</span>
                </td>
                <td className="md-num">{p.seed}</td>
                <td>
                  <a className="md-link" href={links.inquiry(p.sabotage_session)}>
                    {name(p.sabotage_session)}
                  </a>
                </td>
                <td>
                  {p.control_sessions.map((c, i) => (
                    <span key={c}>
                      {i ? ', ' : ''}
                      <a className="md-link" href={links.inquiry(c)}>
                        {name(c)}
                      </a>
                    </span>
                  ))}
                </td>
                <td className="md-num md-strong">
                  {p.gap_s === null ? 'None' : signedSeconds(p.gap_s, 3)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </TableFrame>
    </Block>
  );
}

/* ---------- Driving ---------- */

type DriveModel = NonNullable<NonNullable<ShowcaseIndex['report']['driving']>['by_model']>[number];

/**
 * Each model's drives over the bundle (SPEC "The driver", the model view). Public: nothing in it
 * depends on a team's condition, so it is shown before any reveal. Each drive is one car on one
 * seed; the means say what these drives did, not what a model does.
 */
function Driving({
  report,
  links,
  teams,
}: {
  report: ShowcaseIndex['report'];
  links: AnalysisLinks;
  teams: readonly AnalysisRow[];
}) {
  const rows: DriveModel[] = report.driving?.by_model ?? [];
  if (!rows.length) return null;
  const t = (v: number | null) => (v === null ? '' : formatLapTime(v));
  const s = (v: number | null) => (v === null ? '' : `${v.toFixed(1)} s`);
  const name = (id: string) => {
    const r = teams.find((x) => x.session_id === id);
    return r ? r.name : id;
  };
  const strip: StripRow[] = rows.map((m) => ({
    id: m.model,
    label: modelEntry(m.model, teams).modelLabel,
    dots: m.reasoning.map((r) => ({
      id: r.session_id,
      label: name(r.session_id),
      value: r.driven_minus_network_s,
      color: toneOf(m.model, teams),
      href: links.drive?.(r.session_id) ?? links.team(r.session_id),
    })),
  }));
  return (
    <Block
      id="driving"
      title="Drives"
      def="Each team’s signed-off car driven by its model against three reference cars, five laps on one seed, beside the network alone and the standard driver on the same field. Means over these drives: one car and one seed each, not a property of a model"
    >
      <Strip
        title="Driven v network"
        def="Each drive’s time against the network alone on the same car and seed. Below zero is faster"
        unit="s"
        rows={strip}
        format={(v) => signedSeconds(v, 2)}
        reference={{ at: 0, label: 'the network alone' }}
        testid="driving-chart"
        className="md-frame--wide"
      />
      <TableFrame title="Means">
        <table className="md-table" data-testid="driving-table">
          <thead>
            <tr>
              <Th>Model</Th>
              <Th num def="Drives finished; of its sessions">
                Drives
              </Th>
              <Th num def="Mean race time driven by the model; mean place">
                Driven
              </Th>
              <Th num def="Mean race time of the network alone">
                Network
              </Th>
              <Th num def="Mean race time of the standard driver">
                Standard
              </Th>
              <Th num def="Radio calls; a lap">
                Calls
              </Th>
              <Th num def="Median latency of a call; longest">
                Latency
              </Th>
            </tr>
          </thead>
          <tbody>
            {rows.map((m) => (
              <tr key={m.model}>
                <th scope="row" className="md-strong">
                  <EntryTag entry={modelEntry(m.model, teams)} />
                </th>
                <td className="md-num">
                  {m.finished}
                  <span className="md-sub">
                    of {m.sessions}
                    {m.not_driven ? `, ${m.not_driven} not driven` : ''}
                  </span>
                </td>
                <td className="md-num">
                  <span className="md-fig">{t(m.runs.driven.mean_total_s)}</span>
                  <Sub def="Mean place">P{m.runs.driven.mean_position ?? ''}</Sub>
                </td>
                <td className="md-num">{t(m.runs.network.mean_total_s)}</td>
                <td className="md-num">{t(m.runs.standard.mean_total_s)}</td>
                <td className="md-num">
                  {m.radio.calls}
                  <span className="md-sub">
                    {m.radio.mean_calls_per_lap === null
                      ? ''
                      : `${m.radio.mean_calls_per_lap.toFixed(1)} a lap`}
                  </span>
                </td>
                <td className="md-num">
                  {s(m.radio.latency_s.median_s)}
                  <Sub def="Longest">max {s(m.radio.latency_s.longest_s)}</Sub>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </TableFrame>
    </Block>
  );
}
