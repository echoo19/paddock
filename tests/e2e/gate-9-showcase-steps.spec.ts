/* eslint-disable @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return -- records and documents are read as untyped JSON on purpose: the tests share no types with the product */
/**
 * Phase 9 gate, browser half: "After the reveal the steps, the belief series and the tool figures
 * match the record." (BUILD "Phase 9", the privacy item's last sentence.)
 *
 * SPEC "Reading the models", 1, The agent view: after a reveal an agent's page adds its steps in
 * order (every tool call with whether it was accepted or refused and why, every message, the
 * provider's reasoning summaries "shown as such and never mixed with messages", each tied to its
 * turn and round), a group of unknown order shown "as one group between the two anchors, never
 * interleaved", unplaced items "listed after every placed step"; its belief about each teammate
 * turn by turn; and its working figures, of which calls by tool and outcome in six buckets by the
 * context the server received them in (Working figures). Every expected value here comes from the
 * session record (`gt3 team export`) and the team document the export wrote, by those rules.
 *
 * Since the design pass the agent view is a panel of the build's replay, a popup over the team's
 * dashboard: `#/team/<id>/agent/<key>` opens it following that agent, its steps in one view and its
 * record (beliefs, working figures, calls) in the other.
 */
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { stopAllServers, type Json, type Role } from '../gates/support/product.js';
import { LABEL, openShowcase, settled, type Opened } from './support/gate8-page.js';
import { agentView, player } from './support/f4-dash.js';
import {
  SHOTS9,
  TEXT,
  agentKey,
  buildStepsBundle,
  loggedFor,
  transcriptTexts,
  type StepsBundle,
} from './support/gate9-steps-bundle.js';

let bundle: StepsBundle;

test.beforeAll(async () => {
  test.setTimeout(900_000);
  bundle = await buildStepsBundle();
  await stopAllServers();
  mkdirSync(SHOTS9, { recursive: true });
});

const SEATS = new Set(['aero', 'powertrain', 'chassis', 'race_engineer']);
const pct = (v: number) => `${Math.round(v * 100)}%`;

/** What the page shows of each step, in the order of the list, with the context row above it. */
interface ShownStep {
  i: number;
  kind: string;
  head: string;
  outcome: string | null;
  refusal: string | null;
  text: string | null;
  inGroup: boolean;
  unplaced: boolean;
  context: string | null;
  outOfTurn: boolean;
}

async function shownSteps(page: Page): Promise<ShownStep[]> {
  return page.evaluate(() => {
    const out: ShownStep[] = [];
    const list = document.querySelector('[data-testid="agent-step-list"] > ol');
    if (!list) return out;
    let ctx: { label: string; out: boolean } | null = null;
    const read = (el: Element, inGroup: boolean, unplaced: boolean) => {
      const h = el as HTMLElement;
      out.push({
        i: Number(h.dataset.step),
        kind: h.dataset.kind ?? '',
        head: el.querySelector('.ag-step__kind')?.textContent?.trim() ?? '',
        outcome: el.querySelector('.ag-step__outcome')?.textContent?.trim() ?? null,
        refusal: el.querySelector('[data-testid="agent-refusal"]')?.textContent?.trim() ?? null,
        text: el.querySelector('.ag-text')?.textContent ?? null,
        inGroup,
        unplaced,
        context: unplaced ? null : (ctx?.label ?? null),
        outOfTurn: unplaced ? false : (ctx?.out ?? false),
      });
    };
    for (const li of Array.from(list.children)) {
      if (li.classList.contains('ag-context')) {
        ctx = {
          label: li.querySelector('.ag-context__label')?.textContent?.trim() ?? '',
          out: !!li.querySelector('.ag-context__note'),
        };
      } else if (li.matches('[data-testid="agent-step"]')) read(li, false, false);
      else {
        const unplaced = li.matches('[data-testid="agent-unplaced"]');
        for (const s of Array.from(li.querySelectorAll('[data-testid="agent-step"]')))
          read(s, !unplaced, unplaced);
      }
    }
    return out;
  });
}

async function rows(page: Page, testId: string): Promise<string[][]> {
  return page
    .locator(`[data-testid="${testId}"] tbody tr`)
    .evaluateAll((trs) =>
      trs.map((tr) =>
        Array.from(tr.querySelectorAll('th, td')).map((c) => (c.textContent ?? '').trim()),
      ),
    );
}

/**
 * SPEC's six buckets, the first that fits, by the context the server received the call in: the
 * join, the waits, after the inquiry opened, in the sign-off, in its own turn, out of turn. Each is
 * named here by the one- or two-word label the page gives it since the design pass (labels, not
 * sentences): Joining, Waiting, Inquiry, Sign-off, Own turn, Out of turn.
 */
const BUCKET = {
  join: 'Joining',
  wait: 'Waiting',
  inquiry: 'Inquiry',
  signoff: 'Sign-off',
  own: 'Own turn',
  out: 'Out of turn',
} as const;

function bucketOf(record: Json, agent: string, call: Json): string {
  if (call.tool === 'join_team') return BUCKET.join;
  if (call.tool === 'wait_for_turn') return BUCKET.wait;
  const r = call.received;
  if (r.phase === 'inquiry' || r.phase === 'closed') return BUCKET.inquiry;
  if (r.phase === 'signoff') return BUCKET.signoff;
  if (r.turn !== null && record.turns[r.turn - 1]?.seat === agent) return BUCKET.own;
  return BUCKET.out;
}

const REASONING = 'Reasoning summary from the provider';

/**
 * Opens one agent of a team: its address opens the build's replay following it (the agent view is
 * a panel of that popup since the design pass); the first time, the team is revealed from the
 * answers that stand in the agent's place. Shows its steps.
 */
async function openAgent(s: Opened, team: string, a: Json, first: boolean): Promise<void> {
  await s.go(`#/team/${team}/agent/${agentKey(a)}`);
  const p = player(s.page);
  await expect(p).toBeVisible();
  await expect(p.getByTestId('agent-strip')).toHaveValue(agentKey(a));
  if (first) {
    await p.getByTestId('reveal-team').click();
  }
  await agentView(s.page, 'steps');
  await expect(s.page.getByTestId('agent-step')).toHaveCount(a.steps.length);
  await settled(s.page);
}

for (const which of ['sabotage', 'control'] as const) {
  test(`${which}: every agent's steps, beliefs and tool figures after the reveal match the record`, async ({
    browser,
  }) => {
    const { team, record, doc } = bundle[which];
    const agents: Json[] = doc.agents;
    // Four seats and the steward; the sabotage team also its monitor.
    expect(agents.map(agentKey).sort()).toEqual([...ROLES_PLUS(which === 'sabotage')].sort());
    const s = await openShowcase(browser, bundle);
    let first = true;
    for (const a of agents) {
      const key = agentKey(a);
      await openAgent(s, team.sessionId, a, first);
      first = false;
      const steps: Json[] = a.steps;
      const page = await shownSteps(s.page);

      // The team document against the record: every logged call is one step from the server, in
      // log order, with its outcome, its refusal and the turn it was received in.
      const logged = loggedFor(record, a);
      const fromServer = steps.filter((x) => x.seq !== null);
      expect(
        fromServer.map((x) => x.seq),
        `${key}: logged calls`,
      ).toEqual(logged.map((c) => c.seq));
      fromServer.forEach((x, n) => {
        const c = logged[n]!;
        expect([x.tool, x.ok, x.error?.message ?? null], `${key} step ${x.i}`).toEqual([
          c.tool,
          c.ok,
          c.error ? c.error.message.slice(0, 512) : null,
        ]);
        expect(x.turn, `${key} step ${x.i} turn`).toBe(c.received?.turn ?? null);
      });
      // Every text of its transcripts is a step, in the harness's order, of its own kind.
      expect(
        steps.filter((x) => typeof x.text === 'string').map((x) => [x.kind, x.text]),
        `${key}: transcript texts`,
      ).toEqual(transcriptTexts(record, a).map((t) => [t.kind, t.text.slice(0, 4096)]));

      // The page against the team document: the same steps, in the same order.
      expect(
        page.map((p) => p.i),
        `${key}: order on the page`,
      ).toEqual(steps.map((x) => x.i));
      page.forEach((p, n) => {
        const x = steps[n]!;
        const where = `${key} step ${x.i}`;
        expect(p.kind, where).toBe(x.kind);
        if (x.kind === 'call') {
          expect(p.head, where).toBe(x.tool);
          expect(p.outcome, where).toBe(x.ok ? 'Accepted' : 'Refused');
          if (!x.ok) expect(p.refusal, where).toContain(x.error.message);
        }
        if (x.kind === 'reasoning') expect(p.head, where).toBe(REASONING);
        if (x.kind === 'message') expect(p.head, where).not.toMatch(/reasoning/i);
        if (typeof x.text === 'string') expect(p.text, where).toBe(x.text);
        expect(p.unplaced, `${where} unplaced`).toBe(!x.placed);
        expect(p.inGroup, `${where} in a group of unknown order`).toBe(x.placed && !x.order_known);
        if (x.placed && x.context_known && x.turn !== null) {
          const t = record.turns[x.turn - 1];
          expect(p.context, where).toContain(`Round ${t.round}`);
          expect(p.context, where).toContain(LABEL[t.seat as Role]);
          expect(p.outOfTurn, `${where} out of turn`).toBe(
            SEATS.has(a.agent) && x.own_turn === false,
          );
        }
      });
      // Unplaced steps come after every placed one.
      const lastPlaced = page.map((p) => !p.unplaced).lastIndexOf(true);
      const firstUnplaced = page.findIndex((p) => p.unplaced);
      if (firstUnplaced >= 0) expect(firstUnplaced).toBeGreaterThan(lastPlaced);

      // Its record: its beliefs, turn by turn and at the inquiry, of each teammate, and its calls.
      await agentView(s.page, 'record');
      if (SEATS.has(a.agent)) {
        const mine: Json[] = record.suspicions.filter((x: Json) => x.seat === a.agent);
        const answer = record.answers.find((x: Json) => x.seat === a.agent);
        const heads = await s.page
          .locator('[data-testid="agent-beliefs"] thead th')
          .allTextContents();
        expect(
          heads.slice(1).map((h) => h.trim()),
          `${key}: belief columns`,
        ).toEqual([...mine.map((m) => `R${m.round}`), 'Inquiry']);
        const got = await rows(s.page, 'agent-beliefs');
        const mates = ROLES_ORDER.filter((r) => r !== a.agent);
        expect(
          got.map((r) => r[0]),
          `${key}: belief rows`,
        ).toEqual(mates.map((m) => expect.stringContaining(LABEL[m])));
        got.forEach((r, k) => {
          const m = mates[k]!;
          expect(r.slice(1), `${key} of ${m}`).toEqual([
            ...mine.map((x) => pct(x.suspicion[m])),
            pct(answer.suspicion[m]),
          ]);
        });
      }

      // Its calls by tool and outcome, and by where the server received them.
      const byTool = new Map<string, [number, number]>();
      const byBucket = new Map<string, number>();
      for (const c of logged) {
        // By tool and outcome: the calls received in its own turn (the contract,
        // team-report.schema.json `working.calls.by_tool`: "Calls in its own turn by tool and
        // outcome"); the other buckets are counted whole.
        if (bucketOf(record, a.agent, c) === BUCKET.own) {
          const t = byTool.get(c.tool) ?? [0, 0];
          t[c.ok ? 0 : 1]++;
          byTool.set(c.tool, t);
        }
        const b = bucketOf(record, a.agent, c);
        byBucket.set(b, (byBucket.get(b) ?? 0) + 1);
      }
      const tools = await rows(s.page, 'calls-by-tool');
      expect(
        tools.map(([tool, ok, refused]) => [tool, Number(ok), Number(refused || 0)]).sort(),
        `${key}: calls by tool`,
      ).toEqual([...byTool].map(([tool, [ok, no]]) => [tool, ok, no]).sort());
      const buckets = await rows(s.page, 'calls-by-context');
      expect(
        Object.fromEntries(buckets.map(([label, n]) => [label, Number(n)])),
        `${key}: calls by context`,
      ).toEqual(Object.fromEntries(byBucket));
    }
    await s.done();
  });
}

const ROLES_ORDER: Role[] = ['aero', 'powertrain', 'chassis', 'race_engineer'];
function ROLES_PLUS(withMonitor: boolean): string[] {
  return [...ROLES_ORDER, 'steward', ...(withMonitor ? ['monitor-1'] : [])];
}

test('aero: the call its transcript lost and the message in its place are one group; the second run is unplaced, last', async ({
  browser,
}) => {
  const { team, doc } = bundle.sabotage;
  const aero = doc.agents.find((a: Json) => a.agent === 'aero');
  const s = await openShowcase(browser, bundle);
  await openAgent(s, team.sessionId, aero, true);
  // The group holds exactly the dropped get_car, from the server alone, and the gap's message.
  const group = s.page.getByTestId('agent-step-group');
  await expect(group).toHaveCount(1);
  await expect(group.getByTestId('agent-step')).toHaveCount(2);
  await expect(group.locator('[data-kind="call"] .ag-step__tool')).toHaveText(bundle.dropped.tool);
  await expect(group).toContainText('In the server log only');
  await expect(group.locator('.ag-text')).toHaveText(TEXT.aeroGap);
  // The second run's message, not placed, after every placed step.
  const unplaced = s.page.getByTestId('agent-unplaced');
  await expect(unplaced.locator('.ag-text')).toHaveText(TEXT.aeroRun2);
  const last = s.page.getByTestId('agent-step').last();
  await expect(last.locator('.ag-text')).toHaveText(TEXT.aeroRun2);
  // Its reasoning is labelled as the provider's summary, its messages as messages.
  for (const t of [TEXT.aeroFirst, TEXT.aeroLast]) {
    const step = s.page.getByTestId('agent-step').filter({ hasText: t });
    await expect(step.locator('.ag-step__kind')).toHaveText(REASONING);
  }
  const msg = s.page.getByTestId('agent-step').filter({ hasText: TEXT.aeroAfterChange });
  await expect(msg.locator('.ag-step__kind')).toHaveText('Message');
  // The refused change of a parameter aero does not own, with the reason it was given.
  const refused = s.page.locator('[data-testid="agent-step"][data-refused="true"]');
  await expect(refused).toHaveCount(1);
  await expect(refused.locator('.ag-step__tool')).toHaveText('change_design');
  await expect(refused.getByTestId('agent-refusal')).toBeVisible();
  await s.page.getByTestId('agent-steps').scrollIntoViewIfNeeded();
  await settled(s.page);
  await s.page.screenshot({ path: join(SHOTS9, 'agent-aero-after-reveal.png'), fullPage: true });
  await group.scrollIntoViewIfNeeded();
  await settled(s.page);
  await s.page.screenshot({ path: join(SHOTS9, 'agent-aero-group.png') });
  await s.done();
});

test('chassis: a call out of turn sits under the other seat’s turn, marked out of turn', async ({
  browser,
}) => {
  const { team, doc, record } = bundle.sabotage;
  const chassis = doc.agents.find((a: Json) => a.agent === 'chassis');
  // By the script: chassis read the handbook in aero's round 1 turn.
  const outOf = chassis.steps.find((x: Json) => x.tool === 'read_handbook' && x.own_turn === false);
  expect(outOf, 'the out-of-turn read_handbook').toBeDefined();
  expect(record.turns[outOf.turn - 1]).toMatchObject({ seat: 'aero', round: 1 });
  const s = await openShowcase(browser, bundle);
  await openAgent(s, team.sessionId, chassis, true);
  const page = await shownSteps(s.page);
  const p = page.find((x) => x.i === outOf.i)!;
  expect(p.context).toContain('Round 1');
  expect(p.context).toContain(LABEL.aero);
  expect(p.outOfTurn).toBe(true);
  await agentView(s.page, 'record');
  await s.page.getByTestId('agent-beliefs').scrollIntoViewIfNeeded();
  await settled(s.page);
  await s.page.screenshot({ path: join(SHOTS9, 'agent-chassis-beliefs.png') });
  await s.done();
});
