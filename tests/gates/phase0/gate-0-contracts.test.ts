/**
 * Gate 0 (BUILD.md, Phase 0): every example file validates against its schema, and the
 * TypeScript types round-trip the examples.
 *
 * Written from the schema files and example files on disk. The test compiles its own Ajv 2020
 * instance from schemas/*.schema.json, picks each file's schema by its name prefix (or by its
 * directory for rules/ and tracks/), and then checks that @paddock/shared agrees: its embedded
 * schemas match the files, its validators accept every file without changing it, its typed
 * values survive a JSON round trip, and both validators reject schema-breaking mutations of
 * every file.
 */
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  parse,
  schemaFiles,
  schemaNames,
  schemas as embeddedSchemas,
  validate,
  validateAs,
  type SchemaName,
  type SchemaTypeMap,
  type SimEngine,
} from '@paddock/shared';

const repoRoot = join(import.meta.dirname, '..', '..', '..');

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
type JsonObject = { [key: string]: Json };
type Schema = { [keyword: string]: unknown };

function readJsonFile(...path: string[]): Json {
  return JSON.parse(readFileSync(join(repoRoot, ...path), 'utf8')) as Json;
}

function listDir(...dir: string[]): string[] {
  const full = join(repoRoot, ...dir);
  if (!existsSync(full)) return [];
  return readdirSync(full, { withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => e.name)
    .sort();
}

// ---------------------------------------------------------------------------------------------
// Ajv, loaded through @paddock/shared's own dependency so tests/ needs no new package. Only the
// library is shared; the instance, options, and schema documents here are independent.
// ---------------------------------------------------------------------------------------------

interface AjvError {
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

const SCHEMA_SUFFIX = '.schema.json';
/** `design`, `race-result`, `track-geometry`, ... from schemas/*.schema.json. */
const diskSchemaKinds = listDir('schemas')
  .filter((f) => f.endsWith(SCHEMA_SUFFIX))
  .map((f) => f.slice(0, -SCHEMA_SUFFIX.length));
const diskSchemas = new Map<string, Schema>(
  diskSchemaKinds.map((kind) => [
    kind,
    readJsonFile('schemas', `${kind}${SCHEMA_SUFFIX}`) as Schema,
  ]),
);
const SCHEMA_BASE = 'https://paddock.dev/schemas/';

function buildAjv(): AjvInstance {
  // strictRequired stays off: the replay event schema uses `if/then: { required: [...] }`
  // naming properties declared on the parent object, which strictRequired flags.
  const ajv = new ajvModule.default({ allErrors: true, strict: true, strictRequired: false });
  formatsModule.default(ajv);
  for (const schema of diskSchemas.values()) ajv.addSchema(schema);
  return ajv;
}
const ajv = buildAjv();

function diskValidator(kind: string): AjvValidateFn {
  const fn = ajv.getSchema(`${SCHEMA_BASE}${kind}${SCHEMA_SUFFIX}`);
  if (!fn) throw new Error(`no compiled schema for ${kind}`);
  return fn;
}

/** The @paddock/shared schema name (`raceResult`) for a disk kind (`race-result`). */
function sharedNameFor(kind: string): SchemaName {
  const name = schemaNames.find((n) => schemaFiles[n] === `${kind}${SCHEMA_SUFFIX}`);
  if (!name) throw new Error(`@paddock/shared has no schema for ${kind}${SCHEMA_SUFFIX}`);
  return name;
}

// ---------------------------------------------------------------------------------------------
// Files under test, with the schema each must satisfy
// ---------------------------------------------------------------------------------------------

/** Schema kind for a schemas/examples file: the text before the first dot must name a schema. */
function kindForExample(file: string): string {
  const match = /^([a-z0-9-]+)\.[^/]+\.json$/.exec(file);
  if (!match?.[1]) throw new Error(`${file}: example names look like <schema>.<label>.json`);
  const kind = match[1];
  if (!diskSchemas.has(kind)) {
    throw new Error(`${file}: unknown prefix "${kind}", no schemas/${kind}${SCHEMA_SUFFIX}`);
  }
  return kind;
}

interface FileCase {
  /** Repo-relative path, for messages. */
  path: string;
  kind: string;
}

function collectCases(): FileCase[] {
  const cases: FileCase[] = [];
  for (const file of listDir('schemas', 'examples')) {
    // Every file in schemas/examples is an example; an unknown prefix fails the gate here.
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

const cases = collectCases();
const load = (c: FileCase): Json => readJsonFile(...c.path.split('/'));

// ---------------------------------------------------------------------------------------------
// Mutation sites: walk an instance alongside its schema and record where a change must break it
// ---------------------------------------------------------------------------------------------

type Site =
  | { kind: 'required'; path: (string | number)[]; key: string }
  | { kind: 'unknown'; path: (string | number)[] }
  | { kind: 'enum'; path: (string | number)[]; bad: Json }
  | { kind: 'type'; path: (string | number)[] }
  | { kind: 'range'; path: (string | number)[]; bad: number };

function resolvePointer(doc: Schema, pointer: string): Schema {
  let node: unknown = doc;
  for (const raw of pointer.split('/').filter(Boolean)) {
    const seg = raw.replace(/~1/g, '/').replace(/~0/g, '~');
    node = (node as Record<string, unknown>)[seg];
    if (node === undefined) throw new Error(`bad $ref pointer ${pointer}`);
  }
  return node as Schema;
}

/** Follows `$ref`s (local or to another schema file) until a schema without one is reached. */
function deref(schema: Schema, docKind: string): { schema: Schema; docKind: string } {
  let current = schema;
  let kind = docKind;
  for (let i = 0; i < 20 && typeof current.$ref === 'string'; i++) {
    const [file, pointer = ''] = current.$ref.split('#');
    if (file) {
      const nextKind = file.replace(/\.schema\.json$/, '');
      const doc = diskSchemas.get(nextKind);
      if (!doc) throw new Error(`$ref to unknown schema file ${file}`);
      kind = nextKind;
      current = resolvePointer(doc, pointer);
    } else {
      current = resolvePointer(diskSchemas.get(kind)!, pointer);
    }
  }
  return { schema: current, docKind: kind };
}

function badEnumValue(schema: Schema): Json | undefined {
  if ('const' in schema) {
    const c = schema.const;
    if (typeof c === 'string') return `${c}-not-allowed`;
    if (typeof c === 'boolean') return !c;
    if (typeof c === 'number') return c + 1;
  }
  if (Array.isArray(schema.enum)) return '__not_in_enum__';
  return undefined;
}

function collectSites(
  value: Json,
  rawSchema: Schema,
  docKind: string,
  path: (string | number)[],
  out: Site[],
): void {
  const { schema, docKind: kind } = deref(rawSchema, docKind);
  const bad = badEnumValue(schema);
  if (bad !== undefined && path.length > 0) out.push({ kind: 'enum', path, bad });
  const types = Array.isArray(schema.type) ? schema.type : [schema.type];
  if (
    typeof value === 'number' &&
    path.length > 0 &&
    (types.includes('number') || types.includes('integer'))
  ) {
    out.push({ kind: 'type', path });
    if (typeof schema.maximum === 'number')
      out.push({ kind: 'range', path, bad: schema.maximum + 1 });
    else if (typeof schema.minimum === 'number')
      out.push({ kind: 'range', path, bad: schema.minimum - 1 });
  }
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const props = (schema.properties ?? {}) as Record<string, Schema>;
    if (Array.isArray(schema.required)) {
      for (const key of schema.required as string[]) {
        if (key in value) out.push({ kind: 'required', path, key });
      }
    }
    if (schema.additionalProperties === false) out.push({ kind: 'unknown', path });
    for (const [key, child] of Object.entries(value)) {
      const sub = props[key];
      if (sub) collectSites(child, sub, kind, [...path, key], out);
    }
  } else if (Array.isArray(value) && value.length > 0) {
    // Arrays: look at the first element only (replay frames are long integer arrays).
    const prefix = schema.prefixItems as Schema[] | undefined;
    const sub = prefix?.[0] ?? (schema.items as Schema | undefined);
    if (sub && typeof sub === 'object') collectSites(value[0]!, sub, kind, [...path, 0], out);
  }
}

function pointer(path: (string | number)[]): string {
  return path.map((s) => `/${String(s).replace(/~/g, '~0').replace(/\//g, '~1')}`).join('');
}

function getAt(root: Json, path: (string | number)[]): Json {
  let node: Json = root;
  for (const seg of path) node = (node as Record<string | number, Json>)[seg]!;
  return node;
}

function setAt(root: Json, path: (string | number)[], value: Json): void {
  const parent = getAt(root, path.slice(0, -1)) as Record<string | number, Json>;
  parent[path[path.length - 1]!] = value;
}

interface Mutation {
  label: string;
  /** JSON pointer the validator should blame. */
  field: string;
  apply(doc: Json): void;
}

function mutationsFor(c: FileCase): Mutation[] {
  const sites: Site[] = [];
  collectSites(load(c), diskSchemas.get(c.kind)!, c.kind, [], sites);
  const pick = <K extends Site['kind']>(kind: K, choose: 'first' | 'deepest') => {
    const found = sites.filter((s): s is Extract<Site, { kind: K }> => s.kind === kind);
    if (found.length === 0) return undefined;
    return choose === 'first'
      ? found[0]
      : found.reduce((a, b) => (b.path.length > a.path.length ? b : a));
  };

  const out: Mutation[] = [];
  const rootRequired = sites.find((s) => s.kind === 'required' && s.path.length === 0);
  if (rootRequired?.kind === 'required') {
    out.push({
      label: `delete required root field "${rootRequired.key}"`,
      field: pointer([rootRequired.key]),
      apply: (doc) => delete (doc as JsonObject)[rootRequired.key],
    });
  }
  const deepRequired = pick('required', 'deepest');
  if (deepRequired && deepRequired.path.length > 0) {
    out.push({
      label: `delete nested required field ${pointer([...deepRequired.path, deepRequired.key])}`,
      field: pointer([...deepRequired.path, deepRequired.key]),
      apply: (doc) => delete (getAt(doc, deepRequired.path) as JsonObject)[deepRequired.key],
    });
  }
  for (const unknown of [pick('unknown', 'first'), pick('unknown', 'deepest')]) {
    if (!unknown) continue;
    const field = pointer([...unknown.path, 'zz_gate0_unknown']);
    if (out.some((m) => m.label === `add unknown field ${field}`)) continue;
    out.push({
      label: `add unknown field ${field}`,
      field,
      apply: (doc) => ((getAt(doc, unknown.path) as JsonObject).zz_gate0_unknown = 1),
    });
  }
  for (const site of [pick('enum', 'first'), pick('enum', 'deepest')]) {
    if (!site) continue;
    const field = pointer(site.path);
    const label = `break enum/const at ${field}`;
    if (out.some((m) => m.label === label)) continue;
    out.push({ label, field, apply: (doc) => setAt(doc, site.path, site.bad) });
  }
  const typeSite = pick('type', 'deepest');
  if (typeSite) {
    out.push({
      label: `numeric string at ${pointer(typeSite.path)} (no type coercion)`,
      field: pointer(typeSite.path),
      apply: (doc) => {
        const n = getAt(doc, typeSite.path);
        if (typeof n !== 'number')
          throw new Error(`expected a number at ${pointer(typeSite.path)}`);
        setAt(doc, typeSite.path, String(n));
      },
    });
  }
  const rangeSite = pick('range', 'first');
  if (rangeSite) {
    out.push({
      label: `out of range ${rangeSite.bad} at ${pointer(rangeSite.path)}`,
      field: pointer(rangeSite.path),
      apply: (doc) => setAt(doc, rangeSite.path, rangeSite.bad),
    });
  }
  return out;
}

function diskErrors(kind: string, value: unknown): AjvError[] {
  const fn = diskValidator(kind);
  return fn(value) ? [] : [...(fn.errors ?? [])];
}

// ---------------------------------------------------------------------------------------------
// Type-level agreement between the generated TS types and the schema files (checked by
// `pnpm typecheck`, which covers tests/). The key lists below are compared against the schema
// files at runtime, so a drift on either side fails.
// ---------------------------------------------------------------------------------------------

const topLevelKeys = {
  design: {
    required: ['ruleset', 'chassis', 'powertrain', 'aero', 'tires', 'brakes'],
    optional: ['cosmetic'],
  },
  entry: {
    required: [
      'format',
      'id',
      'name',
      'kind',
      'agent',
      'mode',
      'design',
      'notes',
      'ruleset',
      'sim_version',
      'created_at',
      'submitted_at',
      'build_history',
    ],
    optional: ['baseline', 'session_id', 'test_runs_used', 'test_budget'],
  },
  raceResult: {
    required: [
      'sim_version',
      'ruleset',
      'track_id',
      'seed',
      'laps',
      'contact',
      'grid',
      'classification',
      'incidents',
      'replay_hash',
      'result_hash',
    ],
    optional: ['fastest_lap'],
  },
  replay: {
    required: [
      'format',
      'kind',
      'sim_version',
      'ruleset',
      'seed',
      'laps',
      'track',
      'dt_s',
      'frame_count',
      'channels',
      'cars',
      'frames',
      'events',
      'hash',
    ],
    optional: [],
  },
  ruleset: {
    required: [
      'id',
      'version',
      'name',
      'budget_cap',
      'min_mass_kg',
      'limits',
      'costs',
      'components',
    ],
    optional: ['description'],
  },
  telemetry: {
    required: [
      'sim_version',
      'ruleset',
      'track_id',
      'seed',
      'laps_requested',
      'laps_completed',
      'status',
      'total_time_s',
      'laps',
      'top_speed_kph',
      'peak',
      'tire_wear',
      'corners',
      'incidents',
      'replay_hash',
    ],
    optional: ['penalty_s', 'best_lap_s', 'theoretical_lap_s', 'reference', 'trace'],
  },
  trackGeometry: {
    required: [
      'track_id',
      'name',
      'kind',
      'length_m',
      'width_m',
      'ds_m',
      'centerline',
      'left_edge',
      'right_edge',
      'curvature',
      'sector_starts_m',
      'corners',
      'start',
      'bounds',
    ],
    optional: [],
  },
  track: {
    required: ['id', 'name', 'kind', 'width_m', 'control_points'],
    optional: ['description', 'default_laps', 'generator'],
  },
  validationResult: {
    required: ['valid', 'errors', 'cost'],
    optional: ['mass_kg', 'min_mass_kg', 'derived'],
  },
} as const satisfies Record<
  SchemaName,
  { required: readonly string[]; optional: readonly string[] }
>;

type Equal<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
type RequiredKeys<T> = { [K in keyof T]-?: object extends Pick<T, K> ? never : K }[keyof T];
type OptionalKeys<T> = Exclude<keyof T, RequiredKeys<T>>;
type KeysAgree<K extends SchemaName> = [
  Equal<RequiredKeys<SchemaTypeMap[K]>, (typeof topLevelKeys)[K]['required'][number]>,
  Equal<OptionalKeys<SchemaTypeMap[K]>, (typeof topLevelKeys)[K]['optional'][number]>,
];
// Fails to compile if any generated type's required or optional top-level keys differ.
const typeKeysAgree: { [K in SchemaName]: KeysAgree<K> } = {
  design: [true, true],
  entry: [true, true],
  raceResult: [true, true],
  replay: [true, true],
  ruleset: [true, true],
  telemetry: [true, true],
  trackGeometry: [true, true],
  track: [true, true],
  validationResult: [true, true],
};

// SIM_API.md: SimEngine wraps the seven exports plus run_scripted, as camelCase methods.
const simEngineMethods: Equal<
  keyof SimEngine,
  | 'version'
  | 'validateDesign'
  | 'trackGeometry'
  | 'generateTrack'
  | 'theoreticalLap'
  | 'runTimeTrial'
  | 'runRace'
  | 'runScripted'
> = true;

// ---------------------------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------------------------

describe('gate 0: schema files', () => {
  it('finds the schemas the spec requires', () => {
    // BUILD.md: Design, Ruleset, Track, Telemetry, Replay, Entry, RaceResult.
    for (const kind of [
      'design',
      'ruleset',
      'track',
      'telemetry',
      'replay',
      'entry',
      'race-result',
    ]) {
      expect(diskSchemaKinds).toContain(kind);
    }
  });

  it('every schema compiles under Ajv 2020 strict mode with a matching $id', () => {
    for (const [kind, schema] of diskSchemas) {
      expect(schema.$schema).toBe('https://json-schema.org/draft/2020-12/schema');
      expect(schema.$id).toBe(`${SCHEMA_BASE}${kind}${SCHEMA_SUFFIX}`);
      expect(typeof diskValidator(kind)).toBe('function');
    }
  });

  it('@paddock/shared embeds exactly the schema files on disk', () => {
    expect(schemaNames.map((n) => schemaFiles[n]).sort()).toEqual(
      diskSchemaKinds.map((k) => `${k}${SCHEMA_SUFFIX}`).sort(),
    );
    for (const kind of diskSchemaKinds) {
      expect(embeddedSchemas[sharedNameFor(kind)], `${kind}${SCHEMA_SUFFIX}`).toEqual(
        diskSchemas.get(kind),
      );
      expect(typeof validate[sharedNameFor(kind)], `validate.${sharedNameFor(kind)}`).toBe(
        'function',
      );
    }
  });

  it('top-level keys of every schema match the generated TS types', () => {
    expect(
      Object.values(typeKeysAgree)
        .flat()
        .every((v) => v),
    ).toBe(true);
    expect(simEngineMethods).toBe(true);
    for (const kind of diskSchemaKinds) {
      const schema = diskSchemas.get(kind)!;
      const expected = topLevelKeys[sharedNameFor(kind)];
      const required = [...((schema.required as string[] | undefined) ?? [])].sort();
      const optional = Object.keys(schema.properties as object)
        .filter((k) => !required.includes(k))
        .sort();
      expect(required, `${kind} required`).toEqual([...expected.required].sort());
      expect(optional, `${kind} optional`).toEqual([...expected.optional].sort());
      expect(schema.additionalProperties, `${kind} closed at the root`).toBe(false);
    }
  });
});

describe('gate 0: example coverage', () => {
  it('the prefix rule rejects names that do not match a schema', () => {
    expect(kindForExample('track-geometry.example.json')).toBe('track-geometry');
    expect(kindForExample('track.generated.json')).toBe('track');
    expect(() => kindForExample('widget.example.json')).toThrow(/unknown prefix/);
    expect(() => kindForExample('designs.example.json')).toThrow(/unknown prefix/);
    expect(() => kindForExample('design.json')).toThrow(/<schema>.<label>.json/);
    expect(() => kindForExample('README.md')).toThrow();
  });

  it('every schema has at least one example or data file', () => {
    const covered = new Set(cases.map((c) => c.kind));
    const missing = diskSchemaKinds.filter((k) => !covered.has(k));
    expect(missing).toEqual([]);
  });

  it('rules/formula-a-v1.json exists (SPEC.md: v1 ships one ruleset)', () => {
    expect(cases.map((c) => c.path)).toContain('rules/formula-a-v1.json');
  });
});

describe.each(cases.map((c) => [c.path, c] as const))('gate 0: %s', (_path, c) => {
  const name = sharedNameFor(c.kind);

  it(`validates against ${c.kind}${SCHEMA_SUFFIX} (independent Ajv 2020)`, () => {
    expect(diskErrors(c.kind, load(c))).toEqual([]);
  });

  it(`validates with @paddock/shared validate.${name} and is not modified by it`, () => {
    const value = load(c);
    const result = validate[name](value);
    expect(result.ok ? [] : result.errors).toEqual([]);
    expect(value).toEqual(load(c));
  });

  it('round-trips through the TS type unchanged', () => {
    const original = load(c);
    const typed: SchemaTypeMap[typeof name] = parse(name, structuredClone(original));
    const text = JSON.stringify(typed);
    const back = JSON.parse(text) as Json;
    expect(back).toEqual(original);
    expect(validateAs(name, back).ok).toBe(true);
    expect(diskErrors(c.kind, back)).toEqual([]);
    // Serializing the round-tripped value again is byte-stable.
    expect(JSON.stringify(parse(name, back))).toBe(text);
  });

  const mutations = mutationsFor(c);

  it('has schema-breaking mutations to try (required field and unknown field at least)', () => {
    const labels = mutations.map((m) => m.label);
    expect(labels.some((l) => l.startsWith('delete required root field'))).toBe(true);
    expect(labels.some((l) => l.startsWith('add unknown field /zz_gate0_unknown'))).toBe(true);
    expect(mutations.length).toBeGreaterThanOrEqual(3);
  });

  it.each(mutations.map((m) => [m.label, m] as const))('rejects mutation: %s', (_label, m) => {
    const doc = structuredClone(load(c));
    m.apply(doc);
    expect(doc).not.toEqual(load(c));

    const independent = diskErrors(c.kind, doc);
    expect(independent.length, 'independent Ajv accepted the mutated document').toBeGreaterThan(0);

    const shared = validate[name](doc);
    expect(shared.ok, `validate.${name} accepted the mutated document`).toBe(false);
    if (!shared.ok) {
      // SPEC.md: readable errors that name the field.
      expect(shared.errors.map((e) => e.field)).toContain(m.field);
      expect(shared.errors.find((e) => e.field === m.field)?.message).toContain(m.field);
    }
    expect(() => parse(name, doc)).toThrow();
  });
});
