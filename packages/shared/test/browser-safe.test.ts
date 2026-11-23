import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const srcDir = join(import.meta.dirname, '..', 'src');

/** Every module reachable from `entry` through static imports, and the bare specifiers it uses. */
function importGraph(entry: string): { files: Set<string>; bare: Set<string> } {
  const files = new Set<string>();
  const bare = new Set<string>();
  const visit = (file: string): void => {
    if (files.has(file)) return;
    files.add(file);
    const source = readFileSync(file, 'utf8');
    for (const match of source.matchAll(
      /(?:^|\n)\s*(?:import|export)\b[^'"]*?from\s+['"]([^'"]+)['"]/g,
    )) {
      const spec = match[1] ?? '';
      if (spec.startsWith('.')) visit(resolve(dirname(file), spec.replace(/\.js$/, '.ts')));
      else bare.add(spec);
    }
  };
  visit(entry);
  return { files, bare };
}

describe('@paddock/shared main entry', () => {
  const { files, bare } = importGraph(join(srcDir, 'index.ts'));

  it('reaches the validators and schemas', () => {
    expect([...files].some((f) => f.endsWith('validate.ts'))).toBe(true);
    expect([...files].some((f) => f.endsWith(join('generated', 'schemas.ts')))).toBe(true);
  });

  it('never imports Node built-ins, so browser bundles can use it', () => {
    expect([...bare].filter((s) => s.startsWith('node:'))).toEqual([]);
    expect([...bare].sort()).toEqual(['ajv-formats', 'ajv/dist/2020.js']);
  });

  it('keeps the Node-only modules off the main entry', () => {
    expect([...files].some((f) => f.endsWith('wasm-sim.ts'))).toBe(false);
    expect([...files].some((f) => f.includes(`${join('src', 'stub-sim')}`))).toBe(false);
  });
});
