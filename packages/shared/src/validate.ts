/**
 * Ajv validators for every schema in schemas/, compiled from the embedded
 * schema documents. No filesystem or network access, so this module works in
 * Node and in a browser bundle.
 */
import { Ajv2020, type ErrorObject, type ValidateFunction } from 'ajv/dist/2020.js';
import addFormatsModule from 'ajv-formats';
import { schemaNames, schemas, type SchemaName } from './generated/schemas.js';
import type { SchemaTypeMap } from './generated/types.js';

/** One schema violation. `field` is a JSON pointer into the value, '' for the value itself. */
export interface SchemaIssue {
  field: string;
  /** The JSON Schema keyword that failed, e.g. `required`, `additionalProperties`, `maximum`. */
  keyword: string;
  /** A readable sentence that starts with the field. */
  message: string;
}

export type ValidationOutcome<T> = { ok: true; value: T } | { ok: false; errors: SchemaIssue[] };

export type Validator<T> = (value: unknown) => ValidationOutcome<T>;

/** Thrown by `parse`. */
export class SchemaValidationError extends Error {
  readonly schema: SchemaName;
  readonly issues: SchemaIssue[];
  constructor(schema: SchemaName, issues: SchemaIssue[]) {
    super(`Invalid ${schema}:\n${formatIssues(issues)}`);
    this.name = 'SchemaValidationError';
    this.schema = schema;
    this.issues = issues;
  }
}

// ajv-formats is CommonJS; depending on the loader the default import is either
// the plugin itself or the module object with the plugin on `.default`.
type FormatsPlugin = (ajv: Ajv2020) => Ajv2020;
const addFormats: FormatsPlugin =
  (addFormatsModule as unknown as { default?: FormatsPlugin }).default ??
  (addFormatsModule as unknown as FormatsPlugin);

let ajv: Ajv2020 | undefined;
const compiled = new Map<SchemaName, ValidateFunction>();

function getAjv(): Ajv2020 {
  if (!ajv) {
    // strictRequired is off because the replay events use the standard
    // `if`/`then: { required }` pattern, which names properties declared on the parent.
    const instance = new Ajv2020({
      allErrors: true,
      verbose: true,
      strict: true,
      strictRequired: false,
    });
    addFormats(instance);
    for (const name of schemaNames) instance.addSchema(schemas[name]);
    ajv = instance;
  }
  return ajv;
}

function compiledValidator(name: SchemaName): ValidateFunction {
  let fn = compiled.get(name);
  if (!fn) {
    const schema = schemas[name];
    fn = getAjv().getSchema(schema.$id);
    if (!fn) throw new Error(`schema ${name} (${schema.$id}) failed to compile`);
    compiled.set(name, fn);
  }
  return fn;
}

function escapePointer(segment: string): string {
  return segment.replace(/~/g, '~0').replace(/\//g, '~1');
}

function show(value: unknown): string {
  if (value === undefined) return 'undefined';
  const text = JSON.stringify(value);
  if (text === undefined) return typeof value === 'function' ? 'a function' : typeof value;
  return text.length > 60 ? `${text.slice(0, 57)}...` : text;
}

function toIssue(err: ErrorObject): SchemaIssue {
  const params = err.params as Record<string, unknown>;
  let field = err.instancePath;
  let text: string;
  switch (err.keyword) {
    case 'required':
      field = `${field}/${escapePointer(String(params.missingProperty))}`;
      text = 'is required but missing';
      break;
    case 'additionalProperties':
      field = `${field}/${escapePointer(String(params.additionalProperty))}`;
      text = 'is not an allowed field';
      break;
    case 'enum':
      text = `must be one of ${(params.allowedValues as unknown[]).map(show).join(', ')} (got ${show(err.data)})`;
      break;
    case 'const':
      text = `must be ${show(params.allowedValue)} (got ${show(err.data)})`;
      break;
    case 'type':
      text = `must be ${String(params.type)} (got ${show(err.data)})`;
      break;
    case 'minimum':
    case 'maximum':
    case 'exclusiveMinimum':
    case 'exclusiveMaximum':
    case 'pattern':
    case 'format':
      text = `${err.message ?? 'is invalid'} (got ${show(err.data)})`;
      break;
    default:
      text = err.message ?? `fails ${err.keyword}`;
  }
  return { field, keyword: err.keyword, message: `${field || '(root)'} ${text}` };
}

/** Validates `value` against the named schema. */
export function validateAs<K extends SchemaName>(
  name: K,
  value: unknown,
): ValidationOutcome<SchemaTypeMap[K]> {
  const fn = compiledValidator(name);
  if (fn(value)) return { ok: true, value: value as SchemaTypeMap[K] };
  return { ok: false, errors: (fn.errors ?? []).map(toIssue) };
}

/** Validates and returns the typed value, or throws SchemaValidationError. */
export function parse<K extends SchemaName>(name: K, value: unknown): SchemaTypeMap[K] {
  const result = validateAs(name, value);
  if (!result.ok) throw new SchemaValidationError(name, result.errors);
  return result.value;
}

/** One line per issue. */
export function formatIssues(issues: readonly SchemaIssue[]): string {
  return issues.map((i) => `- ${i.message}`).join('\n');
}

/** `validate.design(value)`, `validate.replay(value)`, and so on for every schema. */
export const validate = Object.fromEntries(
  schemaNames.map((name) => [name, (value: unknown) => validateAs(name, value)]),
) as { readonly [K in SchemaName]: Validator<SchemaTypeMap[K]> };
