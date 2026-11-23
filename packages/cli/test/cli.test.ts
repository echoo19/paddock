import { describe, expect, it } from 'vitest';
import { schemaNames } from '@paddock/shared';
import { runCli, USAGE } from '../src/index.js';

describe('paddock cli', () => {
  it('prints usage by default and for --help', () => {
    expect(runCli([])).toEqual({ code: 0, stdout: `${USAGE}\n`, stderr: '' });
    expect(runCli(['--help']).stdout).toContain('Usage: paddock');
  });

  it('lists every schema', () => {
    const out = runCli(['schemas']);
    expect(out.code).toBe(0);
    expect(out.stdout.trim().split('\n')).toEqual([...schemaNames]);
  });

  it('fails on an unknown command or stray arguments', () => {
    expect(runCli(['launch'])).toMatchObject({
      code: 1,
      stderr: expect.stringContaining('unknown command "launch"'),
    });
    expect(runCli(['version', 'extra']).code).toBe(1);
  });
});
