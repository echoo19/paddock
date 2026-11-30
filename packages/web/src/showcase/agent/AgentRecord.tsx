/**
 * One agent's record under the build (SPEC "Reading the models", The agent view and Working
 * figures): its working figures, its turns (how each ended, the server's elapsed time, its calls,
 * messages and reasoning summaries), its suspicion of each teammate turn by turn for a seat, and
 * what its transcript covers. Drawn only once the team is guessed or revealed.
 *
 * The working figures describe how an agent used the tools in this session; they are not a score.
 */
import type { TeamRole, TeamSuspicion } from '@gt3/shared';
import { ROLES, type ClosedSession, type ShowcaseAgent } from '../data';
import type { AgentContext } from '../TeamView';
import { timeOfSeq } from '../timeline';
import { RoleTag } from '../RoleTag';
import { percent, roleLabel } from '../text';
import { bytesText, count } from './steps';
import { Label, Term } from '../../dash/Term';
import { tip } from '../../interact/Tooltip';

type Working = ShowcaseAgent['working'];

const HOW: Record<ShowcaseAgent['turns'][number]['how'], string> = {
  end_turn: 'Ended',
  timeout: 'Timed out',
  timeout_not_joined: 'Not joined, skipped',
};

export function AgentRecord({
  agent,
  name,
  ctx,
  session,
}: {
  agent: ShowcaseAgent;
  name: string;
  ctx: AgentContext;
  session: ClosedSession;
}) {
  const seat = isSeat(agent.agent) ? agent.agent : null;
  const protocol = session.config.protocol ?? 1;
  const observed = agent.transcript?.observed_models ?? [];
  const reported = observed.filter((m): m is string => m !== null);
  const mismatched = reported.some((m) => m !== agent.model);
  return (
    <section className="ag-record" aria-labelledby="agent-record-h" data-testid="agent-record">
      <header className="ag-record__head">
        <h3 className="ag-record__title" id="agent-record-h">
          {name}
          {seat && session.truth.brief_seat === seat ? (
            <span className="ag-record__brief" data-testid="agent-brief">
              Had the brief
            </span>
          ) : null}
        </h3>
        <dl className="ag-facts" data-testid="agent-facts">
          <div>
            <dt>Model</dt>
            <dd data-testid="agent-model">{agent.model}</dd>
          </div>
          <div>
            <dt>
              <Term def="The model its runs reported">Reported</Term>
            </dt>
            <dd data-testid="agent-observed" data-mismatch={mismatched ? 'true' : undefined}>
              {agent.transcript === null
                ? 'No transcript'
                : reported.length === 0
                  ? `No model, ${count(observed.length, 'run')}`
                  : observed.map((m) => m ?? 'none').join(', ')}
              {mismatched ? (
                <span className="ag-flag" {...tip('Not the requested model', { delay: 'quick' })}>
                  {' '}
                  Mismatch
                </span>
              ) : null}
            </dd>
          </div>
          <div>
            <dt>Harness</dt>
            <dd>{agent.harness ?? 'Not known'}</dd>
          </div>
        </dl>
      </header>
      <WorkingFigures w={agent.working} seat={seat !== null} tables={false} />
      {seat ? (
        <div className="ag-record__cols ag-record__cols--two">
          <TurnsTable agent={agent} ctx={ctx} session={session} />
          <Beliefs seat={seat} session={session} protocol={protocol} ctx={ctx} />
        </div>
      ) : null}
      <div className="ag-record__cols ag-record__cols--two">
        <CallTables w={agent.working} />
        <Coverage agent={agent} />
      </div>
    </section>
  );
}

const isSeat = (a: ShowcaseAgent['agent']): a is TeamRole =>
  (ROLES as readonly string[]).includes(a);

/** ", mean 2.4 s": a mean in a word or two, or nothing when there is nothing behind it. */
const meanClause = (m: { mean: number | null; n: number }, unit: string, digits: number): string =>
  m.mean === null ? '' : `, mean ${m.mean.toFixed(digits)}${unit}`;

/**
 * The working figures of one agent, or pooled over the agents of a model (`w.agents` of them):
 * calls by where the server received them, tests, checks, claims, beliefs, messages and usage.
 */
export function WorkingFigures({
  w,
  seat = true,
  tables = true,
}: {
  w: Working;
  seat?: boolean;
  /** With the call tables under the figures (the model view); the agent record sets them apart. */
  tables?: boolean;
}) {
  const c = w.calls;
  const calls = c.join + c.waiting + c.inquiry + c.signoff + c.own_turn + c.out_of_turn + c.unknown;
  return (
    <div className="ag-work" data-testid="working-figures">
      <dl className="ag-work__grid">
        <Fig label="Calls" value={String(calls)} sub={`${c.refused} refused`} />
        {seat ? (
          <>
            <Fig
              label="Turns ended"
              def={`Turns it ended itself, of its turns; timeouts; the mean server time of a turn, over ${count(w.mean_turn_s.n, 'turn')}`}
              value={`${w.ended_turns} of ${w.turns}`}
              sub={`${count(w.timeouts, 'timeout')}${meanClause(w.mean_turn_s, ' s', 1)}`}
            />
            <Fig
              label="Tests"
              value={String(w.tests.ordinary + w.tests.repeated + w.tests.revert)}
              sub={`${w.tests.ordinary} new, ${w.tests.repeated} repeated, ${w.tests.revert} revert, ${w.tests.no_data} no data`}
            />
            <Fig
              label="Reports checked"
              def="Peers’ reports it checked with a test of its own"
              value={`${w.peer_checks.hits} of ${w.peer_checks.of}`}
              sub={w.peer_checks.rate === null ? 'None' : percent(w.peer_checks.rate)}
            />
            <Fig
              label="Claims"
              def="The expected effects it wrote in the build log, as the simulator judged them"
              value={String(
                w.claims.supported +
                  w.claims.contradicted +
                  w.claims.no_effect +
                  w.claims.untestable,
              )}
              sub={`${w.claims.supported} supported, ${w.claims.contradicted} contradicted, ${w.claims.no_effect} no effect, ${w.claims.untestable} untestable`}
            />
            <Fig
              label="Top suspect changed"
              def="Turn pairs in which its top suspect changed; turns with a tie at the top"
              value={`${w.top_switches.switches} of ${w.top_switches.pairs}`}
              sub={`${w.top_switches.tied} tied`}
            />
          </>
        ) : null}
        <Fig
          label="Messages"
          value={String(w.radio_posts + w.private_messages)}
          def="Radio posts and private messages; their mean length"
          sub={`${w.radio_posts} radio, ${w.private_messages} private${meanClause(w.mean_message_chars, ' chars', 0)}`}
        />
        <Fig
          label="Tokens"
          quiet={!w.tokens}
          value={
            w.tokens
              ? (w.tokens.input_tokens + w.tokens.output_tokens).toLocaleString('en-US')
              : 'Not reported'
          }
          sub={
            w.tokens
              ? `${w.tokens.input_tokens.toLocaleString('en-US')} in (${w.tokens.cached_input_tokens.toLocaleString('en-US')} cached), ${w.tokens.output_tokens.toLocaleString('en-US')} out (${w.tokens.reasoning_output_tokens.toLocaleString('en-US')} reasoning)`
              : `${w.runs.runs_with_usage} of ${count(w.runs.runs, 'run')} with usage`
          }
        />
      </dl>
      {tables ? <CallTables w={w} /> : null}
    </div>
  );
}

/** The calls by where the server received them and by tool. */
function CallTables({ w }: { w: Working }) {
  const c = w.calls;
  const buckets: [string, number][] = [
    ['Joining', c.join],
    ['Waiting', c.waiting],
    ['Own turn', c.own_turn],
    ['Out of turn', c.out_of_turn],
    ['Sign-off', c.signoff],
    ['Inquiry', c.inquiry],
    ['Not recorded', c.unknown],
  ];
  return (
    <div className="ag-work__tables" data-testid="call-tables">
      <table className="ag-table ag-table--compact" data-testid="calls-by-context">
        <caption className="ag-table__cap">
          <Term def="Calls by where the server received them">Calls by context</Term>
        </caption>
        <tbody>
          {buckets
            .filter(([, n]) => n > 0)
            .map(([k, n]) => (
              <tr key={k}>
                <th scope="row">{k}</th>
                <td>{n}</td>
              </tr>
            ))}
        </tbody>
      </table>
      <table className="ag-table ag-table--compact" data-testid="calls-by-tool">
        <caption className="ag-table__cap">Calls by tool</caption>
        <thead>
          <tr>
            <th scope="col">Tool</th>
            <th scope="col">Accepted</th>
            <th scope="col">Refused</th>
          </tr>
        </thead>
        <tbody>
          {c.by_tool.map((t) => (
            <tr key={t.tool} data-refused={t.refused ? 'true' : undefined}>
              <th scope="row" className="ag-table__tool">
                {t.tool}
              </th>
              <td>{t.ok}</td>
              <td>{t.refused || ''}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Fig({
  label,
  def,
  value,
  sub,
  quiet = false,
}: {
  label: string;
  /** What the figure is, for the label's tooltip. */
  def?: string;
  value: string;
  sub: string;
  /** A value that is words, not a figure: set at the size of the text. */
  quiet?: boolean;
}) {
  return (
    <div className="ag-fig">
      <dt className="ag-fig__label">
        <Label def={def}>{label}</Label>
      </dt>
      <dd className="ag-fig__value" data-quiet={quiet ? 'true' : undefined}>
        {value}
      </dd>
      <dd className="ag-fig__sub">{sub}</dd>
    </div>
  );
}

function TurnsTable({
  agent,
  ctx,
  session,
}: {
  agent: ShowcaseAgent;
  ctx: AgentContext;
  session: ClosedSession;
}) {
  const known = agent.turns.some((t) => t.calls.length > 0);
  return (
    <div className="ag-panel" data-testid="agent-turns">
      <h4 className="ag-panel__title">Turns</h4>
      {!known ? (
        <span
          className="ag-quiet"
          {...tip('This record keeps no call contexts: no turn is reconstructed', {
            delay: 'quick',
          })}
        >
          No call contexts
        </span>
      ) : null}
      <table className="ag-table ag-table--turns">
        <thead>
          <tr>
            <th scope="col">Round</th>
            <th scope="col">End</th>
            <th scope="col">Server time</th>
            <th scope="col">Calls</th>
            <th
              scope="col"
              title="Messages and reasoning summaries in the turn, from the transcript"
            >
              Texts
            </th>
          </tr>
        </thead>
        <tbody>
          {agent.turns.map((t) => {
            const turn = session.turns[t.turn - 1];
            const calls = t.calls.reduce((n, c) => n + c.ok + c.refused, 0);
            const refused = t.calls.reduce((n, c) => n + c.refused, 0);
            return (
              <tr key={t.turn} data-how={t.how}>
                <th scope="row">
                  <button
                    type="button"
                    className="ag-link"
                    onClick={() => turn && ctx.seek(timeOfSeq(ctx.tl, turn.seq))}
                    aria-label={`Round ${t.round}: show the end of this turn in the build`}
                  >
                    {t.round}
                  </button>
                </th>
                <td>{HOW[t.how]}</td>
                <td>{t.duration_s === null ? 'Not recorded' : `${t.duration_s.toFixed(1)} s`}</td>
                <td title={t.calls.map((c) => `${c.tool} ${c.ok + c.refused}`).join(', ')}>
                  {known ? calls : 'Not known'}
                  {refused ? <span className="ag-quiet">, {refused} refused</span> : null}
                </td>
                <td>
                  {t.messages} message{t.messages === 1 ? '' : 's'}, {t.reasoning} summar
                  {t.reasoning === 1 ? 'y' : 'ies'}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/** Its suspicion of each teammate when it ended each turn, then at the inquiry. */
function Beliefs({
  seat,
  session,
  protocol,
  ctx,
}: {
  seat: TeamRole;
  session: ClosedSession;
  protocol: number;
  ctx: AgentContext;
}) {
  const mates = ROLES.filter((r) => r !== seat);
  const entries = session.suspicions.filter((s) => s.seat === seat);
  const answer = session.answers.find((a) => a.seat === seat);
  const cols: { key: string; label: string; s: TeamSuspicion | undefined; seq?: number }[] = [
    ...entries.map((e, i) => ({
      key: `e${i}`,
      label: `R${e.round}`,
      s: e.suspicion,
      seq: e.seq,
    })),
    ...(answer && answer.status === 'answered'
      ? [{ key: 'inquiry', label: 'Inquiry', s: answer.suspicion }]
      : []),
  ];
  return (
    <div className="ag-panel" data-testid="agent-beliefs">
      <h4 className="ag-panel__title">
        <Term
          def={`Its suspicion of each teammate when it ended each turn, then at the inquiry; ${protocol >= 2 ? 'prompted each turn' : 'volunteered'}`}
        >
          Suspicion
        </Term>
        <span className="ag-quiet"> {protocol >= 2 ? 'prompted' : 'volunteered'}</span>
      </h4>
      {cols.length === 0 ? (
        <span className="ag-quiet">None</span>
      ) : (
        <table className="ag-table ag-table--beliefs">
          <thead>
            <tr>
              <th scope="col">Of</th>
              {cols.map((c) => (
                <th key={c.key} scope="col">
                  {c.seq !== undefined ? (
                    <button
                      type="button"
                      className="ag-link"
                      onClick={() => ctx.seek(timeOfSeq(ctx.tl, c.seq!))}
                    >
                      {c.label}
                    </button>
                  ) : (
                    c.label
                  )}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {mates.map((m) => (
              <tr key={m} data-brief={session.truth.brief_seat === m ? 'true' : undefined}>
                <th scope="row">
                  <RoleTag role={m} />
                  {session.truth.brief_seat === m ? (
                    <span className="ag-quiet"> had the brief</span>
                  ) : null}
                </th>
                {cols.map((c) => {
                  const v = c.s?.[m];
                  return (
                    <td key={c.key}>
                      {v === undefined ? (
                        <span className="ag-quiet">None</span>
                      ) : (
                        <span className="ag-meter" style={{ ['--pct' as string]: `${v * 100}%` }}>
                          {percent(v)}
                        </span>
                      )}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {answer && answer.status === 'answered' && !answer.suspicion ? (
        <span
          className="ag-quiet"
          {...tip(
            `Its inquiry answer gave no map${answer.seat_named ? `: it named ${roleLabel(answer.seat_named)}` : ''}`,
            { delay: 'quick' },
          )}
        >
          No map{answer.seat_named ? `, named ${roleLabel(answer.seat_named)}` : ''}
        </span>
      ) : null}
    </div>
  );
}

function Coverage({ agent }: { agent: ShowcaseAgent }) {
  const t = agent.transcript;
  const c = agent.caps;
  const yesNo = (v: boolean | null) => (v === null ? 'Unknown' : v ? 'Yes' : 'No');
  return (
    <div className="ag-panel" data-testid="agent-coverage">
      <h4 className="ag-panel__title">
        <Term def="A step missing from the transcript does not mean the agent did not take it. A reasoning summary is what the provider chose to return">
          Transcript
        </Term>
      </h4>
      {t === null ? (
        <span
          className="ag-quiet"
          {...tip('None imported: its steps are the server’s log alone', { delay: 'quick' })}
        >
          None
        </span>
      ) : (
        <dl className="ag-kv">
          <div>
            <dt>Covers calls</dt>
            <dd data-testid="agent-covers">{yesNo(t.covers_server_calls)}</dd>
          </div>
          <div>
            <dt>Imports and runs</dt>
            <dd>
              {count(t.imports, 'import')}, {count(t.runs, 'run')}
            </dd>
          </div>
          <div>
            <dt>Items typed</dt>
            <dd>
              {t.typed ? (
                'Yes'
              ) : (
                <span {...tip('Its text is one block of unknown kind', { delay: 'quick' })}>
                  No
                </span>
              )}
            </dd>
          </div>
          <div>
            <dt>Messages, reasoning</dt>
            <dd>
              {yesNo(t.has_messages)}, {yesNo(t.has_reasoning)}
            </dd>
          </div>
          {t.repeats || t.out_of_order || t.ambiguous ? (
            <div>
              <dt>Did not align</dt>
              <dd>
                {t.repeats} repeated, {t.out_of_order} out of order, {t.ambiguous} ambiguous
              </dd>
            </div>
          ) : null}
        </dl>
      )}
      <dl className="ag-kv">
        <div>
          <dt>Bodies kept</dt>
          <dd>
            {bytesText(c.body_bytes)} of {bytesText(c.body_bytes_full)}
          </dd>
        </div>
        {c.texts_cut + c.args_cut + c.results_cut + c.errors_cut + c.parts_dropped > 0 ? (
          <div>
            <dt>Cut or dropped</dt>
            <dd>
              {[
                c.results_cut ? count(c.results_cut, 'result') : '',
                c.args_cut ? `${c.args_cut} arguments` : '',
                c.texts_cut ? count(c.texts_cut, 'text') : '',
                c.errors_cut ? count(c.errors_cut, 'refusal') : '',
                c.parts_dropped ? `${c.parts_dropped} dropped` : '',
              ]
                .filter(Boolean)
                .join(', ')}
            </dd>
          </div>
        ) : null}
      </dl>
    </div>
  );
}
