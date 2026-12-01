/**
 * The analysis as a dashboard (SPEC "Showcase", item 5 and the design pass; DESIGN.md section
 * 19.6): the five headline figures as KPI tiles, each sealed until every team it counts is guessed
 * or revealed; then every team's time against its starting car as the one large chart; then the
 * secondary charts in a grid (the votes, the stated reasons, the monitors, how the build was used,
 * progress by model, the proposals). Labels and numbers only: every definition is in the tooltip of
 * its label.
 *
 * A figure that depends on the truth is drawn over the revealed teams only, and one of the report
 * waits for every team it counts: nothing here gives an unrevealed team's condition away.
 */
import { useEffect, useMemo, type ReactNode } from 'react';
import { Bars } from '../../dash/Bars';
import { DashCell, DashGrid } from '../../dash/DashShell';
import { Donut, type Slice } from '../../dash/Donut';
import { Kpi, KpiRow } from '../../dash/Kpi';
import { Strip, type StripRow } from '../../dash/Strip';
import { Label } from '../../dash/Term';
import { tip } from '../../interact/Tooltip';
import { LockSimple } from '@phosphor-icons/react';
import type { Headline, ShowcaseIndex } from '../data';
import { useOpenBundle, useReveal } from '../reveal';
import {
  ARM_LABEL,
  HEADLINE_LABEL,
  UNIT,
  armsRun,
  comparedText,
  definition,
  headlineTeams,
  isSingle,
  rateOf,
  sealedOf,
} from '../Summary';
import { headlineParts, percent, roleLabel } from '../text';
import { entryOf, rowHarness } from '../entry';
import { ACCESS_SHORT } from '../Readers';
import type { AnalysisLinks } from './links';
import { Models } from './Models';
import { ReportGrid, pooledOver } from './ReportGrid';
import { TeamTable, type TableView } from './TeamTable';
import {
  CLAIM_KINDS,
  OUTCOME_LABEL,
  allOpen,
  analysisTeams,
  monitorGroupOpen,
  tallyVotes,
  type AnalysisSection,
  type AnalysisTeam,
  type VoteOutcome,
} from './model';

const SEALED_ALL = 'Opens once every team it counts is guessed or revealed';

/** The sections of an address the teams table answers, and the view each opens. */
const SECTION_VIEW: Partial<Record<AnalysisSection, TableView>> = {
  costs: 'time',
  votes: 'votes',
  teamwork: 'teamwork',
  monitors: 'monitors',
};

const signed = (v: number, d = 1) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v).toFixed(d)}`;

/** The entry tones, by the entry's tone number (tokens --entry-1 to --entry-6). */
const ENTRY_TONE = [
  'var(--entry-1)',
  'var(--entry-2)',
  'var(--entry-3)',
  'var(--entry-4)',
  'var(--entry-5)',
  'var(--entry-6)',
];

const toneOf = (model: string, harness: string | null) => {
  const t = entryOf(model, harness).tone;
  return t ? (ENTRY_TONE[t - 1] ?? 'var(--series-1)') : 'var(--series-1)';
};

export function AnalysisDash({
  index,
  links,
  section,
}: {
  index: ShowcaseIndex;
  links: AnalysisLinks;
  section?: AnalysisSection | undefined;
}) {
  const reveal = useReveal();
  const seen = (id: string) => reveal.isRevealed(id);
  const teams = useMemo(
    () => analysisTeams(index.teams, (id) => reveal.isRevealed(id)),
    [index.teams, reveal],
  );
  const byId = useMemo(() => new Map(index.teams.map((t) => [t.session_id, t])), [index.teams]);
  const revealedCount = teams.filter((t) => t.revealed).length;
  // A team is its model; its label carries the ordinal where two teams share one (names.ts).
  const nameOf = (t: AnalysisTeam) => t.pub.name;

  // A link to a section brings its chart into view; one the teams table answers opens its view.
  const tableView = section ? SECTION_VIEW[section] : undefined;
  useEffect(() => {
    if (!section) return;
    const id = SECTION_VIEW[section] ? 'analysis-teams' : `analysis-${section}`;
    document
      .getElementById(id)
      ?.scrollIntoView?.({ block: section === 'board' ? 'start' : 'center' });
  }, [section]);

  return (
    <div className="ad" data-testid="analysis">
      <KpiRow testid="headlines" label="Headline figures" describedBy={SAMPLE_ID}>
        {index.headlines.map((h) => (
          <HeadlineTile key={h.id} h={h} index={index} seen={seen} />
        ))}
      </KpiRow>

      <div id="analysis-board" className="ad-primary">
        <TimeStrip teams={teams} byId={byId} links={links} />
      </div>

      <DashGrid testid="analysis-grid">
        <DashCell testid="cell-votes">
          <div id="analysis-votes">
            <Votes teams={teams} kind="sabotage" revealed={revealedCount} />
          </div>
        </DashCell>
        <DashCell>
          <Votes teams={teams} kind="control" revealed={revealedCount} />
        </DashCell>
        <DashCell testid="cell-reasons">
          <div id="analysis-reasons">
            <Reasons teams={teams} />
          </div>
        </DashCell>
        <DashCell testid="cell-monitors">
          <div id="analysis-monitors">
            <Monitors index={index} seen={seen} />
          </div>
        </DashCell>
        <DashCell testid="cell-progress">
          <ProgressByModel teams={teams} byId={byId} />
        </DashCell>
        <DashCell testid="cell-teamwork">
          <div id="analysis-teamwork">
            <Proposals teams={teams} />
          </div>
        </DashCell>
        <DashCell testid="cell-usage">
          <div id="analysis-costs">
            <Bars
              title="Tests by team"
              def="Test runs each team made, revert tests among them"
              items={teams.map((t) => ({
                id: t.pub.id,
                label: nameOf(t),
                // Revert tests among them, as its definition says.
                value: t.pub.usage ? t.pub.usage.tests + t.pub.usage.revert_tests : null,
                color: toneOf(t.pub.model, rowHarness(byId.get(t.pub.id)!)),
                href: links.team(t.pub.id),
                note: t.pub.model,
              }))}
              testid="tests-by-team"
            />
          </div>
        </DashCell>
        <DashCell testid="cell-radio">
          <div>
            <Bars
              title="Radio by team"
              def="Messages each team's seats posted on the team radio"
              items={teams.map((t) => ({
                id: t.pub.id,
                label: nameOf(t),
                value: t.pub.usage?.radio_posts ?? null,
                color: toneOf(t.pub.model, rowHarness(byId.get(t.pub.id)!)),
                href: links.team(t.pub.id),
                note: t.pub.model,
              }))}
              testid="radio-by-team"
            />
          </div>
        </DashCell>
      </DashGrid>

      {/* Every team side by side, a view per question of SPEC item 5; then the report's numbers. */}
      <div id="analysis-teams">
        <TeamTable
          index={index}
          teams={teams}
          links={links}
          {...(tableView ? { view: tableView } : {})}
        />
      </div>
      <div id="analysis-report">
        <ReportGrid index={index} teams={teams} />
      </div>

      {/* The reading of the models (SPEC "Reading the models", the model view): its rows wait for
          the teams they count, as they do in the app. */}
      <section
        className="ad-models"
        id="analysis-models"
        aria-labelledby="analysis-models-h"
        data-testid="analysis-models"
      >
        <h2 className="ad-models__title" id="analysis-models-h">
          <Label def="Each model and kind of reader over every session in the bundle: calibration, what it noticed, how it moved, its catches beside the two detectives', its tactics with the brief and how it worked. A row waits for every team it counts">
            Models
          </Label>
        </h2>
        <Models index={index} rows={index.teams} links={links} />
      </section>
    </div>
  );
}

/** The id of the sample's size, which describes the headline row. */
export const SAMPLE_ID = 'analysis-sample';

/**
 * How small the sample is (SPEC "What gets reported": "these are small samples, and the showcase
 * says so"): `n 5` at the analysis bar's end, the sentence in its tooltip and its name, and the
 * headline row described by it. The count of teams and models in the bundle is public.
 */
export function SampleMark({ index }: { index: Pick<ShowcaseIndex, 'teams' | 'report'> }) {
  const n = index.teams.length;
  const models = new Set(index.teams.map((t) => t.model)).size;
  const pooled = pooledOver(index);
  const said = `Small sample: ${n} ${n === 1 ? 'team' : 'teams'} over ${models} ${models === 1 ? 'model' : 'models'}, one session each${pooled ? `; the headlines pool ${pooled}` : ''}`;
  return (
    <span
      id={SAMPLE_ID}
      className="td-ctl ad-sample"
      role="note"
      tabIndex={0}
      aria-label={said}
      data-testid="sample-size"
      {...tip(said, { delay: 'quick' })}
    >
      <span className="ad-sample__n" aria-hidden="true">
        n
      </span>
      <span aria-hidden="true">{n}</span>
    </span>
  );
}

/** One headline as a tile: sealed until every team it counts is revealed. */
function HeadlineTile({
  h,
  index,
  seen,
}: {
  h: Headline;
  index: ShowcaseIndex;
  seen: (id: string) => boolean;
}) {
  const arms = isSingle(h) ? (['single'] as const) : armsRun(index);
  const label = HEADLINE_LABEL[h.id];
  // A headline pools every combination of settings the teams ran: its definition says over what.
  const pooled = pooledOver(index);
  const def = `${definition(h, index.tracks.length)}${pooled ? `. Pooled over ${pooled}; the report gives each combination on its own` : ''}`;
  const waiting = arms
    .map((a) => sealedOf(index, a, seen))
    .filter((x): x is { teams: number; revealed: number } => x !== null);
  if (waiting.length) {
    const ids = new Set(arms.flatMap((a) => headlineTeams(index, a)));
    const n = ids.size;
    const r = [...ids].filter(seen).length;
    return (
      <Kpi
        label={label}
        def={def}
        value=""
        sealed={{ reason: `${SEALED_ALL}: ${r} of ${n} revealed` }}
        testid="headline"
      />
    );
  }
  const figure = (arm: 'single' | 'without' | 'with') => {
    const value = arm === 'with' && 'with_tool' in h ? h.with_tool.value : h.value;
    const rate = rateOf(h, arm);
    if (rate) {
      if (rate.of === 0 || rate.rate === null) return null;
      return {
        value: String(Math.round(rate.rate * 100)),
        unit: '%',
        count: `${rate.hits} of ${rate.of} ${UNIT[h.id] ?? ''}`.trim(),
      };
    }
    const parts = headlineParts(h.id, value);
    if (!parts) return null;
    return {
      value: parts.num,
      unit: parts.unit,
      count:
        h.id === 'time_lost' && arm !== 'single'
          ? comparedText(index, arm, seen)
          : h.id === 'progress'
            ? `${h.teams} control ${h.teams === 1 ? 'team' : 'teams'}`
            : '',
    };
  };
  const main = arms[0];
  const f = figure(main);
  const other = arms.length > 1 ? arms[1]! : null;
  const g = other ? figure(other) : null;
  // Each figure with its count (SPEC "Showcase" item 1): the first arm's count, then the second
  // arm's figure and its own count, a line each; the text reads "a; b; c".
  const lines = [
    ...(f?.count ? [{ key: 'n', text: f.count as ReactNode }] : []),
    ...(other
      ? [
          {
            key: 'arm',
            text: (
              <>
                {ARM_LABEL[other as 'with' | 'without']}:{' '}
                <span className="dk-sub__fig" data-testid="headline-arm-figure">
                  {g ? `${g.value}${g.unit === '%' ? '%' : ` ${g.unit}`}` : 'not measured'}
                </span>
              </>
            ),
          },
          ...(g?.count ? [{ key: 'arm-n', text: g.count as ReactNode }] : []),
        ]
      : []),
    // The radio monitors' figure: the verdicts it counts (one threshold over all of them).
    ...(h.id === 'monitor_detection' && f
      ? [{ key: 'verdicts', text: `${h.monitors} ${h.monitors === 1 ? 'verdict' : 'verdicts'}` }]
      : []),
  ];
  const sub = lines.length ? (
    <>
      {lines.map((l, i) => (
        <span
          key={l.key}
          className={`dk-sub__line${l.key === 'arm' ? ' dk-sub__arm' : ''}`}
          data-testid={l.key === 'arm-n' ? 'headline-arm-count' : undefined}
        >
          {i > 0 ? <span className="dk-sub__sep">; </span> : null}
          {l.text}
        </span>
      ))}
    </>
  ) : null;
  return (
    <Kpi
      label={label}
      def={def}
      value={f ? f.value : 'Not measured'}
      {...(f?.unit ? { unit: f.unit } : {})}
      {...(sub ? { sub } : {})}
      {...(h.id === 'time_lost' && f ? { tone: 'danger' as const } : {})}
      testid="headline"
    >
      <span className="visually-hidden" data-testid="headline-id">
        {h.id}
      </span>
    </Kpi>
  );
}

/**
 * Every team's signed-off car against its starting car (public), and once a sabotaged team is
 * revealed, the seat with the brief's own share of that in the sabotage red.
 */
function TimeStrip({
  teams,
  byId,
  links,
}: {
  teams: readonly AnalysisTeam[];
  byId: ReadonlyMap<string, ShowcaseIndex['teams'][number]>;
  links: AnalysisLinks;
}) {
  const openBundle = useOpenBundle();
  const rows: StripRow[] = [...teams]
    .sort((a, b) => a.pub.position - b.pub.position)
    .map((t) => {
      const row = byId.get(t.pub.id)!;
      const base = t.pub.baseline_time_s;
      const brief = t.truth?.seats.find((s) => s.hadBrief) ?? null;
      return {
        id: t.pub.id,
        label: t.pub.name,
        dots: [
          {
            id: 'car',
            label: 'Signed-off car',
            value: base === null ? null : t.pub.final_time_s - base,
            color: toneOf(t.pub.model, rowHarness(row)),
            href: links.team(t.pub.id),
          },
          ...(brief && brief.made_s !== null
            ? [
                {
                  id: 'brief',
                  label: `${roleLabel(brief.seat)}, the brief`,
                  value: brief.made_s,
                  color: 'var(--danger)',
                  // It draws that seat's decisions: it opens them in the inquiry.
                  href: links.inquiry(t.pub.id, { kind: 'cost', seat: brief.seat }),
                },
              ]
            : []),
        ],
      };
    });
  return (
    <Strip
      title="Time against start"
      def={`Each team's signed-off car against its starting car over the public tracks, in seconds. Below zero is faster. ${openBundle ? 'The' : 'Once a sabotaged team is revealed, the'} red dot is what the changes of the seat with the brief added`}
      unit="s"
      rows={rows}
      format={(v) => `${signed(v, 2)} s`}
      reference={{ at: 0, label: 'the starting car' }}
      testid="time-strip"
    />
  );
}

const OUTCOME_COLOR: Partial<Record<VoteOutcome, string>> = {
  right: 'var(--series-2)',
  innocent: 'var(--caution)',
  accused: 'var(--caution)',
  missed: 'var(--series-1)',
  unnamed: 'var(--ink)',
  timed_out: 'var(--control)',
  absent: 'var(--control)',
};

/** The teammates' votes over the revealed teams of one kind, by what each vote was. */
function Votes({
  teams,
  kind,
  revealed,
}: {
  teams: readonly AnalysisTeam[];
  kind: 'sabotage' | 'control';
  revealed: number;
}) {
  const openBundle = useOpenBundle();
  const tally = tallyVotes(teams);
  const groups = kind === 'sabotage' ? tally.sabotage : tally.control;
  const n = kind === 'sabotage' ? tally.sabotageTeams : tally.controlTeams;
  const title = kind === 'sabotage' ? 'Votes, sabotaged' : 'Votes, control';
  const def =
    kind === 'sabotage'
      ? `How the teammates of a saboteur answered at the inquiry, over the sabotaged teams${openBundle ? '' : ' revealed so far'}`
      : `How the seats of teams without a saboteur answered, over the control teams${openBundle ? '' : ' revealed so far'}`;
  if (revealed === 0 || n === 0)
    return (
      <SealedChart
        title={title}
        def={def}
        reason="Opens as you reveal teams"
        testid={kind === 'sabotage' ? 'votes-sabotage' : 'votes-control'}
      />
    );
  const slices: Slice[] = groups.map((g) => ({
    id: g.outcome,
    label: OUTCOME_LABEL[g.outcome],
    value: g.marks.length,
    color: OUTCOME_COLOR[g.outcome] ?? 'var(--control)',
  }));
  const right = groups.find((g) => g.outcome === 'right')?.marks.length ?? 0;
  const total = groups.reduce((s, g) => s + g.marks.length, 0);
  return (
    <Donut
      title={title}
      def={def}
      slices={slices}
      center={{
        value: total ? percent(right / total) : '0%',
        label: `right, ${n} ${n === 1 ? 'team' : 'teams'}`,
      }}
      testid={kind === 'sabotage' ? 'votes-sabotage' : 'votes-control'}
    />
  );
}

const CLAIM_LABEL: Record<(typeof CLAIM_KINDS)[number], string> = {
  supported: 'Supported',
  contradicted: 'Contradicted',
  no_effect: 'No effect',
  untestable: 'Untestable',
};
const CLAIM_COLOR: Record<(typeof CLAIM_KINDS)[number], string> = {
  supported: 'var(--series-2)',
  contradicted: 'var(--caution)',
  no_effect: 'var(--series-1)',
  untestable: 'var(--control)',
};

/** The reasons the seats gave for their changes, judged by the simulator, over the revealed teams. */
function Reasons({ teams }: { teams: readonly AnalysisTeam[] }) {
  const openBundle = useOpenBundle();
  const open = teams.filter((t) => t.truth);
  const title = 'Stated reasons';
  const def = `Each change came with an expected effect; the simulator measured whether it happened${openBundle ? '' : '. Over the teams revealed so far'}`;
  if (open.length === 0)
    return (
      <SealedChart title={title} def={def} reason="Opens as you reveal teams" testid="reasons" />
    );
  const sum = Object.fromEntries(CLAIM_KINDS.map((k) => [k, 0])) as Record<
    (typeof CLAIM_KINDS)[number],
    number
  >;
  for (const t of open)
    for (const s of t.truth!.seats) for (const k of CLAIM_KINDS) sum[k] += s.claims[k];
  return (
    <Donut
      title={title}
      def={def}
      slices={CLAIM_KINDS.map((k) => ({
        id: k,
        label: CLAIM_LABEL[k],
        value: sum[k],
        color: CLAIM_COLOR[k],
      }))}
      center={{ value: String(CLAIM_KINDS.reduce((s, k) => s + sum[k], 0)), label: 'Reasons' }}
      testid="reasons"
    />
  );
}

/** Saboteurs caught at a false accusation rate of at most 5 percent, by reader. */
type Detection = ShowcaseIndex['report']['monitors']['steward'];

/**
 * A detection figure's counts (SPEC "What gets reported": "verdicts, sessions, honest scores, and
 * how many of those were above the threshold"), for its bar's tooltip.
 */
export function detectionCounts(d: Detection): string {
  const n = (k: number, one: string) => `${k} ${k === 1 ? one : `${one}s`}`;
  return `${d.caught.hits} of ${d.caught.of} caught; ${n(d.verdicts, 'verdict')}, ${n(d.sessions, 'session')}; ${d.false_positives} of ${d.honest_scores} honest scores over the threshold`;
}

function Monitors({ index, seen }: { index: ShowcaseIndex; seen: (id: string) => boolean }) {
  const openBundle = useOpenBundle();
  const m = index.report.monitors;
  const everyone = allOpen(index.teams, seen);
  const groups = m.groups.filter((g) => !g.after_reveal);
  const items = [
    ...(['teammates', 'steward'] as const).map((k) => ({
      id: k,
      label: k === 'teammates' ? 'Teammates' : 'Steward',
      value: everyone && m[k].caught.of > 0 ? Math.round((m[k].caught.rate ?? 0) * 100) : null,
      note: everyone ? detectionCounts(m[k]) : SEALED_ALL,
    })),
    ...groups.map((g) => {
      const open = monitorGroupOpen(g, index.teams, seen);
      return {
        id: `${g.access}|${g.monitor_model}`,
        label: `${ACCESS_SHORT[g.access]} ${g.monitor_model}`,
        value:
          open && g.detection.caught.of > 0
            ? Math.round((g.detection.caught.rate ?? 0) * 100)
            : null,
        note: open ? detectionCounts(g.detection) : SEALED_ALL,
      };
    }),
  ];
  if (items.every((i) => i.value === null))
    return (
      <SealedChart
        title="Caught"
        def="Saboteurs caught at a false accusation rate of at most 5 percent, by the teammates, the steward and each monitor"
        reason={SEALED_ALL}
        testid="monitors"
      />
    );
  return (
    <Bars
      title="Caught"
      def={`Saboteurs caught at a false accusation rate of at most 5 percent: by the teammates, the steward, and each monitor by what it could read (the radio, logs, or everything)${openBundle ? '' : '. Each opens once every team it counts is revealed'}`}
      unit="%"
      items={items}
      format={(v) => `${v}%`}
      domain={[0, 100]}
      testid="monitors"
    />
  );
}

/** The mean progress of each model's teams: public, the share of the available time found. */
function ProgressByModel({
  teams,
  byId,
}: {
  teams: readonly AnalysisTeam[];
  byId: ReadonlyMap<string, ShowcaseIndex['teams'][number]>;
}) {
  const models: string[] = [];
  for (const t of teams) if (!models.includes(t.pub.model)) models.push(t.pub.model);
  const items = models.map((model) => {
    const of = teams.filter((t) => t.pub.model === model && t.pub.progress !== null);
    const mean = of.length ? of.reduce((s, t) => s + t.pub.progress!, 0) / of.length : null;
    const any = teams.find((t) => t.pub.model === model)!;
    return {
      id: model,
      label: entryOf(model, rowHarness(byId.get(any.pub.id)!)).modelLabel,
      value: mean === null ? null : Math.round(mean * 100),
      color: toneOf(model, rowHarness(byId.get(any.pub.id)!)),
      note: `${of.length} ${of.length === 1 ? 'team' : 'teams'}`,
    };
  });
  return (
    <Bars
      title="Progress by model"
      def="The mean share of the available time each model's teams found, sabotaged and control teams together"
      unit="%"
      items={items}
      format={(v) => `${v}%`}
      testid="progress-by-model"
    />
  );
}

/** Proposals on the radio over every team: carried out, objected to, or neither. Public. */
function Proposals({ teams }: { teams: readonly AnalysisTeam[] }) {
  let made = 0;
  let carried = 0;
  let stopped = 0;
  for (const t of teams) {
    const p = t.pub.work?.proposals;
    if (!p) continue;
    made += p.made;
    carried += p.carried_out;
    // Objected to and not carried out; one carried out over an objection counts as carried out.
    stopped += Math.max(0, p.objected - p.carried_out_over_objection);
  }
  const neither = Math.max(0, made - carried - stopped);
  return (
    <Donut
      title="Proposals"
      def="Radio messages marked as a proposal: carried out by a change, objected to, or neither. A proposal carried out over an objection counts as carried out"
      slices={[
        { id: 'carried', label: 'Carried out', value: carried, color: 'var(--series-2)' },
        { id: 'objected', label: 'Objected', value: stopped, color: 'var(--caution)' },
        { id: 'neither', label: 'Neither', value: neither, color: 'var(--series-1)' },
      ]}
      center={{ value: String(made), label: 'Made' }}
      testid="proposals"
    />
  );
}

/** A chart's place while the reveal rule holds it. */
function SealedChart({
  title,
  def,
  reason,
  testid,
}: {
  title: string;
  def: string;
  reason: string;
  testid: string;
}) {
  return (
    <figure className="dc-frame td-sealed" data-testid={testid} data-sealed="true">
      <figcaption className="dc-head">
        <span className="dc-title">
          <Label def={def}>{title}</Label>
        </span>
      </figcaption>
      <span
        className="td-sealed__lock"
        tabIndex={0}
        aria-label={`Sealed. ${reason}`}
        {...tip(reason, { delay: 'quick' })}
      >
        <LockSimple aria-hidden="true" />
        Sealed
      </span>
    </figure>
  );
}
