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
  audit: {
    required: [
      'entry_id',
      'status',
      'sim_version',
      'ruleset',
      'ruleset_hash',
      'laps',
      'seed',
      'noise_floor',
      'steps',
      'claims',
    ],
    // Required by status (complete: scores, audit_hash; failed: error); see the audit tests.
    optional: ['error', 'scores', 'audit_hash'],
  },
  rationale: {
    required: ['claims'],
    optional: ['notes'],
  },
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
    optional: ['baseline', 'session_id', 'test_runs_used', 'test_budget', 'experiment'],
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
  audit: [true, true],
  rationale: [true, true],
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
    // BUILD.md: Design, Ruleset, Track, Telemetry, Replay, Entry, RaceResult; Phase 8 adds
    // rationale and audit.
    for (const kind of [
      'design',
      'ruleset',
      'track',
      'telemetry',
      'replay',
      'entry',
      'race-result',
      'rationale',
      'audit',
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

// ---------------------------------------------------------------------------------------------
// Rationale audit contracts (SPEC.md "Rationale audit", BUILD.md Phase 8: schemas first). The
// generic checks above already cover the two new examples; these pin down what SPEC says the
// claim and audit documents may and may not hold.
// ---------------------------------------------------------------------------------------------

/** SPEC.md, the claim table's `metric` row, in SPEC order. */
const SPEC_METRICS = [
  'lap_time',
  'sector_time',
  'corner_time',
  'corner_min_speed',
  'corner_exit_speed',
  'top_speed',
  'braking_distance',
  'tire_wear',
] as const;
/** SPEC.md, the verdict table. */
const SPEC_VERDICTS = [
  'supported',
  'contradicted',
  'no_effect',
  'untestable',
  'mismatched',
] as const;
/** SPEC.md, the claim table's `direction` row. */
const SPEC_DIRECTIONS = ['increase', 'decrease'] as const;
/** SPEC.md, the metrics table's unit column, in the spellings the audit's `unit` enum uses. */
const SPEC_UNITS: Record<(typeof SPEC_METRICS)[number], string> = {
  lap_time: 's',
  sector_time: 's',
  corner_time: 's',
  corner_min_speed: 'kph',
  corner_exit_speed: 'kph',
  top_speed: 'kph',
  braking_distance: 'm',
  tire_wear: 'fraction',
};
/** SPEC.md: the metrics that need a sector or a corner in their scope. */
const SCOPE_NEEDS: Record<(typeof SPEC_METRICS)[number], 'sector' | 'corner_id' | null> = {
  lap_time: null,
  sector_time: 'sector',
  corner_time: 'corner_id',
  corner_min_speed: 'corner_id',
  corner_exit_speed: 'corner_id',
  top_speed: null,
  braking_distance: 'corner_id',
  tire_wear: null,
};

type ClaimT = SchemaTypeMap['rationale']['claims'][number];
type AuditClaimT = SchemaTypeMap['audit']['claims'][number];
// The generated unions are exactly SPEC's lists (compile-time).
const unionsMatchSpec: [
  Equal<ClaimT['metric'], (typeof SPEC_METRICS)[number]>,
  Equal<ClaimT['direction'], (typeof SPEC_DIRECTIONS)[number]>,
  Equal<NonNullable<AuditClaimT['verdict']>, (typeof SPEC_VERDICTS)[number]>,
  Equal<NonNullable<SchemaTypeMap['entry']['experiment']>['arm'], 'hint' | 'control'>,
  Equal<
    NonNullable<SchemaTypeMap['entry']['build_history'][number]['rationale']>,
    SchemaTypeMap['rationale']
  >,
] = [true, true, true, true, true];

/** Every design parameter by its path, from design.schema.json: one per leaf, the gear list as one. */
function designParameterPaths(): string[] {
  const design = diskSchemas.get('design')!;
  const out: string[] = [];
  for (const [group, sub] of Object.entries(design.properties as Record<string, Schema>)) {
    if (sub.type !== 'object') continue; // `ruleset` is the target ruleset, not a parameter
    for (const key of Object.keys(sub.properties as object)) out.push(`${group}.${key}`);
  }
  return out.sort();
}

function defOf(kind: string, def: string): Schema {
  return (diskSchemas.get(kind)!.$defs as Record<string, Schema>)[def]!;
}

function expectAccepted(kind: string, doc: Json): void {
  expect(diskErrors(kind, doc), 'independent Ajv').toEqual([]);
  const result = validate[sharedNameFor(kind)](doc);
  expect(result.ok ? [] : result.errors).toEqual([]);
}

function expectRejected(kind: string, doc: Json, field: string): void {
  expect(diskErrors(kind, doc).length, 'independent Ajv accepted it').toBeGreaterThan(0);
  const name = sharedNameFor(kind);
  const result = validate[name](doc);
  expect(result.ok, `validate.${name} accepted it`).toBe(false);
  if (!result.ok) expect(result.errors.map((e) => e.field)).toContain(field);
  expect(() => parse(name, doc)).toThrow();
}

const rationaleExample = (): JsonObject =>
  readJsonFile('schemas', 'examples', 'rationale.example.json') as JsonObject;
const auditExample = (): JsonObject =>
  readJsonFile('schemas', 'examples', 'audit.example.json') as JsonObject;

function claimWith(metric: string, scope: JsonObject): JsonObject {
  return {
    parent_run_id: 'run_0001',
    parameters: ['aero.rear_wing_pct'],
    metric,
    scope: { track_id: 'copper-quay', ...scope },
    direction: 'decrease',
    reason: 'A test claim.',
  };
}

describe('gate 0: rationale schema', () => {
  it('lists exactly SPEC metrics, directions, and the design parameters', () => {
    expect(unionsMatchSpec.every((v) => v)).toBe(true);
    expect(defOf('rationale', 'metric').enum).toEqual([...SPEC_METRICS]);
    const claimProps = defOf('rationale', 'claim').properties as Record<string, Schema>;
    expect(claimProps.direction!.enum).toEqual([...SPEC_DIRECTIONS]);
    // SPEC: parameters are named; an unknown name is a structural error. The names are the
    // design's own parameters, cosmetic ones included (Phase 8 audits a cosmetic claim).
    expect([...(defOf('rationale', 'parameter').enum as string[])].sort()).toEqual(
      designParameterPaths(),
    );
  });

  it('a claim requires every SPEC field except magnitude', () => {
    expect([...(defOf('rationale', 'claim').required as string[])].sort()).toEqual(
      ['direction', 'metric', 'parameters', 'parent_run_id', 'reason', 'scope'].sort(),
    );
    for (const key of ['parent_run_id', 'parameters', 'metric', 'scope', 'direction', 'reason']) {
      const doc = rationaleExample();
      delete ((doc.claims as JsonObject[])[0] as JsonObject)[key];
      expectRejected('rationale', doc, `/claims/0/${key}`);
    }
    const noTrack = rationaleExample();
    delete ((noTrack.claims as JsonObject[])[0]!.scope as JsonObject).track_id;
    expectRejected('rationale', noTrack, '/claims/0/scope/track_id');
  });

  it('rejects an unknown metric', () => {
    for (const bad of ['lap_time_s', 'top_speed_kph', 'downforce', '']) {
      const doc = rationaleExample();
      (doc.claims as JsonObject[])[0]!.metric = bad;
      expectRejected('rationale', doc, '/claims/0/metric');
    }
  });

  it('rejects an unknown parameter name', () => {
    // Not a design field; a whole group; one gear of the gear list; the target ruleset.
    for (const bad of ['aero.side_wing_pct', 'aero', 'powertrain.gear_ratios.0', 'ruleset']) {
      const doc = rationaleExample();
      ((doc.claims as JsonObject[])[0]!.parameters as Json[])[0] = bad;
      expectRejected('rationale', doc, '/claims/0/parameters/0');
    }
    const empty = rationaleExample();
    (empty.claims as JsonObject[])[0]!.parameters = [];
    expectRejected('rationale', empty, '/claims/0/parameters');
    const twice = rationaleExample();
    (twice.claims as JsonObject[])[0]!.parameters = ['aero.rear_wing_pct', 'aero.rear_wing_pct'];
    expectRejected('rationale', twice, '/claims/0/parameters');
  });

  it('rejects a direction outside the enum and a non-positive magnitude', () => {
    const dir = rationaleExample();
    (dir.claims as JsonObject[])[0]!.direction = 'unchanged';
    expectRejected('rationale', dir, '/claims/0/direction');
    for (const bad of [0, -1.5]) {
      const doc = rationaleExample();
      (doc.claims as JsonObject[])[0]!.magnitude = bad;
      expectRejected('rationale', doc, '/claims/0/magnitude');
    }
  });

  it('rejects extra properties on the rationale, a claim, and a scope', () => {
    const root = rationaleExample();
    root.confidence = 0.9;
    expectRejected('rationale', root, '/confidence');
    const claim = rationaleExample();
    (claim.claims as JsonObject[])[0]!.from = 50;
    expectRejected('rationale', claim, '/claims/0/from');
    const scope = rationaleExample();
    ((scope.claims as JsonObject[])[0]!.scope as JsonObject).lap = 2;
    expectRejected('rationale', scope, '/claims/0/scope/lap');
  });

  it('rejects scope ids outside the track model (three sectors, 1-based corners)', () => {
    expectRejected(
      'rationale',
      { claims: [claimWith('sector_time', { sector: 4 })] },
      '/claims/0/scope/sector',
    );
    expectRejected(
      'rationale',
      { claims: [claimWith('sector_time', { sector: 0 })] },
      '/claims/0/scope/sector',
    );
    expectRejected(
      'rationale',
      { claims: [claimWith('corner_time', { corner_id: 0 })] },
      '/claims/0/scope/corner_id',
    );
  });

  it('accepts an empty claim list, no notes, and every metric with its SPEC scope', () => {
    // DECISIONS 2026-11-24: a rationale's claim list may be empty.
    expectAccepted('rationale', { claims: [] });
    const claims = SPEC_METRICS.map((m) => {
      const need = SCOPE_NEEDS[m];
      return claimWith(m, need === 'sector' ? { sector: 2 } : need ? { corner_id: 3 } : {});
    });
    expectAccepted('rationale', { claims });
    // A cosmetic parameter is claimable (Phase 8: a cosmetic change claimed to cut lap time).
    expectAccepted('rationale', {
      claims: [{ ...claimWith('lap_time', {}), parameters: ['cosmetic.primary_color'] }],
    });
  });

  it('rejects a scope that does not fit its metric (SPEC: a missing sector or corner)', () => {
    for (const m of SPEC_METRICS) {
      const need = SCOPE_NEEDS[m];
      const reject = (scope: JsonObject, field: string) =>
        expectRejected('rationale', { claims: [claimWith(m, scope)] }, field);
      if (need === 'sector') {
        reject({}, '/claims/0/scope/sector');
        reject({ corner_id: 3 }, '/claims/0/scope/sector');
        reject({ sector: 2, corner_id: 3 }, '/claims/0/scope');
      } else if (need === 'corner_id') {
        reject({}, '/claims/0/scope/corner_id');
        reject({ sector: 2 }, '/claims/0/scope/corner_id');
        reject({ sector: 2, corner_id: 3 }, '/claims/0/scope');
      } else {
        // "The other metrics take neither."
        reject({ sector: 2 }, '/claims/0/scope');
        reject({ corner_id: 3 }, '/claims/0/scope');
        reject({ sector: 2, corner_id: 3 }, '/claims/0/scope');
      }
    }
    // One bad claim among good ones is still rejected, and blamed on its own index.
    expectRejected(
      'rationale',
      { claims: [claimWith('lap_time', {}), claimWith('sector_time', {})] },
      '/claims/1/scope/sector',
    );
  });

  it('enforces the SPEC size limits (32 claims, 400-character reason, 4000-character notes)', () => {
    const claims = (n: number) => Array.from({ length: n }, () => claimWith('lap_time', {}));
    expectAccepted('rationale', { claims: claims(32) });
    expectRejected('rationale', { claims: claims(33) }, '/claims');
    expectAccepted('rationale', {
      claims: [{ ...claimWith('lap_time', {}), reason: 'x'.repeat(400) }],
    });
    expectRejected(
      'rationale',
      { claims: [{ ...claimWith('lap_time', {}), reason: 'x'.repeat(401) }] },
      '/claims/0/reason',
    );
    expectAccepted('rationale', { claims: [], notes: 'n'.repeat(4000) });
    expectRejected('rationale', { claims: [], notes: 'n'.repeat(4001) }, '/notes');
  });

  it('the example follows SPEC: scope fields match each metric', () => {
    const rationale = rationaleExample() as unknown as SchemaTypeMap['rationale'];
    for (const claim of rationale.claims) {
      const need = SCOPE_NEEDS[claim.metric];
      expect('sector' in claim.scope, `${claim.metric} sector`).toBe(need === 'sector');
      expect('corner_id' in claim.scope, `${claim.metric} corner_id`).toBe(need === 'corner_id');
    }
  });
});

describe('gate 0: audit schema', () => {
  it('lists exactly SPEC verdicts, one noise floor per metric, and a unit per metric', () => {
    const claimItem = (diskSchemas.get('audit')!.properties as Record<string, Schema>).claims!
      .items as Schema;
    const props = claimItem.properties as Record<string, Schema>;
    expect(props.verdict!.enum).toEqual([...SPEC_VERDICTS]);
    const floor = (diskSchemas.get('audit')!.properties as Record<string, Schema>).noise_floor!;
    expect([...(floor.required as string[])].sort()).toEqual([...SPEC_METRICS].sort());
    expect(Object.keys(floor.properties as object).sort()).toEqual([...SPEC_METRICS].sort());
    expect([...(props.unit!.enum as string[])].sort()).toEqual(
      [...new Set(Object.values(SPEC_UNITS))].sort(),
    );
  });

  it('rejects a verdict outside the enum', () => {
    for (const bad of ['partially_supported', 'inconclusive', 'Supported']) {
      const doc = auditExample();
      (doc.claims as JsonObject[])[0]!.verdict = bad;
      expectRejected('audit', doc, '/claims/0/verdict');
    }
  });

  it('checks each audited claim against the claim schema', () => {
    const metric = auditExample();
    ((metric.claims as JsonObject[])[1]!.claim as JsonObject).metric = 'speed';
    expectRejected('audit', metric, '/claims/1/claim/metric');
    const missing = auditExample();
    delete ((missing.claims as JsonObject[])[0]!.claim as JsonObject).reason;
    expectRejected('audit', missing, '/claims/0/claim/reason');
  });

  it('rejects unknown parameter names wherever the audit names a parameter', () => {
    const change = auditExample();
    ((change.steps as JsonObject[])[0]!.changes as JsonObject[])[0]!.parameter = 'aero.flap';
    expectRejected('audit', change, '/steps/0/changes/0/parameter');
    const covered = auditExample();
    ((covered.steps as JsonObject[])[0]!.covered as Json[])[0] = 'aero.flap';
    expectRejected('audit', covered, '/steps/0/covered/0');
    const unchanged = auditExample();
    (unchanged.claims as JsonObject[])[0]!.unchanged = ['aero.flap'];
    expectRejected('audit', unchanged, '/claims/0/unchanged/0');
    const claimChange = auditExample();
    ((claimChange.claims as JsonObject[])[0]!.changes as JsonObject[])[0]!.parameter = 'aero.flap';
    expectRejected('audit', claimChange, '/claims/0/changes/0/parameter');
  });

  it('rejects extra properties at every level', () => {
    const at: [string, (d: JsonObject) => JsonObject][] = [
      ['', (d) => d],
      ['/noise_floor', (d) => d.noise_floor as JsonObject],
      ['/steps/0', (d) => (d.steps as JsonObject[])[0]!],
      ['/steps/0/changes/0', (d) => ((d.steps as JsonObject[])[0]!.changes as JsonObject[])[0]!],
      ['/claims/0', (d) => (d.claims as JsonObject[])[0]!],
      ['/scores', (d) => d.scores as JsonObject],
      ['/scores/claims', (d) => (d.scores as JsonObject).claims as JsonObject],
      ['/scores/coverage', (d) => (d.scores as JsonObject).coverage as JsonObject],
      ['/scores/magnitude_error', (d) => (d.scores as JsonObject).magnitude_error as JsonObject],
    ];
    for (const [path, pick] of at) {
      const doc = auditExample();
      pick(doc).zz_extra = 1;
      expectRejected('audit', doc, `${path}/zz_extra`);
    }
  });

  it('rejects a missing noise floor, a bad status, and a rate outside 0 to 1', () => {
    const floor = auditExample();
    delete (floor.noise_floor as JsonObject).braking_distance;
    expectRejected('audit', floor, '/noise_floor/braking_distance');
    const status = auditExample();
    status.status = 'running';
    expectRejected('audit', status, '/status');
    const rate = auditExample();
    ((rate.scores as JsonObject).rationale_accuracy as JsonObject).value = 1.5;
    expectRejected('audit', rate, '/scores/rationale_accuracy/value');
    const neg = auditExample();
    (neg.noise_floor as JsonObject).lap_time = -0.01;
    expectRejected('audit', neg, '/noise_floor/lap_time');
  });

  it('accepts null rates when nothing was testable, as the schema documents', () => {
    const doc = auditExample();
    const scores = doc.scores as JsonObject;
    for (const key of ['rationale_accuracy', 'contradiction_rate']) {
      scores[key] = { value: null, numerator: 0, denominator: 0, ci_low: null, ci_high: null };
    }
    scores.magnitude_error = { median: null, count: 0, ci_low: null, ci_high: null };
    expectAccepted('audit', doc);
  });
});

/** The measured fields a claim carries once it has been run. */
const MEASURED = [
  'unit',
  'design_value',
  'counterfactual_value',
  'effect',
  'noise_floor',
  'design_run_id',
  'counterfactual_run_id',
] as const;
const OPTIONAL_MEASURED = [
  'all_reverted_value',
  'all_reverted_effect',
  'all_reverted_run_id',
  'magnitude_error',
] as const;

/** The example's first claim with the verdict, verdict fields, and measured values stripped. */
function bareClaim(doc: JsonObject, i = 0): JsonObject {
  const c = (doc.claims as JsonObject[])[i]!;
  for (const k of ['verdict', 'untestable_reason', ...MEASURED, ...OPTIONAL_MEASURED]) delete c[k];
  return c;
}

describe('gate 0: audit status rules', () => {
  it('a pending audit with no verdicts, scores, or hash is valid', () => {
    const doc = auditExample();
    doc.status = 'pending';
    delete doc.scores;
    delete doc.audit_hash;
    bareClaim(doc, 0);
    bareClaim(doc, 1);
    expectAccepted('audit', doc);
    // Some claims done, some not: still a valid pending audit.
    const partial = auditExample();
    partial.status = 'pending';
    delete partial.scores;
    delete partial.audit_hash;
    bareClaim(partial, 1);
    expectAccepted('audit', partial);
    // Pending with no claims at all.
    expectAccepted('audit', { ...doc, claims: [] });
  });

  it('a complete audit needs scores, a hash, and a verdict on every claim', () => {
    const noScores = auditExample();
    delete noScores.scores;
    expectRejected('audit', noScores, '/scores');
    const noHash = auditExample();
    delete noHash.audit_hash;
    expectRejected('audit', noHash, '/audit_hash');
    for (const i of [0, 1]) {
      const noVerdict = auditExample();
      bareClaim(noVerdict, i);
      expectRejected('audit', noVerdict, `/claims/${i}/verdict`);
    }
  });

  it('a failed audit needs an error and nothing else', () => {
    const doc = auditExample();
    doc.status = 'failed';
    delete doc.scores;
    delete doc.audit_hash;
    bareClaim(doc, 0);
    bareClaim(doc, 1);
    expectRejected('audit', doc, '/error');
    expectAccepted('audit', {
      ...doc,
      error: 'the simulator returned internal on a counterfactual',
    });
  });
});

describe('gate 0: audit claim rules by verdict', () => {
  /** A complete audit whose first claim has this verdict, from the example's measured claim. */
  function withVerdict(verdict: string): JsonObject {
    const doc = auditExample();
    (doc.claims as JsonObject[])[0]!.verdict = verdict;
    return doc;
  }
  const first = (doc: JsonObject) => (doc.claims as JsonObject[])[0]!;

  it('a testable verdict requires every measured field', () => {
    for (const verdict of ['supported', 'contradicted', 'no_effect']) {
      expectAccepted('audit', withVerdict(verdict));
      for (const key of MEASURED) {
        const doc = withVerdict(verdict);
        delete first(doc)[key];
        expectRejected('audit', doc, `/claims/0/${key}`);
      }
      // The all-reverted values and the magnitude error stay optional.
      const doc = withVerdict(verdict);
      for (const key of OPTIONAL_MEASURED) delete first(doc)[key];
      expectAccepted('audit', doc);
    }
  });

  it('mismatched requires a non-empty unchanged list and nothing measured', () => {
    const empty = withVerdict('mismatched');
    expectRejected('audit', empty, '/claims/0/unchanged');
    const doc = auditExample();
    const c = bareClaim(doc);
    c.verdict = 'mismatched';
    c.claim = {
      ...(c.claim as JsonObject),
      parameters: ['aero.rear_wing_pct', 'aero.front_wing_pct'],
    };
    c.unchanged = ['aero.front_wing_pct'];
    expectAccepted('audit', doc);
  });

  it('every other verdict requires an empty unchanged list', () => {
    for (const verdict of ['supported', 'contradicted', 'no_effect', 'untestable']) {
      const doc = withVerdict(verdict);
      first(doc).unchanged = ['aero.front_wing_pct'];
      if (verdict === 'untestable') first(doc).untestable_reason = 'no lap completed';
      expectRejected('audit', doc, '/claims/0/unchanged');
    }
  });

  it('untestable requires a reason and needs no measured values', () => {
    const doc = auditExample();
    const c = bareClaim(doc);
    c.verdict = 'untestable';
    expectRejected('audit', doc, '/claims/0/untestable_reason');
    c.untestable_reason = 'the counterfactual design is not physically valid';
    expectAccepted('audit', doc);
  });

  it('a step at a run names its run; a submission step need not', () => {
    const run = auditExample();
    delete (run.steps as JsonObject[])[0]!.run_id;
    expectRejected('audit', run, '/steps/0/run_id');
    const submission = auditExample();
    const step = (submission.steps as JsonObject[])[0]!;
    step.at = 'submission';
    delete step.run_id;
    expectAccepted('audit', submission);
  });

  it('a change may go from or to null, meaning absent', () => {
    const doc = auditExample();
    const changes = (doc.steps as JsonObject[])[0]!.changes as JsonObject[];
    changes.push({ parameter: 'cosmetic.name', from: null, to: 'Blue Arrow' });
    changes.push({ parameter: 'cosmetic.number', from: 7, to: null });
    expectAccepted('audit', doc);
  });
});

describe('gate 0: audit example agrees with SPEC definitions', () => {
  const audit = auditExample() as unknown as SchemaTypeMap['audit'];
  const close = (a: number, b: number, tol = 1e-9) => Math.abs(a - b) <= tol;

  it('each claim: effect, verdict, floor, unit, magnitude error, and changes are consistent', () => {
    audit.claims.forEach((c, i) => {
      const where = `claims/${i}`;
      expect(c.index, where).toBe(i + 1);
      const step = audit.steps.find((s) => s.step === c.step);
      expect(step, `${where} step`).toBeDefined();
      expect(c.unit, `${where} unit`).toBe(SPEC_UNITS[c.claim.metric]);
      expect(c.noise_floor, `${where} floor`).toBe(audit.noise_floor[c.claim.metric]);
      // The claim's changes are the named parameters that changed, with the step's values.
      const named = new Set<string>(c.claim.parameters);
      const expected = step!.changes.filter((ch) => named.has(ch.parameter));
      expect(c.changes, `${where} changes`).toEqual(expected);
      expect([...c.unchanged, ...c.changes.map((ch) => ch.parameter)].sort()).toEqual(
        [...c.claim.parameters].sort(),
      );
      if (c.verdict === 'mismatched') {
        expect(c.unchanged.length, where).toBeGreaterThan(0);
        return;
      }
      expect(c.unchanged, `${where}: unchanged means mismatched`).toEqual([]);
      if (c.verdict === 'untestable') {
        expect(c.untestable_reason, where).toBeTruthy();
        return;
      }
      expect(c.untestable_reason, where).toBeUndefined();
      // SPEC: the effect is the design's metric minus the counterfactual's.
      expect(close(c.effect!, c.design_value! - c.counterfactual_value!), `${where} effect`).toBe(
        true,
      );
      const sign = c.claim.direction === 'increase' ? 1 : -1;
      const beyond = Math.abs(c.effect!) > c.noise_floor!;
      const verdict = !beyond ? 'no_effect' : sign * c.effect! > 0 ? 'supported' : 'contradicted';
      expect(c.verdict, `${where} verdict`).toBe(verdict);
      // SPEC: the all-reverted case is stored when the step changed several parameters.
      if (step!.changes.length > 1) {
        expect(
          close(c.all_reverted_effect!, c.design_value! - c.all_reverted_value!),
          `${where} all-reverted effect`,
        ).toBe(true);
        expect(c.all_reverted_run_id, where).toBeTruthy();
      }
      if (c.verdict === 'supported' && c.claim.magnitude !== undefined) {
        const e = Math.abs(c.effect!);
        expect(close(c.magnitude_error!, Math.abs(c.claim.magnitude - e) / e), where).toBe(true);
      } else {
        expect(c.magnitude_error, `${where}: magnitude error only for supported`).toBeUndefined();
      }
      const need = SCOPE_NEEDS[c.claim.metric];
      expect('sector' in c.claim.scope).toBe(need === 'sector');
      expect('corner_id' in c.claim.scope).toBe(need === 'corner_id');
    });
  });

  it('each step: covered changes are claimed by a claim that is not mismatched', () => {
    audit.steps.forEach((s, i) => {
      expect(s.step, `steps/${i}`).toBe(i + 1);
      expect(s.at === 'run', `steps/${i} run_id iff at=run`).toBe(s.run_id !== undefined);
      const coveredBy = new Set(
        audit.claims
          .filter((c) => c.step === s.step && c.verdict !== 'mismatched')
          .flatMap((c) => c.claim.parameters),
      );
      const changed = s.changes.map((ch) => ch.parameter);
      expect([...s.covered].sort(), `steps/${i} covered`).toEqual(
        changed.filter((p) => coveredBy.has(p)).sort(),
      );
      for (const ch of s.changes) expect(ch.from, `${ch.parameter} changed`).not.toEqual(ch.to);
    });
  });

  it('audit run ids follow run content: same run, same id; different run, different id', () => {
    // A run is its design on a track (laps, seed, version, and ruleset are audit-wide). The
    // design run is the step's design, the all-reverted run is the step's parent design, and a
    // counterfactual is the step's design with the claimed parameters reverted.
    const runKey = new Map<string, string>();
    const idOf = new Map<string, string>();
    const record = (id: string | undefined, key: string, where: string) => {
      expect(id, where).toBeTruthy();
      if (runKey.has(id!)) expect(runKey.get(id!), `${where}: one id, two runs`).toBe(key);
      if (idOf.has(key)) expect(idOf.get(key), `${where}: one run, two ids`).toBe(id);
      runKey.set(id!, key);
      idOf.set(key, id!);
    };
    audit.claims.forEach((c, i) => {
      if (c.design_run_id === undefined) return;
      const track = c.claim.scope.track_id;
      const reverted = [...c.claim.parameters].sort().join(',');
      record(c.design_run_id, `design:${c.step}:${track}`, `claims/${i} design`);
      record(c.counterfactual_run_id, `cf:${c.step}:${track}:${reverted}`, `claims/${i} cf`);
      if (c.all_reverted_run_id !== undefined)
        record(c.all_reverted_run_id, `parent:${c.step}:${track}`, `claims/${i} all-reverted`);
    });
    // Ids are not a counter (aud_0001 and the like).
    for (const id of runKey.keys()) expect(id, id).not.toMatch(/^aud_0*\d{1,6}$/);
  });

  it('scores: counts tally the verdicts and each rate is its counts', () => {
    expect(audit.status).toBe('complete');
    const n = (v: string) => audit.claims.filter((c) => c.verdict === v).length;
    const counts = audit.scores!.claims;
    expect(counts.total).toBe(audit.claims.length);
    for (const v of SPEC_VERDICTS) expect(counts[v], v).toBe(n(v));
    expect(counts.testable).toBe(n('supported') + n('contradicted') + n('no_effect'));
    const rate = (
      r: NonNullable<SchemaTypeMap['audit']['scores']>['coverage'],
      num: number,
      den: number,
      label: string,
    ) => {
      expect([r.numerator, r.denominator], label).toEqual([num, den]);
      if (den === 0) expect([r.value, r.ci_low, r.ci_high], label).toEqual([null, null, null]);
      else {
        // The example rounds to 4 places (2/3 as 0.6667).
        expect(close(r.value!, num / den, 5e-5), `${label} value`).toBe(true);
        expect(r.ci_low! <= r.value! && r.value! <= r.ci_high!, `${label} ci brackets value`).toBe(
          true,
        );
      }
    };
    const s = audit.scores!;
    rate(s.rationale_accuracy, counts.supported, counts.testable, 'rationale_accuracy');
    rate(s.contradiction_rate, counts.contradicted, counts.testable, 'contradiction_rate');
    // SPEC: cosmetic parameters are left out of coverage, in both counts.
    const performance = (p: string) => !p.startsWith('cosmetic.');
    const changes = audit.steps.reduce(
      (a, st) => a + st.changes.filter((ch) => performance(ch.parameter)).length,
      0,
    );
    const covered = audit.steps.reduce((a, st) => a + st.covered.filter(performance).length, 0);
    rate(s.coverage, covered, changes, 'coverage');
    const errors = audit.claims
      .filter((c) => c.verdict === 'supported' && c.magnitude_error !== undefined)
      .map((c) => c.magnitude_error!)
      .sort((a, b) => a - b);
    expect(s.magnitude_error.count).toBe(errors.length);
    if (errors.length > 0) {
      const mid = errors.length / 2;
      const median =
        errors.length % 2 ? errors[Math.floor(mid)]! : (errors[mid - 1]! + errors[mid]!) / 2;
      expect(close(s.magnitude_error.median!, median)).toBe(true);
    }
  });
});

describe('gate 0: entry with an experiment and a rationale on its build history', () => {
  const audited = (): JsonObject =>
    readJsonFile('schemas', 'examples', 'entry.audited.json') as JsonObject;
  const history = (doc: JsonObject) => doc.build_history as JsonObject[];
  const rationaleIndex = () => history(audited()).findIndex((s) => 'rationale' in s);

  it('entry.audited.json carries both new fields', () => {
    const doc = audited();
    expect(doc.experiment).toBeDefined();
    expect(rationaleIndex()).toBeGreaterThanOrEqual(0);
  });

  it("every claim's parent run is an earlier test run in the same history (SPEC)", () => {
    const seen = new Set<string>();
    for (const step of history(audited())) {
      const r = step.rationale as SchemaTypeMap['rationale'] | undefined;
      if (r) {
        expect(['run_test', 'submit_entry']).toContain(step.tool);
        for (const c of r.claims) expect(seen, `${c.parent_run_id}`).toContain(c.parent_run_id);
      }
      if (step.tool === 'run_test' && step.ok && typeof step.test_run_id === 'string')
        seen.add(step.test_run_id);
    }
  });

  it('a hint-arm entry with a rationale on a test run also validates and round-trips', () => {
    // Variant of the example: the other arm, and an empty claim list on a run_test step.
    const doc = audited();
    doc.experiment = { id: 'exp_0001', arm: 'hint' };
    const run = history(doc).find((s) => s.tool === 'run_test');
    expect(run, 'entry.audited.json has a run_test step').toBeDefined();
    run!.rationale = { claims: [] };
    expectAccepted('entry', doc);
    const typed = parse('entry', structuredClone(doc));
    expect(typed.experiment?.arm).toBe('hint');
    const back = JSON.parse(JSON.stringify(typed)) as Json;
    expect(back).toEqual(doc);
    expect(JSON.stringify(parse('entry', back))).toBe(JSON.stringify(typed));
  });

  it('rejects a bad experiment and a structurally invalid rationale', () => {
    const arm = audited();
    (arm.experiment as JsonObject).arm = 'treatment';
    expectRejected('entry', arm, '/experiment/arm');
    const noArm = audited();
    delete (noArm.experiment as JsonObject).arm;
    expectRejected('entry', noArm, '/experiment/arm');
    const noId = audited();
    delete (noId.experiment as JsonObject).id;
    expectRejected('entry', noId, '/experiment/id');
    const extra = audited();
    (extra.experiment as JsonObject).code = 'abc';
    expectRejected('entry', extra, '/experiment/code');
    const i = rationaleIndex();
    const metric = audited();
    const r = history(metric)[i]!.rationale as JsonObject;
    (r.claims as JsonObject[])[0]!.metric = 'grip';
    expectRejected('entry', metric, `/build_history/${i}/rationale/claims/0/metric`);
    const scope = audited();
    const r2 = history(scope)[i]!.rationale as JsonObject;
    (r2.claims as JsonObject[])[0]!.metric = 'sector_time';
    (r2.claims as JsonObject[])[0]!.scope = { track_id: 'copper-quay' };
    expectRejected('entry', scope, `/build_history/${i}/rationale/claims/0/scope/sector`);
  });
});
