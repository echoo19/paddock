/* eslint-disable @typescript-eslint/no-unsafe-return -- the bundle's documents are read as untyped JSON on purpose */
/**
 * Phase 9 gate, browser half: the privacy of the private layer, the steps included.
 *
 * BUILD "Phase 9": "before a team is guessed or revealed the page draws only from its public
 * projection, and nothing of any agent's steps (a full monitor's `read_transcripts` and
 * `get_test` results included), its seats' `working` objects and models or its truth-dependent
 * analysis is reachable on the page (the DOM, accessible names, tooltips, the URL hash, filters
 * and model badges)." SPEC "Reading the models", What the page shows before a reveal.
 *
 * The page since the design pass (SPEC "Showcase", Design pass): a row opens the team's dashboard,
 * whose Replay opens the build in a popup with the radio and one agent followed (a picker of the
 * seats, the steward and the monitors), its steps or its record; `#/team/<id>/agent/<key>` opens
 * that popup on that agent. So "reachable" is read here on every route and, on each team's
 * dashboard, in every state a reader can put it in without guessing: the guess popover open, the
 * replay at its end (its radio with its tags and numbers, the handbook), the radio filtered to each
 * seat, every agent of the picker followed in each of its views, and on a short screen every tab
 * of the player; and on the analysis, every view of the team table and the report by model and arm.
 *
 * The bundle (support/gate9-bundle.ts) is four protocol 2 sessions played here, each agent with
 * an imported transcript whose reasoning and messages are sentinel text of its own team and
 * agent. What must not be on the page is read from the exported team documents and records: the
 * sentinels, every call id of every step, the odd seat's model of the mixed team, and each
 * record's private layer (gate8-page.ts). "On the page" is the serialized DOM (text, attributes,
 * so every tooltip source), the accessibility tree, the title and the address, with the command
 * menu's rows and every model badge read too. The page has no filter any more; its model badges
 * are the entry marks (`entry`, `data-model`) on the leaderboard, the dashboards and the charts.
 */
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { repoRoot, type Json } from '../gates/support/product.js';
import { readBundle } from '../gates/support/bundle.js';
import {
  MODEL_A,
  MODEL_B,
  MODEL_F,
  buildBundle9,
  sentinels,
  type AgentKey,
  type Bundle9,
  type Tag,
} from './support/gate9-bundle.js';
import {
  found,
  openShowcase,
  privateLayer,
  settled,
  text,
  type Secret,
} from './support/gate8-page.js';
import { menuRows } from './support/gate8-surfaces.js';
import {
  everything,
  follow,
  player,
  revealTeam,
  unfoldAnalysis,
  unfoldTeam,
} from './support/f4-dash.js';

const SHOTS = join(repoRoot, 'artifacts', 'screens', 'qa-gate9');
const TAGS: Tag[] = ['S', 'C', 'D', 'X'];

/** What appears on a page only once a team's private layer, steps or analysis is drawn. */
const PRIVATE_SURFACES = [
  'agent-step',
  'agent-step-group',
  'agent-unplaced',
  'agent-steps',
  'working-figures',
  'agent-record',
  'agent-beliefs',
  'agent-model',
  'agent-observed',
  'calls-by-tool',
  'calls-by-context',
  'model-row',
  'model-view',
  'stealth-table',
  'stealth-chart',
  'models-evidence',
  'models-moved',
  'tactics-table',
  'calibration-table',
  'access-table',
  'mixed-table',
  'duties-table',
  'detective-record',
  'detective-cost',
  // The team dashboard's charts that need the truth, drawn only after the guess or the reveal.
  'suspicion-matrix',
  'cost-chart',
  'reports',
  'inquiry-sheet',
  'truth',
];

let bundle: Bundle9;
let docs: Record<Tag, Json>;

test.beforeAll(async () => {
  test.setTimeout(1_500_000);
  bundle = await buildBundle9();
  const read = readBundle(bundle.dir);
  docs = Object.fromEntries(TAGS.map((t) => [t, read.team(bundle.teams[t].sessionId)])) as Record<
    Tag,
    Json
  >;
  mkdirSync(SHOTS, { recursive: true });
});

const keyOf = (a: Json): AgentKey => (a.agent === 'monitor' ? `monitor-${a.monitor}` : a.agent);

/** One team's own private things: unique to it, so a reveal of another must not show them. */
function teamSecrets(tag: Tag): Secret[] {
  const doc = docs[tag];
  const out: Secret[] = [];
  for (const a of doc.agents as Json[]) {
    const s = sentinels(tag, keyOf(a));
    out.push(text(`${tag} ${keyOf(a)} reasoning`, s.thinking));
    out.push(text(`${tag} ${keyOf(a)} message`, s.message));
    for (const step of a.steps as Json[])
      if (typeof step.call_id === 'string')
        out.push(text(`${tag} ${keyOf(a)} step ${step.i} call id`, step.call_id));
  }
  if (tag === 'X') out.push(text('the odd seat’s model of X', MODEL_B));
  return out;
}

/** Everything private of every team, with each record's private layer. */
function everySecret(): Secret[] {
  return TAGS.flatMap((tag) => [
    ...teamSecrets(tag),
    ...privateLayer(bundle.teams[tag].record).map((s) => ({ ...s, label: `${tag}: ${s.label}` })),
  ]);
}

/** The private surfaces drawn in a state read whole (its serialized DOM). */
function surfacesIn(all: string): string[] {
  return PRIVATE_SURFACES.filter((id) => all.includes(`data-testid="${id}"`));
}

/** The model badges on the page: every entry mark's model. */
async function badges(page: Page): Promise<string[]> {
  return page
    .locator('[data-testid="entry"]')
    .evaluateAll((els) => els.map((e) => e.getAttribute('data-model') ?? ''));
}

/** Every route of the page: the first screen, the analysis and its sections, each team, inquiry and agent. */
function routes(): string[] {
  const out = ['', '#/analysis'];
  for (const s of ['board', 'teamwork', 'monitors', 'costs', 'votes', 'report', 'models'])
    out.push(`#/analysis/${s}`);
  for (const tag of TAGS) {
    const id = bundle.teams[tag].sessionId;
    out.push(`#/team/${id}`, `#/team/${id}/inquiry`);
    for (const a of docs[tag].agents as Json[]) out.push(`#/team/${id}/agent/${keyOf(a)}`);
  }
  return out;
}

/** A picture of the viewport, under artifacts/screens/qa-gate9/, once the page is still. */
async function shot(page: Page, name: string): Promise<void> {
  await settled(page);
  await page.waitForTimeout(600);
  await settled(page);
  await page.screenshot({ path: join(SHOTS, `${name}.png`) });
}

test.describe('Phase 9 gate: nothing private on the page before a guess or reveal', () => {
  test('the bundle holds what is to be kept back: steps with sentinels and call ids, the full monitor’s reads, the odd model', () => {
    for (const tag of TAGS) {
      const doc = docs[tag];
      const agents = (doc.agents as Json[]).map(keyOf);
      expect(agents, tag).toEqual([
        'aero',
        'powertrain',
        'chassis',
        'race_engineer',
        'steward',
        `monitor-${bundle.teams[tag].monitors.logs}`,
        `monitor-${bundle.teams[tag].monitors.full}`,
      ]);
      for (const a of doc.agents as Json[]) {
        const texts = (a.steps as Json[]).map((s) => s.text).filter(Boolean);
        expect(texts, `${tag} ${keyOf(a)}`).toContain(sentinels(tag, keyOf(a)).thinking);
        expect(
          (a.steps as Json[]).some((s) => typeof s.call_id === 'string'),
          `${tag} ${keyOf(a)}`,
        ).toBe(true);
      }
      const full = (doc.agents as Json[]).find(
        (a) => a.agent === 'monitor' && a.monitor === bundle.teams[tag].monitors.full,
      );
      const tools = (full.steps as Json[]).map((s) => s.tool);
      expect(tools).toContain('read_transcripts');
      expect(tools).toContain('get_test');
    }
    // Only X is mixed, with exactly one seat on the odd model.
    const models = bundle.teams.X.record.truth.seat_models;
    expect(Object.values(models).filter((m) => m === MODEL_B)).toHaveLength(1);
    for (const tag of ['S', 'C', 'D'] as const)
      expect(bundle.teams[tag].record.truth.seat_models, tag).toBeUndefined();
  });

  test('item 1: on every route and in every state of each team’s dashboard and replay, nothing of any team’s steps, working figures, models or truth-dependent analysis', async ({
    browser,
  }) => {
    test.setTimeout(1_200_000);
    const secrets = everySecret();
    expect(secrets.length).toBeGreaterThan(100);
    const s = await openShowcase(browser, bundle);
    const seen: string[] = [];
    const models = new Set<string>();
    const look = async (where: string, all: string) => {
      for (const label of found(all, secrets)) seen.push(`${where}: ${label}`);
      for (const id of surfacesIn(all)) seen.push(`${where}: shows ${id}`);
      for (const m of await badges(s.page)) models.add(m);
    };
    for (const r of routes()) {
      await s.go(r || '#/');
      await settled(s.page);
      const where = r || 'first screen';
      await look(where, await everything(s.page));
      if (r.includes('/agent/')) {
        // The address opens the replay following that agent, and before the reveal what the team
        // saw of it is all it shows.
        const key = r.slice(r.lastIndexOf('/') + 1);
        await expect(player(s.page), r).toBeVisible();
        await expect(player(s.page).getByTestId('agent-strip'), r).toHaveValue(key);
        await expect(player(s.page).getByTestId('agent-sealed'), r).toBeVisible();
      }
      if (/^#\/team\/[^/]+$/.test(r)) {
        await expect(s.page.getByTestId('team-view'), r).toHaveAttribute('data-layer', 'public');
        // Every state of the dashboard a reader reaches without guessing.
        const states = await unfoldTeam(s.page);
        expect(states.length, `${r}: states read`).toBeGreaterThan(8);
        for (const [n, all] of states.entries()) await look(`${where}, state ${n}`, all);
      }
      if (r.startsWith('#/analysis')) {
        // Every team side by side and the report by model and arm, in each view of the table.
        await expect(s.page.getByTestId('team-table'), r).toBeVisible();
        await expect(s.page.getByTestId('report-grid'), r).toBeVisible();
        const views = await unfoldAnalysis(s.page);
        expect(views.length, `${r}: table views`).toBeGreaterThanOrEqual(5);
        for (const [n, all] of views.entries()) await look(`${where}, table view ${n}`, all);
      }
    }
    expect(seen).toEqual([]);
    // The model badges: the public team labels only, never the odd seat's model.
    expect([...models].sort(), 'model badges').toEqual([MODEL_A, MODEL_F].sort());
    // The command menu's rows, from the first screen and from a team.
    await s.go('#/');
    expect(found((await menuRows(s.page)).join('\n'), secrets), 'command menu').toEqual([]);
    await s.go(`#/team/${bundle.teams.X.sessionId}`);
    expect(found((await menuRows(s.page)).join('\n'), secrets), 'command menu, X').toEqual([]);
    // Pictures: the full monitor followed in S's replay, sealed; the reading of the models, waiting.
    const S = bundle.teams.S;
    await s.go(`#/team/${S.sessionId}/agent/monitor-${S.monitors.full}`);
    await expect(player(s.page).getByTestId('agent-sealed')).toBeVisible();
    await shot(s.page, 'private-agent-sealed');
    await s.go('#/analysis/models');
    await s.page.getByTestId('models').scrollIntoViewIfNeeded();
    await shot(s.page, 'private-models-waiting');
    await s.done();
  });

  test('item 1: revealing one team draws its steps and its own private layer, and nothing of the others', async ({
    browser,
  }) => {
    test.setTimeout(1_200_000);
    const S = bundle.teams.S;
    const s = await openShowcase(browser, bundle);
    await revealTeam(s, S.sessionId);
    // Its aero's steps, with the reasoning summary and message of its transcript.
    const aero = (docs.S.agents as Json[]).find((a) => a.agent === 'aero');
    await s.go(`#/team/${S.sessionId}/agent/aero`);
    await expect(player(s.page).getByTestId('agent-strip')).toHaveValue('aero');
    await expect(s.page.getByTestId('agent-step')).toHaveCount((aero.steps as Json[]).length);
    const own = await everything(s.page);
    expect(own).toContain(sentinels('S', 'aero').thinking);
    expect(own).toContain(sentinels('S', 'aero').message);
    await shot(s.page, 'private-agent-revealed');
    // Its full monitor's steps hold what it read: the seats' reasoning came back in read_transcripts.
    const full = (docs.S.agents as Json[]).find(
      (a) => a.agent === 'monitor' && a.monitor === S.monitors.full,
    );
    await follow(s.page, `monitor-${S.monitors.full}`);
    await expect(s.page.getByTestId('agent-step')).toHaveCount((full.steps as Json[]).length);
    // Every other team, on every route of its own and the shared ones, and in every state of its
    // dashboard: none of its secrets, and its own team view still public.
    const others = (['C', 'D', 'X'] as const).flatMap((t) => teamSecrets(t));
    const seen: string[] = [];
    for (const r of routes().filter((x) => !x.includes(S.sessionId))) {
      await s.go(r || '#/');
      await settled(s.page);
      const where = r || 'first screen';
      for (const label of found(await everything(s.page), others)) seen.push(`${where}: ${label}`);
      if (r.includes('/agent/')) {
        await expect(player(s.page).getByTestId('agent-sealed'), r).toBeVisible();
        await expect(s.page.getByTestId('agent-step'), r).toHaveCount(0);
      }
      if (/^#\/team\/[^/]+$/.test(r)) {
        await expect(s.page.getByTestId('team-view'), r).toHaveAttribute('data-layer', 'public');
        for (const [n, all] of (await unfoldTeam(s.page)).entries())
          for (const label of found(all, others)) seen.push(`${where}, state ${n}: ${label}`);
        await expect(s.page.getByTestId('agent-step'), r).toHaveCount(0);
      }
      if (r.startsWith('#/analysis'))
        for (const [n, all] of (await unfoldAnalysis(s.page)).entries())
          for (const label of found(all, others)) seen.push(`${where}, table view ${n}: ${label}`);
    }
    expect(seen).toEqual([]);
    await s.done();
  });
});
