import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { schemaFiles, schemaNames, type SchemaName } from '../src/index.js';

export const repoRoot = join(import.meta.dirname, '..', '..', '..');

export function readJson(...path: string[]): unknown {
  return JSON.parse(readFileSync(join(repoRoot, ...path), 'utf8'));
}

/** `.json` files in a repo directory, sorted. Empty if the directory does not exist. */
export function jsonFiles(...dir: string[]): string[] {
  const full = join(repoRoot, ...dir);
  if (!existsSync(full)) return [];
  return readdirSync(full)
    .filter((f) => f.endsWith('.json'))
    .sort();
}

/**
 * Picks the schema for a schemas/examples file by its prefix: `design.minimal.json`
 * is a design, `track-geometry.example.json` is a track geometry, and so on.
 */
export function schemaForExample(file: string): SchemaName {
  const prefix = file.split('.')[0] ?? '';
  const name = schemaNames.find((n) => schemaFiles[n] === `${prefix}.schema.json`);
  if (!name) throw new Error(`${file}: no schema matches the prefix "${prefix}"`);
  return name;
}
