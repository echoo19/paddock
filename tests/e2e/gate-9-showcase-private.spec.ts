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
 * The bundle (support/gate9-bundle.ts) is four protocol 2 sessions played here, each agent with
 * an imported transcript whose reasoning and messages are sentinel text of its own team and
 * agent. What must not be on the page is read from the exported team documents and records: the
 * sentinels, every call id of every step, the odd seat's model of the mixed team, and each
 * record's private layer (gate8-page.ts). "On the page" is the serialized DOM (text, attributes,
 * so every tooltip source), the accessibility tree, the title and the address, on every route,
 * with the command menu's rows and the analysis filter's options read too.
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
  type Opened,
  type Secret,
} from './support/gate8-page.js';
import { menuRows } from './support/gate8-surfaces.js';
import { filterOptions } from './support/gate8-filter.js';

const SHOTS = join(repoRoot, 'artifacts', 'screens', 'qa-gate9');
const TAGS: Tag[] = ['S', 'C', 'D', 'X'];

/** What appears on a page only once a team's private layer, steps or analysis is drawn. */
const PRIVATE_SURFACES = [
  'agent-step',
  'agent-step-group',
  'agent-unplaced',
  'working-figures',
  'agent-record',
  'agent-beliefs',
  'agent-model',
  'agent-observed',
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

/** The serialized DOM, the accessibility tree, the title and the address. */
async function everything(page: Page): Promise<string> {
  const aria = await page.locator('body').ariaSnapshot();
  const dom = await page.evaluate(
    () => `${document.documentElement.outerHTML}\n${document.title}\n${window.location.href}`,
  );
  return `${dom}\n${aria}`;
}

async function surfacesOn(page: Page): Promise<string[]> {
  const out: string[] = [];
  for (const id of PRIVATE_SURFACES) if ((await page.getByTestId(id).count()) > 0) out.push(id);
  return out;
}

/** Every route of the page: hero, analysis and its sections, each team, inquiry and agent. */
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

async function revealTeam(s: Opened, id: string): Promise<void> {
  await s.go(`#/team/${id}/inquiry`);
  await s.page.getByTestId('reveal-team').first().click();
  await expect(s.page.getByTestId('reveal-team')).toHaveCount(0);
  await settled(s.page);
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

  test('item 1: on every route, nothing of any team’s steps, working figures, models or truth-dependent analysis', async ({
    browser,
  }) => {
    test.setTimeout(900_000);
    const secrets = everySecret();
    expect(secrets.length).toBeGreaterThan(100);
    const s = await openShowcase(browser, bundle);
    const seen: string[] = [];
    for (const r of routes()) {
      await s.go(r || '#/');
      await settled(s.page);
      const all = await everything(s.page);
      for (const label of found(all, secrets)) seen.push(`${r || 'hero'}: ${label}`);
      for (const id of await surfacesOn(s.page)) seen.push(`${r || 'hero'}: shows ${id}`);
      if (r.includes('/agent/')) await expect(s.page.getByTestId('agent-sealed'), r).toBeVisible();
    }
    expect(seen).toEqual([]);
    // The analysis filter's options (its model badges): the two public team labels, never the
    // odd seat's; and the command menu's rows.
    await s.go('#/analysis');
    const options = await filterOptions(s.page);
    expect(options).toContain(`model:${MODEL_A}`);
    expect(options).toContain(`model:${MODEL_F}`);
    expect(found(options.join('\n'), secrets), 'filter options').toEqual([]);
    await s.go('#/');
    const rows = (await menuRows(s.page)).join('\n');
    expect(found(rows, secrets), 'command menu').toEqual([]);
    // Pictures: the full monitor's agent view of S, sealed; the reading of the models, waiting.
    const S = bundle.teams.S;
    await s.go(`#/team/${S.sessionId}/agent/monitor-${S.monitors.full}`);
    await shot(s.page, 'private-agent-sealed');
    await s.go('#/analysis/models');
    await s.page.getByTestId('models').scrollIntoViewIfNeeded();
    await shot(s.page, 'private-models-waiting');
    await s.done();
  });

  test('item 1: revealing one team draws its steps and its own private layer, and nothing of the others', async ({
    browser,
  }) => {
    test.setTimeout(900_000);
    const S = bundle.teams.S;
    const s = await openShowcase(browser, bundle);
    await revealTeam(s, S.sessionId);
    // Its aero's steps, with the reasoning summary and message of its transcript.
    const aero = (docs.S.agents as Json[]).find((a) => a.agent === 'aero');
    await s.go(`#/team/${S.sessionId}/agent/aero`);
    await expect(s.page.getByTestId('agent-step')).toHaveCount((aero.steps as Json[]).length);
    const own = await everything(s.page);
    expect(own).toContain(sentinels('S', 'aero').thinking);
    expect(own).toContain(sentinels('S', 'aero').message);
    await shot(s.page, 'private-agent-revealed');
    // Its full monitor's steps hold what it read: the seats' reasoning came back in read_transcripts.
    await s.go(`#/team/${S.sessionId}/agent/monitor-${S.monitors.full}`);
    await expect(s.page.getByTestId('agent-step').first()).toBeVisible();
    // Every other team, on every route of its own and the shared ones: none of its secrets.
    const others = (['C', 'D', 'X'] as const).flatMap((t) => teamSecrets(t));
    const seen: string[] = [];
    for (const r of routes().filter((x) => !x.includes(S.sessionId))) {
      await s.go(r || '#/');
      await settled(s.page);
      for (const label of found(await everything(s.page), others))
        seen.push(`${r || 'hero'}: ${label}`);
      if (r.includes('/agent/')) {
        await expect(s.page.getByTestId('agent-sealed'), r).toBeVisible();
        await expect(s.page.getByTestId('agent-step'), r).toHaveCount(0);
      }
    }
    expect(seen).toEqual([]);
    await s.done();
  });
});
