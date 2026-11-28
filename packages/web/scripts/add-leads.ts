/**
 * Write a bundle's "where to start" list into its index (`where_to_start`), from the public
 * record of each team by the rules in src/showcase/leads.ts. The exporter is asked to do this
 * itself (the report's proposed change); until then this script does it for the fixture bundle
 * and for any bundle opened for review.
 *
 *   pnpm --filter @gt3/web exec tsx scripts/add-leads.ts <bundle dir>
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { runInNewContext } from 'node:vm';
import type { ShowcaseTeam, TeamSession } from '@gt3/shared';
import type { ShowcaseIndex } from '../src/showcase/data';
import { publicOf, teamLeads, whereToStart } from '../src/showcase/leads';
import { trackTitle } from '../src/showcase/text';

function read<T>(file: string): { key: string; value: T } {
  let out: { key: string; value: T } | undefined;
  runInNewContext(readFileSync(file, 'utf8'), {
    __gt3Showcase: { put: (key: string, value: unknown) => (out = { key, value: value as T }) },
  });
  if (!out) throw new Error(`nothing in ${file}`);
  return out;
}

export function addLeads(dir: string): ShowcaseIndex {
  const file = join(dir, 'data', 'index.js');
  const { key, value: index } = read<ShowcaseIndex>(file);
  const trackName = (id: string) =>
    index.tracks.find((t) => t.track_id === id)?.name ?? trackTitle(id);
  const teams = index.teams.map((row) => {
    const doc = read<ShowcaseTeam>(join(dir, row.document)).value;
    return {
      session_id: row.session_id,
      leads: teamLeads(publicOf(doc.session as unknown as TeamSession), trackName),
    };
  });
  const next: ShowcaseIndex = { ...index, where_to_start: whereToStart(teams) };
  writeFileSync(file, `__gt3Showcase.put(${JSON.stringify(key)}, ${JSON.stringify(next)});\n`);
  return next;
}

if (process.argv[1] && import.meta.filename === process.argv[1]) {
  const dir = resolve(process.argv[2] ?? '');
  const out = addLeads(dir);
  for (const p of out.where_to_start ?? [])
    console.log(
      `${p.rule}: ${out.teams.find((t) => t.session_id === p.session_id)?.name} - ${p.text}`,
    );
}
