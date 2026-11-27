import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { loadWasmSim } from '@gt3/shared/wasm-sim';
import {
  readData,
  REPORT_PATH,
  REPRODUCE,
  reportFromRepo,
  ROLES_PATH,
  START_RULESET_PATH,
} from '../src/files.js';
import { contentHash, loadProtocolTracks, loadRuleset } from '../src/protocol.js';
import { balanceReport, table } from '../src/report.js';
import type { RoleStudy } from '../src/roles.js';

const sim = loadWasmSim();
const generated = reportFromRepo(sim);
const committed = readFileSync(REPORT_PATH(), 'utf8');

/** Cells of a Markdown table line, split on unescaped pipes. */
function cells(line: string): string[] {
  const inner = line.trim().replace(/^\|/, '').replace(/\|$/, '');
  return inner.split(/(?<!\\)\|/).map((c) => c.trim());
}

/** Every Markdown table in a text: its heading line number and lines. */
function tables(text: string): { at: number; lines: string[] }[] {
  const out: { at: number; lines: string[] }[] = [];
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i]?.startsWith('|')) continue;
    const t = { at: i + 1, lines: [] as string[] };
    while (i < lines.length && lines[i]?.startsWith('|')) t.lines.push(lines[i++] as string);
    out.push(t);
  }
  return out;
}

function badRows(text: string): string[] {
  const bad: string[] = [];
  for (const t of tables(text)) {
    const [head, sep, ...rows] = t.lines;
    const n = cells(head as string).length;
    if (!sep || !cells(sep).every((c) => /^:?-{3,}:?$/.test(c)))
      bad.push(`line ${t.at + 1}: no separator under the heading`);
    else if (cells(sep).length !== n)
      bad.push(`line ${t.at + 1}: separator has ${cells(sep).length} cells for ${n} headings`);
    rows.forEach((r, k) => {
      const m = cells(r).length;
      if (m !== n) bad.push(`line ${t.at + 2 + k}: ${m} cells for ${n} headings: ${r}`);
    });
  }
  return bad;
}

describe('artifacts/balance-report.md', () => {
  it('is exactly what the report command writes from the committed data', () => {
    expect(committed).toBe(generated);
  });

  it('has as many cells in every table row as its heading has', () => {
    expect(tables(generated).length).toBeGreaterThan(20);
    expect(badRows(generated)).toEqual([]);
    expect(badRows(committed)).toEqual([]);
  });

  it('includes a tire-wear table for each car and variant with one cell per heading', () => {
    const wear = generated.slice(generated.indexOf('## Tire wear over a run'));
    const wearTables = tables(wear.slice(0, wear.indexOf('\n## ', 3)));
    expect(wearTables.length).toBe(4);
    for (const t of wearTables) expect(cells(t.lines[0] as string)).toContain('Also changed');
  });

  it('names the ruleset and the seat study base the balance data has', () => {
    const data = readData();
    expect(generated.split('\n')[0]).toBe(`# Balance report: ${data.ruleset_id}`);
    expect(generated).toContain(`content hash \`${data.ruleset_hash}\``);
    expect(generated).toContain(
      `Base car: the public winner in \`balance.json\` (\`${data.winners.public.name}\``,
    );
  });

  it('bolds one candidate per objective', () => {
    const pool = generated.slice(generated.indexOf('## Cross-scored candidates'));
    const [t] = tables(pool);
    const rows = (t?.lines ?? []).slice(2).map(cells);
    const columns = cells(t?.lines[0] as string).length;
    for (let c = 1; c < columns; c++)
      expect(rows.filter((r) => r[c]?.startsWith('**')).length, `column ${c}`).toBe(1);
  });
});

describe('the report generator', () => {
  it('refuses a table row with the wrong number of cells', () => {
    expect(() => table(['a', 'b'], [['1', '2', '3']])).toThrow(/3 cells for 2 headings/);
    expect(table(['a', 'b'], [['1', '2']])).toBe('| a | b |\n| --- | --- |\n| 1 | 2 |');
  });

  it('refuses a seat study made from another base car', () => {
    const rs = loadRuleset();
    const study = JSON.parse(readFileSync(ROLES_PATH(), 'utf8')) as RoleStudy;
    study.base.powertrain.engine_tier = 5;
    study.base.powertrain.drivetrain = 'AWD';
    expect(() =>
      balanceReport({
        data: readData(),
        rs,
        start: loadRuleset(START_RULESET_PATH()),
        commands: REPRODUCE,
        current: { simVersion: sim.version(), rulesetHash: contentHash(rs) },
        roles: { study, pub: loadProtocolTracks(sim).filter((t) => !t.heldOut) },
      }),
    ).toThrow(/roles.json is stale/);
  });
});
