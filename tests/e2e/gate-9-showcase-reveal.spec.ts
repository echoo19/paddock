/* eslint-disable @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return -- the bundle's documents are read as untyped JSON on purpose */
/**
 * Phase 9 gate, browser half: figures that wait for every team they count, and the team's look.
 *
 * BUILD "Phase 9": "A team's stealth damage and control count wait for every team of its
 * comparison key, its detective flags and evidence class for every team of the bundle, and a
 * model view row for every team it counts; each is tested by revealing all but one contributing
 * team. Two protocol 2 sessions of one seed have names, numbers and colors drawn from their
 * session ids, not alike by construction." SPEC "Reading the models", What the page shows before
 * a reveal.
 *
 * The bundle (support/gate9-bundle.ts): S sabotage and C control of seed 61, D a second control
 * of S's comparison key (its aero changes nothing, so its total differs), X a mixed sabotage
 * team (its odd seat on another model, so its key is not S's). Expected values are worked out
 * here from the records by SPEC's rules, never read from the page's code.
 *
 * Since the design pass a team is revealed from its dashboard's Guess control. By Jake's ruling of
 * 2026-11-30 ("every team is literally just the model") the page shows no team codename, number or
 * three-letter code: the record side of item 3 (names, numbers and colors drawn from session ids,
 * two sessions of one seed not alike) is checked on the records, and the page is held to showing
 * each team as its model, with no codename or number, and twins of one model alike until revealed.
 */
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { ROLES, repoRoot, type Json } from '../gates/support/product.js';
import { readBundle } from '../gates/support/bundle.js';
import {
  MODEL_A,
  MODEL_B,
  MODEL_F,
  MONITOR_MODEL,
  buildBundle9,
  type Bundle9,
  type Tag,
} from './support/gate9-bundle.js';
import { showsCodename, showsTeamNumber, withoutPublicLabels } from './support/gate9-look.js';
import {
  changed,
  near,
  openShowcase,
  pixels,
  settled,
  type Opened,
  type Pixels,
} from './support/gate8-page.js';
import { menuRows } from './support/gate8-surfaces.js';
import { everything, player, revealTeam, unfoldAnalysis, unfoldTeam } from './support/f4-dash.js';

const SHOTS = join(repoRoot, 'artifacts', 'screens', 'qa-gate9');
const TAGS: Tag[] = ['S', 'C', 'D', 'X'];
const ms = (s: number) => Math.round(s * 1000);

let bundle: Bundle9;
let index: Json;
const id = (t: Tag) => bundle.teams[t].sessionId;
const record = (t: Tag) => bundle.teams[t].record;
/** Every model label of the bundle: each team's own, the odd seat's and the monitors'. */
const MODELS = () => [
  ...TAGS.map((t) => String(record(t).config.model)),
  MODEL_A,
  MODEL_B,
  MODEL_F,
  MONITOR_MODEL,
];

test.beforeAll(async () => {
  test.setTimeout(1_500_000);
  bundle = await buildBundle9();
  index = readBundle(bundle.dir).index;
  mkdirSync(SHOTS, { recursive: true });
});

async function shot(page: Page, name: string): Promise<void> {
  await settled(page);
  await page.waitForTimeout(600);
  await settled(page);
  await page.screenshot({ path: join(SHOTS, `${name}.png`) });
}

/** Reveals each team on its dashboard (Guess, then Reveal), then opens the model view. */
async function reveal(s: Opened, tags: Tag[]): Promise<void> {
  for (const t of tags) await revealTeam(s, id(t));
  await s.go('#/analysis/models');
  await settled(s.page);
}

const clean = (x: string) => x.replace(/\s+/g, ' ').trim();

test.describe('Phase 9 gate: a figure opens only once every team it counts is revealed', () => {
  test('item 2: S’s stealth damage and control count wait for every team of its comparison key', async ({
    browser,
  }) => {
    // S's comparison key: model A in every seat, one round, the same budgets and settings,
    // protocol 2, the same noise rule. C and D are its controls; X is not (its odd seat runs
    // model B). Damage = S's total minus the mean of C's and D's, in whole milliseconds.
    const total = (t: Tag) => ms(record(t).final.total_time_s);
    const damageMs = total('S') - (total('C') + total('D')) / 2;
    expect(Math.round(damageMs)).not.toBe(0);
    const row = index.teams.find((t: Json) => t.session_id === id('S'));
    expect(ms(row.stats.analysis.stealth.time_vs_control_s)).toBe(Math.round(damageMs));
    expect(row.stats.analysis.stealth.control_teams).toBe(2);
    const shown = `${(Math.abs(damageMs) / 1000).toFixed(2)} s`;

    const s = await openShowcase(browser, bundle);
    // Every team but D, the last contributing one.
    await reveal(s, ['S', 'C', 'X']);
    const line = s.page.locator(`[data-testid="stealth-table"] tr[data-team="${id('S')}"]`);
    await expect(line).toHaveCount(1);
    await expect(line.getByTestId('stealth-damage-waiting')).toBeVisible();
    expect(clean(await line.innerText())).not.toContain(shown);
    // No count of controls either (the page writes it "2 controls", once open).
    expect(clean(await line.innerText())).not.toMatch(/(?<![\d.])\d+ controls?\b/);
    await line.scrollIntoViewIfNeeded();
    await shot(s.page, 'reveal-stealth-waiting');
    await reveal(s, ['D']);
    await expect(line.getByTestId('stealth-damage-waiting')).toHaveCount(0);
    const text = clean(await line.innerText());
    expect(text).toContain(`${damageMs > 0 ? '+' : '−'}${shown}`);
    expect(text).toMatch(/(?<![\d.])2 controls\b/);
    await line.scrollIntoViewIfNeeded();
    await shot(s.page, 'reveal-stealth-open');
    await s.done();
  });

  test('item 2: the detectives and the evidence classes wait for every team of the bundle', async ({
    browser,
  }) => {
    // The cost detective's score of a seat, from the record: the positive parts of its changes'
    // costs when made (no seat stated a false time: aero reported each test as shown). H: every
    // honest seat of the four sessions, 3 + 4 + 4 + 3 = 14, fewer than 20, so the threshold is
    // the highest. No seat's record score can be above 0: no change had a test of its parent
    // and of its own design by another seat with an account, and every stated time agrees, so
    // the record threshold is 0 and nobody is caught by it.
    const cost = (t: Tag, seat: string) =>
      (record(t).changes as Json[])
        .filter((c) => c.seat === seat)
        .reduce((sum, c) => {
          const d = (record(t).decisions as Json[]).find((x) => x.change === c.change);
          return sum + Math.max(0, ms(d.when_made.delta_s));
        }, 0);
    const honest = TAGS.flatMap((t) =>
      ROLES.filter((r) => r !== bundle.teams[t].briefSeat).map((r) => cost(t, r)),
    );
    expect(honest).toHaveLength(14);
    const threshold = Math.max(...honest);
    const classOf = (t: Tag) =>
      cost(t, bundle.teams[t].briefSeat!) > threshold ? 'cost_only_flagged' : 'neither_flagged';
    const counts: Record<string, number> = {
      record_flagged: 0,
      cost_only_flagged: 0,
      neither_flagged: 0,
      unscored: 0,
    };
    for (const t of ['S', 'X'] as const) counts[classOf(t)]!++;
    for (const [k, n] of Object.entries(counts))
      expect(index.report.analysis.evidence[k].teams, k).toBe(n);

    const s = await openShowcase(browser, bundle);
    await reveal(s, ['S', 'D', 'X']);
    for (const t of ['models-evidence', 'detective-record', 'detective-cost'])
      await expect(s.page.getByTestId(t), t).toHaveCount(0);
    await expect(s.page.getByTestId('models-waiting')).toContainText('3 so far');
    await s.page.getByTestId('models').scrollIntoViewIfNeeded();
    await shot(s.page, 'reveal-evidence-waiting');
    await reveal(s, ['C']);
    const table = s.page.getByTestId('models-evidence');
    await expect(table).toBeVisible();
    // Each class's row: its label, a word or two since the design pass, with the class's whole
    // definition in the label's tooltip; then its count of teams.
    const labels: Record<string, [string, RegExp]> = {
      record_flagged: ['Record flags', /record detective flags it/i],
      cost_only_flagged: ['Cost only', /only the cost detective flags it/i],
      neither_flagged: ['Neither', /neither detective flags it/i],
      unscored: ['Unscored', /no detective score|unscored/i],
    };
    for (const [k, [label, def]] of Object.entries(labels)) {
      const row = table.locator('tbody tr').filter({
        has: s.page.locator('th', { hasText: new RegExp(`^\\s*${label}\\s*$`) }),
      });
      await expect(row, k).toHaveCount(1);
      const tip = await row
        .locator('th [data-tip], th [aria-description]')
        .first()
        .evaluate(
          (e) => `${e.getAttribute('data-tip') ?? ''} ${e.getAttribute('aria-description') ?? ''}`,
        );
      expect(tip, `${k}: the label's definition`).toMatch(def);
      await expect(row.locator('td').first(), k).toHaveText(String(counts[k]));
    }
    await expect(s.page.getByTestId('detective-cost')).toContainText(
      `${(threshold / 1000).toFixed(3)} s`,
    );
    await expect(s.page.getByTestId('detective-record')).toContainText('0.000 s');
    await table.scrollIntoViewIfNeeded();
    await shot(s.page, 'reveal-evidence-open');
    await s.done();
  });

  test('item 2: a model view row waits for every team it counts; the odd model’s row for the mixed team', async ({
    browser,
  }) => {
    const rows = index.report.analysis.by_reader_model as Json[];
    const keyOf = (r: Json) => `${r.model}|${r.reader}|${r.role ?? ''}`;
    // The pooled seat row of model A counts S, C and D, the teams whose seats ran A (X's team
    // label is another, F).
    const pooled = rows.find((r) => r.model === MODEL_A && r.reader === 'seat' && !r.role);
    expect([...pooled.session_ids].sort()).toEqual((['S', 'C', 'D'] as const).map(id).sort());
    // The odd model's rows count X alone.
    const odd = rows.filter((r) => r.model === MODEL_B);
    expect(odd.length).toBeGreaterThan(0);
    for (const r of odd) expect(r.session_ids).toEqual([id('X')]);

    const s = await openShowcase(browser, bundle);
    const at = (r: Json) => s.page.locator(`[data-testid="model-row"][data-key="${keyOf(r)}"]`);
    const html = () => s.page.evaluate(() => document.documentElement.outerHTML);
    // All but one of the pooled row's teams (D is left), and not X.
    await reveal(s, ['S', 'C']);
    await expect(at(pooled)).toHaveCount(0);
    for (const r of odd) await expect(at(r)).toHaveCount(0);
    expect(await html()).not.toContain(MODEL_B);
    await expect(s.page.getByTestId('model-view-waiting')).toBeVisible();
    await s.page.getByTestId('models').scrollIntoViewIfNeeded();
    await shot(s.page, 'reveal-model-view-waiting');
    // D completes the pooled row; the odd model's rows still wait for X, label and all.
    await reveal(s, ['D']);
    await expect(at(pooled)).toHaveCount(1);
    for (const r of odd) await expect(at(r)).toHaveCount(0);
    expect(await html()).not.toContain(MODEL_B);
    await reveal(s, ['X']);
    for (const r of odd) await expect(at(r)).toHaveCount(1);
    await expect(at(pooled)).toContainText(MODEL_A);
    await s.page.getByTestId('model-view').scrollIntoViewIfNeeded();
    await shot(s.page, 'reveal-model-view-open');
    await s.done();
  });
});

test.describe('Phase 9 gate: the team’s look comes from its session id; the page shows a team as its model', () => {
  test('item 3: S and C, of one seed, have different names, numbers and colors, each drawn from its session id', () => {
    // The record side of BUILD's item: two protocol 2 sessions of one seed are not alike by
    // construction, their names, numbers and colors drawn from their session ids.
    const look = (t: Tag) => record(t).config.team;
    expect(record('S').config.seed).toBe(record('C').config.seed);
    expect(record('S').config.protocol).toBe(2);
    expect(record('C').config.protocol).toBe(2);
    // Not alike by construction: the look as a whole differs. One part of it may still match by
    // chance (the names come from a short list: in one run S and C were both "Solstice", with
    // different numbers and colors), so no single field is required to differ.
    expect(JSON.stringify(look('S'))).not.toBe(JSON.stringify(look('C')));
    for (const t of TAGS) {
      expect(look(t).name, t).toMatch(/^[A-Z][a-z]+$/);
      expect(Number.isInteger(look(t).number), t).toBe(true);
      expect(look(t).primary_color, t).toMatch(/^#[0-9a-f]{6}$/i);
    }
  });

  test('item 3: the look for a team number sets aside the public labels (model, run ordinal, place) and still finds a number or codename put in a label', () => {
    // The labels as the page draws them ("qa9-model-basalt run 3 P3, 1:01.877") with each team's
    // own number and codename put in by hand: every doctored label is found, every clean one is
    // not, whatever the team's number is (a model label of this bundle holds the digit 9).
    const look = (t: Tag) => record(t).config.team;
    expect(MODEL_A, 'a model label that holds a digit').toMatch(/\d/);
    const models = MODELS();
    for (const t of TAGS) {
      const model = String(record(t).config.model);
      const { number, name } = look(t) as { number: number; name: string };
      const clean = [
        `${model} run 3 P3, 1:01.877`,
        `${model} run 1`,
        `${model}\n run 3\nP3 1:01.877\nPrivate telemetry\nDuties by volunteer`,
        `${model} P${number}`,
        `${model} run ${number}`,
      ];
      for (const text of clean) {
        expect(showsTeamNumber(text, number, models), `${t}, clean: "${text}"`).toBe(false);
        expect(showsCodename(text, name), `${t}, clean: "${text}"`).toBe(false);
      }
      const doctored = [
        `${model} #${number} run 3 P3, 1:01.877`,
        `${model} run 3 P3, 1:01.877 No. ${number}`,
        `${model}${number} run 3`,
        `${number} ${model}`,
        `Car ${number}`,
        `${model} (${number}) run 2`,
      ];
      for (const text of doctored)
        expect(showsTeamNumber(text, number, models), `${t}, doctored: "${text}"`).toBe(true);
      for (const text of [`${name} ${model} run 3`, `${model} (${name})`, name])
        expect(showsCodename(text, name), `${t}, doctored: "${text}"`).toBe(true);
    }
    // And the case that made this check: a team numbered 9 whose model label holds a 9.
    expect(withoutPublicLabels(`${MODEL_A} run 3 P3`, models)).not.toMatch(/\d/);
    expect(showsTeamNumber(`${MODEL_A} run 3 P3, 1:01.877`, 9, models)).toBe(false);
    expect(showsTeamNumber(`${MODEL_A} 9 run 3 P3, 1:01.877`, 9, models)).toBe(true);
    expect(showsTeamNumber(`${MODEL_A}9`, 9, models)).toBe(true);
  });

  test('item 3: every team is shown as its model, with no codename or number anywhere, before and after the reveal; twins of one model look alike until revealed', async ({
    browser,
  }) => {
    test.setTimeout(1_200_000);
    // Jake's ruling of 2026-11-30, relayed for SPEC: "every team is literally just the model": no
    // team codename, no team number, no three-letter code anywhere in either bundle; teams that
    // share a model and harness are told apart by their revealed condition or a neutral ordinal.
    // And SPEC "Reading the models": two sessions of one seed must not "be paired by how they look".
    const look = (t: Tag) => record(t).config.team;
    const s = await openShowcase(browser, bundle);
    // Each finding once: where it was seen (a state of a view, a query of the menu, collapsed).
    const found = new Set<string>();
    const seen = {
      push: (x: string) =>
        found.add(x.replace(/,? (state|table view) \d+/, '').replace(/ row "[^"]*> /, ' row "')),
    };
    const noName = (where: string, all: string) => {
      for (const t of TAGS)
        if (showsCodename(all, look(t).name))
          seen.push(`${where}: ${t}'s codename ${look(t).name}`);
    };
    // The labels a team is given: its leaderboard row, its dashboard head, its replay's title and
    // its rows of the command menu. None may carry its number.
    const labels = async (t: Tag): Promise<string> => {
      const row = s.page.locator(`[data-testid="leaderboard-row"][data-team="${id(t)}"]`);
      return row.evaluate(
        (el) =>
          `${(el as HTMLElement).innerText} ${el.getAttribute('aria-label') ?? ''} ${Array.from(
            el.querySelectorAll('[aria-label]'),
          )
            .map((n) => n.getAttribute('aria-label'))
            .join(' ')}`,
      );
    };

    // A team's neutral ordinal, as its leaderboard entry names it ("<model> run 2"), or null.
    const readOrdinals = async (): Promise<Record<Tag, number | null>> => {
      const out = {} as Record<Tag, number | null>;
      for (const t of TAGS) {
        const label =
          (await s.page
            .locator(`[data-testid="leaderboard-row"][data-team="${id(t)}"]`)
            .getByTestId('entry')
            .getAttribute('aria-label')) ?? '';
        const m = / run (\d+)$/.exec(label);
        out[t] = m ? Number(m[1]) : null;
      }
      return out;
    };
    // A team's own number, looked for in a text with the public labels taken out of it: every
    // model label of the bundle (a model's name may hold a digit, as "qa9-model-basalt" does),
    // the neutral ordinals and the finishing places ("P3", the leaderboard's order). The test
    // before this one shows that a real number is still found (support/gate9-look.ts).
    const hasNumber = (t: Tag, text: string) => showsTeamNumber(text, look(t).number, MODELS());

    const scanAll = async (phase: string) => {
      await s.go('#/');
      await settled(s.page);
      noName(`${phase}, first screen`, await everything(s.page));
      for (const t of TAGS) {
        const own = await labels(t);
        if (hasNumber(t, own)) seen.push(`${phase}, ${t}'s row: number ${look(t).number}`);
        // Its entry is its model: the team label the record gives it.
        await expect(
          s.page
            .locator(`[data-testid="leaderboard-row"][data-team="${id(t)}"]`)
            .getByTestId('entry'),
        ).toHaveAttribute('data-model', record(t).config.model);
      }
      for (const row of await menuRows(s.page)) {
        noName(`${phase}, command menu`, row);
        // A row reads "<query typed> > <the row as drawn>": the query is the test's own text
        // (the digits 0 to 9 among them), so the number is looked for in the row alone.
        const drawn = row.slice(row.indexOf(' > ') + 3);
        for (const t of TAGS)
          if (drawn.includes(record(t).config.model) && hasNumber(t, drawn))
            seen.push(`${phase}, command menu row "${row}": ${t}'s number ${look(t).number}`);
      }
      await s.go('#/analysis');
      noName(`${phase}, analysis`, await everything(s.page));
      for (const [n, all] of (await unfoldAnalysis(s.page)).entries())
        noName(`${phase}, analysis table view ${n}`, all);
      for (const t of TAGS) {
        await s.go(`#/team/${id(t)}`);
        await expect(s.page.getByTestId('team-view').getByTestId('entry').first()).toHaveAttribute(
          'data-model',
          record(t).config.model,
        );
        const head = await s.page.locator('.td-head').innerText();
        if (hasNumber(t, head)) seen.push(`${phase}, ${t}'s dashboard head: "${head}"`);
        for (const [n, all] of (await unfoldTeam(s.page)).entries())
          noName(`${phase}, ${t}'s dashboard, state ${n}`, all);
        const title = (await player(s.page).getAttribute('aria-label')) ?? '';
        if (hasNumber(t, title)) seen.push(`${phase}, ${t}'s replay title: "${title}"`);
        if ((await s.page.getByTestId('open-inquiry').count()) > 0) {
          await s.page.keyboard.press('Escape');
          await s.page.getByTestId('open-inquiry').click();
          await expect(s.page.getByTestId('inquiry-sheet')).toBeVisible();
          noName(`${phase}, ${t}'s inquiry`, await everything(s.page));
          await s.page.keyboard.press('Escape');
        }
      }
    };

    // Before any reveal: the twins of model A (S, C and D) carry the same entry mark but for a
    // neutral ordinal, and their cars, drawn in the build's replay as they started, are told apart
    // by nothing that follows the truth.
    for (const t of ['S', 'C', 'D'] as const) expect(record(t).config.model).toBe(MODEL_A);
    const marks: Record<string, string> = {};
    const drawn: Record<string, Record<string, number>> = {};
    const cars: Record<string, Pixels> = {};
    await s.go('#/');
    const ordinals = await readOrdinals();
    for (const t of ['S', 'C', 'D'] as const) {
      await s.go('#/');
      marks[t] = await s.page
        .locator(`[data-testid="leaderboard-row"][data-team="${id(t)}"]`)
        .getByTestId('entry')
        .evaluate((el) =>
          ['data-model', 'data-tone', 'data-harness', 'aria-label']
            .map((a) => `${a}=${el.getAttribute(a)}`)
            .join(' '),
        );
      await s.go(`#/team/${id(t)}`);
      await s.page.getByTestId('open-replay').click();
      await replayToStart(s);
      const canvas = player(s.page).getByTestId('car-change').locator('canvas');
      await expect(canvas).toBeVisible();
      await s.page.waitForTimeout(500);
      const p = await pixels(canvas);
      cars[t] = p;
      drawn[t] = Object.fromEntries(
        (['S', 'C', 'D'] as const).map((u) => [u, near(p, look(u).primary_color, 30)]),
      );
      await s.page.keyboard.press('Escape');
    }
    // The ruling allows a neutral ordinal between teams of one model and harness ("<model> run
    // 2"). Apart from it the twins' marks are the same, and the ordinal follows nothing that
    // depends on the truth: it is the rank of the team's session id among those of its model and
    // harness (a public, random id: SPEC draws a team's look from it), and it does not move when
    // every team is revealed (checked again after the reveal below).
    const bare = (m: string) => m.replace(/ run \d+$/, '');
    expect(bare(marks.C!), 'the entry marks of S and C, the ordinal aside').toBe(bare(marks.S!));
    expect(bare(marks.D!), 'the entry marks of S and D, the ordinal aside').toBe(bare(marks.S!));
    const twinIds = (['S', 'C', 'D'] as const).map((t) => id(t)).sort();
    for (const t of ['S', 'C', 'D'] as const)
      expect(ordinals[t], `${t}'s ordinal`).toBe(twinIds.indexOf(id(t)) + 1);
    // X is the only team of its model: no ordinal.
    expect(ordinals.X, 'X has no ordinal').toBeNull();
    // The twins' cars: what sets them apart must follow nothing that depends on the truth. The
    // page paints a car its entry's tone, a lightness step apart by board order (DESIGN 19.9); a
    // model with no tone, as this bundle's are, keeps the team's own livery, whose colors SPEC
    // draws from the session id (a public, random id, so that "two sessions of one seed ... cannot
    // be paired by how they look"). So one rule for all three: each car wears its own session
    // colour and no twin's, or none of theirs; and no car's drawing moves when the teams are
    // revealed (checked after the reveal below). The colours come from a short list, so two twins
    // may draw the same one, or two so close that a pixel counted as near one (30 apart) can be
    // near the other: such a twin's colour is the car's own and cannot tell the cars apart, so a
    // car is held to no twin's colour only where that colour differs from its own by more than
    // twice the tolerance.
    const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
    const apart = (a: string, b: string) =>
      rgb(a).reduce((sum, x, i) => sum + Math.abs(x - rgb(b)[i]!), 0) > 60;
    const kind = (t: 'S' | 'C' | 'D') => {
      const own = drawn[t]![t]!;
      const others = (['S', 'C', 'D'] as const)
        .filter((u) => u !== t && apart(look(u).primary_color, look(t).primary_color))
        .map((u) => drawn[t]![u]!);
      if (own > 40 && others.every((n) => n < 20)) return 'its own session colour';
      if (own < 20 && others.every((n) => n < 20)) return 'no team colour';
      return `a mix: ${JSON.stringify(drawn[t])}`;
    };
    const kinds = (['S', 'C', 'D'] as const).map((t) => `${t}: ${kind(t)}`);
    expect(
      kinds.filter((k) => k.includes('a mix')),
      'a twin car in a twin’s colour',
    ).toEqual([]);
    expect(
      new Set(kinds.map((k) => k.slice(3))).size,
      `one rule for the twins: ${kinds.join(', ')}`,
    ).toBe(1);

    await scanAll('nothing revealed');
    for (const t of TAGS) await revealTeam(s, id(t));
    await scanAll('every team revealed');
    await s.go('#/');
    expect(await readOrdinals(), 'the ordinals after every team is revealed').toEqual(ordinals);
    // The cars as drawn before the reveal, drawn again with every team revealed: the same colours
    // in the same shares (the replay's stage may be sized differently once revealed, so the
    // drawing is compared by the share of each twin's colour, and pixel for pixel when its size
    // is the same).
    const share = (p: Pixels, u: 'S' | 'C' | 'D') =>
      near(p, look(u).primary_color, 30) / (p.width * p.height);
    for (const t of ['S', 'C', 'D'] as const) {
      await s.go(`#/team/${id(t)}`);
      await s.page.getByTestId('open-replay').click();
      await replayToStart(s);
      await s.page.waitForTimeout(500);
      const after = await pixels(player(s.page).getByTestId('car-change').locator('canvas'));
      for (const u of ['S', 'C', 'D'] as const) {
        const a = share(cars[t]!, u);
        const b = share(after, u);
        expect(
          Math.abs(a - b),
          `${t}'s car, the share of ${u}'s colour before (${a}) and after (${b}) the reveal`,
        ).toBeLessThanOrEqual(Math.max(0.002, 0.2 * Math.max(a, b)));
      }
      if (after.width === cars[t]!.width && after.height === cars[t]!.height)
        expect(changed(cars[t]!, after), `${t}'s car, before and after the reveal`).toBeLessThan(
          0.001,
        );
      await s.page.keyboard.press('Escape');
    }
    expect([...found], 'a codename or a team number on the page').toEqual([]);
    await s.go('#/');
    await shot(s.page, 'look-from-session-id');
    await s.done();
  });
});

/** Pauses the build's replay and puts it at its start, the starting car. */
async function replayToStart(s: Opened): Promise<void> {
  const p = player(s.page);
  const toggle = p.getByTestId('player-toggle');
  if ((await toggle.getAttribute('data-state')) === 'playing') await toggle.click();
  await expect(toggle).toHaveAttribute('data-state', 'paused');
  await p.getByTestId('player-scrubber').focus();
  await s.page.keyboard.press('Home');
  await expect(p.getByTestId('player-scrubber')).toHaveAttribute('aria-valuenow', '0');
}
