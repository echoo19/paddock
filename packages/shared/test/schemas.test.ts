import { describe, expect, it } from 'vitest';
import {
  parse,
  schemaNames,
  SchemaValidationError,
  validate,
  validateAs,
  type Design,
} from '../src/index.js';
import { typedExamples } from './generated/examples.js';
import { jsonFiles, readJson, schemaForExample } from './helpers.js';

const exampleFiles = jsonFiles('schemas', 'examples');
const dataFiles = [
  ...jsonFiles('rules').map((f) => ({ path: ['rules', f], schema: 'ruleset' as const })),
  ...jsonFiles('tracks').map((f) => ({ path: ['tracks', f], schema: 'track' as const })),
];

describe('schema examples', () => {
  it('finds the example files', () => {
    expect(exampleFiles.length).toBeGreaterThanOrEqual(schemaNames.length);
  });

  it('has at least one example or data file for every schema', () => {
    const covered = new Set([
      ...exampleFiles.map(schemaForExample),
      ...dataFiles.map((f) => f.schema),
    ]);
    expect([...covered].sort()).toEqual([...schemaNames].sort());
  });

  it.each(exampleFiles)('%s validates against the schema named by its prefix', (file) => {
    const result = validateAs(schemaForExample(file), readJson('schemas', 'examples', file));
    expect(result.ok ? [] : result.errors).toEqual([]);
  });

  it('rejects a file name whose prefix is not a schema', () => {
    expect(() => schemaForExample('widget.example.json')).toThrow(/no schema matches/);
  });
});

describe('rules/ and tracks/', () => {
  it('finds the ruleset files', () => {
    expect(dataFiles.some((f) => f.schema === 'ruleset')).toBe(true);
  });

  it.each(dataFiles.map((f) => [f.path.join('/'), f] as const))(
    '%s validates',
    (_name, { path, schema }) => {
      const result = validateAs(schema, readJson(...path));
      expect(result.ok ? [] : result.errors).toEqual([]);
    },
  );
});

describe('TypeScript round trip', () => {
  it('has a typed literal for every example file (run `pnpm codegen` if this fails)', () => {
    expect(Object.keys(typedExamples).sort()).toEqual(exampleFiles);
  });

  it.each(Object.entries(typedExamples))(
    '%s survives typed value -> JSON -> parse unchanged',
    (file, example) => {
      // `example.value` was checked against its generated type with `satisfies` at compile
      // time, and `example.json` is the same file imported through resolveJsonModule.
      const roundTripped: unknown = JSON.parse(JSON.stringify(example.value));
      expect(roundTripped).toEqual(readJson('schemas', 'examples', file));
      expect(roundTripped).toEqual(example.json);
      expect(schemaForExample(file)).toBe(example.schema);
      expect(validateAs(example.schema, roundTripped).ok).toBe(true);
    },
  );
});

describe('validators reject bad designs and name the field', () => {
  const reference = readJson('schemas', 'examples', 'design.reference.json') as Design;

  function errorsFor(mutate: (d: Record<string, any>) => void) {
    const d = structuredClone(reference) as Record<string, any>;
    mutate(d);
    const result = validate.design(d);
    if (result.ok) throw new Error('expected the design to be rejected');
    return result.errors;
  }

  it('rejects an unknown field', () => {
    const errors = errorsFor((d) => (d.chassis.turbo = true));
    expect(errors).toContainEqual(
      expect.objectContaining({ field: '/chassis/turbo', keyword: 'additionalProperties' }),
    );
    expect(errors[0]?.message).toContain('/chassis/turbo');
  });

  it('rejects a value outside an enum', () => {
    const errors = errorsFor((d) => (d.powertrain.drivetrain = 'XWD'));
    expect(errors).toContainEqual(
      expect.objectContaining({ field: '/powertrain/drivetrain', keyword: 'enum' }),
    );
    expect(errors[0]?.message).toMatch(
      /\/powertrain\/drivetrain must be one of "FWD", "RWD", "AWD"/,
    );
  });

  it('rejects an out-of-range value', () => {
    const errors = errorsFor((d) => (d.chassis.wheelbase_m = 9));
    expect(errors).toEqual([
      expect.objectContaining({ field: '/chassis/wheelbase_m', keyword: 'maximum' }),
    ]);
    expect(errors[0]?.message).toBe('/chassis/wheelbase_m must be <= 3.2 (got 9)');
  });

  it('rejects a missing section and names it', () => {
    const errors = errorsFor((d) => delete d.brakes);
    expect(errors).toContainEqual(
      expect.objectContaining({ field: '/brakes', keyword: 'required' }),
    );
  });

  it('rejects an out-of-range array item by index', () => {
    const errors = errorsFor((d) => (d.powertrain.gear_ratios[2] = 7));
    expect(errors).toContainEqual(
      expect.objectContaining({ field: '/powertrain/gear_ratios/2', keyword: 'maximum' }),
    );
  });

  it('parse() returns the typed value or throws SchemaValidationError', () => {
    expect(parse('design', reference).powertrain.engine_tier).toBe(3);
    const bad = { ...reference, ruleset: 'formula-z' };
    expect(() => parse('design', bad)).toThrow(SchemaValidationError);
    expect(() => parse('design', bad)).toThrow(/\/ruleset must be "formula-a-v1"/);
  });

  it('validates formats (date-time) from ajv-formats', () => {
    const entry = structuredClone(readJson('schemas', 'examples', 'entry.example.json')) as Record<
      string,
      unknown
    >;
    entry.created_at = 'yesterday';
    const result = validate.entry(entry);
    expect(result.ok).toBe(false);
    if (!result.ok)
      expect(result.errors).toContainEqual(
        expect.objectContaining({ field: '/created_at', keyword: 'format' }),
      );
  });
});
