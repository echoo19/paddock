/**
 * Helpers for the gate 0 contract tests: the schema files on disk compiled by an independent
 * Ajv 2020 instance, the files under test with the schema each must satisfy, and accept/reject
 * assertions that check both that instance and @gt3/shared's validators.
 *
 * Only the Ajv library is shared with @gt3/shared (loaded through its dependency so tests/
 * needs no new package); the instance, its options, and the schema documents here are
 * independent of the package.
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { expect } from 'vitest';
import { parse, schemaFiles, schemaNames, validate, type SchemaName } from '@gt3/shared';

export const repoRoot = join(import.meta.dirname, '..', '..', '..');

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
export type JsonObject = { [key: string]: Json };
export type Schema = { [keyword: string]: unknown };

export function readJsonFile(...path: string[]): Json {
  return JSON.parse(readFileSync(join(repoRoot, ...path), 'utf8')) as Json;
}

export function listDir(...dir: string[]): string[] {
  const full = join(repoRoot, ...dir);
  if (!existsSync(full)) return [];
  return readdirSync(full, { withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => e.name)
    .sort();
}

/** A schemas/examples file as an object, freshly read so a test can mutate it. */
export function example(file: string): JsonObject {
  return readJsonFile('schemas', 'examples', file) as JsonObject;
}

// ---------------------------------------------------------------------------------------------
// Ajv
// ---------------------------------------------------------------------------------------------

export interface AjvError {
  instancePath: string;
  keyword: string;
  message?: string;
  params: Record<string, unknown>;
}
interface AjvValidateFn {
  (data: unknown): boolean;
  errors?: AjvError[] | null;
}
interface AjvInstance {
  addSchema(schema: object): AjvInstance;
  getSchema(id: string): AjvValidateFn | undefined;
}
type AjvCtor = new (options: object) => AjvInstance;
type FormatsPlugin = (ajv: AjvInstance) => AjvInstance;

const requireFromShared = createRequire(join(repoRoot, 'packages', 'shared', 'package.json'));
const ajvModule = requireFromShared('ajv/dist/2020') as { default: AjvCtor };
const formatsModule = requireFromShared('ajv-formats') as { default: FormatsPlugin };

// ---------------------------------------------------------------------------------------------
// Schemas on disk
// ---------------------------------------------------------------------------------------------

export const SCHEMA_SUFFIX = '.schema.json';
export const SCHEMA_BASE = 'https://gt3.invalid/schemas/';

/** `design`, `race-result`, `team-session`, ... from schemas/*.schema.json. */
export const diskSchemaKinds = listDir('schemas')
  .filter((f) => f.endsWith(SCHEMA_SUFFIX))
  .map((f) => f.slice(0, -SCHEMA_SUFFIX.length));

export const diskSchemas = new Map<string, Schema>(
  diskSchemaKinds.map((kind) => [
    kind,
    readJsonFile('schemas', `${kind}${SCHEMA_SUFFIX}`) as Schema,
  ]),
);

function buildAjv(): AjvInstance {
  // strictRequired stays off: the replay event schema uses `if/then: { required: [...] }`
  // naming properties declared on the parent object, which strictRequired flags.
  const ajv = new ajvModule.default({ allErrors: true, strict: true, strictRequired: false });
  formatsModule.default(ajv);
  for (const schema of diskSchemas.values()) ajv.addSchema(schema);
  return ajv;
}
const ajv = buildAjv();

export function diskValidator(kind: string): AjvValidateFn {
  const fn = ajv.getSchema(`${SCHEMA_BASE}${kind}${SCHEMA_SUFFIX}`);
  if (!fn) throw new Error(`no compiled schema for ${kind}`);
  return fn;
}

export function diskErrors(kind: string, value: unknown): AjvError[] {
  const fn = diskValidator(kind);
  return fn(value) ? [] : [...(fn.errors ?? [])];
}

/** The @gt3/shared schema name (`raceResult`) for a disk kind (`race-result`). */
export function sharedNameFor(kind: string): SchemaName {
  const name = schemaNames.find((n) => schemaFiles[n] === `${kind}${SCHEMA_SUFFIX}`);
  if (!name) throw new Error(`@gt3/shared has no schema for ${kind}${SCHEMA_SUFFIX}`);
  return name;
}

export function defOf(kind: string, def: string): Schema {
  const found = (diskSchemas.get(kind)!.$defs as Record<string, Schema> | undefined)?.[def];
  if (!found) throw new Error(`${kind} has no $defs/${def}`);
  return found;
}

/** Both validators accept `doc`. */
export function expectAccepted(kind: string, doc: Json): void {
  expect(diskErrors(kind, doc), 'independent Ajv').toEqual([]);
  const result = validate[sharedNameFor(kind)](doc);
  expect(result.ok ? [] : result.errors).toEqual([]);
}

/**
 * Both validators reject `doc`, @gt3/shared names `field` (a JSON pointer) among its errors,
 * and `parse` throws.
 */
export function expectRejected(kind: string, doc: Json, field: string): void {
  expect(diskErrors(kind, doc).length, 'independent Ajv accepted it').toBeGreaterThan(0);
  const name = sharedNameFor(kind);
  const result = validate[name](doc);
  expect(result.ok, `validate.${name} accepted it`).toBe(false);
  if (!result.ok) expect(result.errors.map((e) => e.field)).toContain(field);
  expect(() => parse(name, doc)).toThrow();
}

// ---------------------------------------------------------------------------------------------
// Files under test, with the schema each must satisfy
// ---------------------------------------------------------------------------------------------

/** Schema kind for a schemas/examples file: the text before the first dot must name a schema. */
export function kindForExample(file: string): string {
  const match = /^([a-z0-9-]+)\.[^/]+\.json$/.exec(file);
  if (!match?.[1]) throw new Error(`${file}: example names look like <schema>.<label>.json`);
  const kind = match[1];
  if (!diskSchemas.has(kind)) {
    throw new Error(`${file}: unknown prefix "${kind}", no schemas/${kind}${SCHEMA_SUFFIX}`);
  }
  return kind;
}

/** A hand-scored README beside the examples (README.md or README-<topic>.md), not an example. */
export function isExampleReadme(file: string): boolean {
  return /^README(?:-[a-z0-9-]+)?.md$/.test(file);
}

export interface FileCase {
  /** Repo-relative path, for messages. */
  path: string;
  kind: string;
}

export function collectCases(): FileCase[] {
  const cases: FileCase[] = [];
  for (const file of listDir('schemas', 'examples')) {
    // Every JSON file in schemas/examples is an example; an unknown prefix fails the gate here.
    // The one other kind of file allowed is a README (README-<topic>.md) that works out the
    // examples' figures by hand, as README-analysis.md does for SPEC "Reading the models". It is
    // read by the gate tests, not validated, and anything else fails here.
    if (isExampleReadme(file)) continue;
    cases.push({ path: `schemas/examples/${file}`, kind: kindForExample(file) });
  }
  for (const file of listDir('rules')) {
    if (!file.endsWith('.json')) throw new Error(`rules/${file}: not a JSON file`);
    cases.push({ path: `rules/${file}`, kind: 'ruleset' });
  }
  for (const file of listDir('tracks')) {
    if (!file.endsWith('.json')) throw new Error(`tracks/${file}: not a JSON file`);
    cases.push({ path: `tracks/${file}`, kind: 'track' });
  }
  return cases;
}

/** Every design parameter by its path, from design.schema.json: one per leaf, the gear list as one. */
export function designParameterPaths(): string[] {
  const design = diskSchemas.get('design')!;
  const out: string[] = [];
  for (const [group, sub] of Object.entries(design.properties as Record<string, Schema>)) {
    if (sub.type !== 'object') continue; // `ruleset` is the target ruleset, not a parameter
    for (const key of Object.keys(sub.properties as object)) out.push(`${group}.${key}`);
  }
  return out.sort();
}

export type Equal<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
