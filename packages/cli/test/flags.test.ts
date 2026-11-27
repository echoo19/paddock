/**
 * The options the `gt3` parser accepts, against the ones the help text, docs/API.md and the README
 * document. A documented option the parser refuses (`gt3 export-showcase --teams` once answered
 * "unknown option") or an accepted option nobody documents fails here.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { BOOL_FLAGS, parseCliArgs, USAGE, VALUE_FLAGS } from '../src/index.js';

const repo = join(import.meta.dirname, '..', '..', '..');
const source = readFileSync(join(import.meta.dirname, '..', 'src', 'index.ts'), 'utf8');

const FLAG = /--([a-z][a-z0-9-]*)/g;
const flagsIn = (text: string): string[] => [...text.matchAll(FLAG)].map((m) => m[1] as string);

interface Block {
  /** The command words, e.g. `team create`, `export-showcase`. */
  command: string;
  text: string;
}

/** The help text's command blocks (a two-space line and its deeper continuation lines) and its global options. */
function usageParts(): { commands: Block[]; global: Set<string> } {
  const lines = USAGE.split('\n');
  const start = lines.indexOf('Commands:');
  const optionsAt = lines.indexOf('Options:');
  expect(start).toBeGreaterThan(-1);
  expect(optionsAt).toBeGreaterThan(start);
  const commands: Block[] = [];
  for (const line of lines.slice(start + 1, optionsAt)) {
    if (/^ {2}\S/.test(line)) {
      const words: string[] = [];
      for (const w of line.trim().split(/\s+/)) {
        if (!/^[a-z][a-z-]*$/.test(w)) break;
        words.push(w);
      }
      commands.push({ command: words.join(' '), text: line });
    } else if (/^ {3,}\S/.test(line)) {
      const last = commands.at(-1);
      if (!last) throw new Error(`continuation line before any command: ${line}`);
      last.text += `\n${line}`;
    }
  }
  const global = new Set(
    lines
      .slice(optionsAt + 1)
      .filter((l) => /^ {2}--/.test(l))
      .flatMap((l) => flagsIn(l.trim().split(/\s/)[0] as string)),
  );
  return { commands, global };
}

/** The usage block whose command words are the longest prefix of `words`. */
function usageBlockFor(commands: Block[], words: string[]): Block | undefined {
  let best: Block | undefined;
  for (const b of commands) {
    const cw = b.command.split(' ');
    if (cw.every((w, i) => words[i] === w) && cw.length > (best?.command.split(' ').length ?? 0))
      best = b;
  }
  return best;
}

interface DocCommand {
  file: string;
  line: number;
  /** The words after `gt3`. */
  words: string[];
  text: string;
}

/**
 * What a document says about `gt3` options: every `gt3 …` command (in inline code, or a line of a
 * fenced block with its indented continuation lines; `node …/bin.js …` counts as `gt3 …`), and every
 * inline code span that starts with an option, outside the sections and lines about Claude Code's and
 * Codex's options.
 */
function docMentions(
  file: string,
  otherProgramSections: RegExp[] = [],
): { commands: DocCommand[]; bare: { line: number; flag: string }[] } {
  const text = readFileSync(join(repo, file), 'utf8');
  const commands: DocCommand[] = [];
  const bare: { line: number; flag: string }[] = [];
  const gt3Line = /^(?:gt3|node \S*bin\.js)\s+(.*)$/;
  const words = (rest: string): string[] => rest.trim().split(/\s+/);
  let fenced = false;
  let current: DocCommand | undefined;
  /** The level of the heading that opened a section about other programs, while inside it. */
  let otherSection = 0;
  text.split('\n').forEach((raw, i) => {
    const line = i + 1;
    if (raw.startsWith('```')) {
      fenced = !fenced;
      current = undefined;
      return;
    }
    if (fenced) {
      const body = raw.replace(/\s+#\s.*$/, '');
      const m = gt3Line.exec(body.trim());
      if (m && !/^\s/.test(body)) {
        current = { file, line, words: words(m[1] as string), text: m[1] as string };
        commands.push(current);
      } else if (current && /^\s+\S/.test(body)) current.text += ` ${body.trim()}`;
      else current = undefined;
      return;
    }
    const heading = /^(#{1,6}) /.exec(raw);
    if (heading) {
      const level = (heading[1] as string).length;
      if (otherSection && level <= otherSection) otherSection = 0;
      if (!otherSection && otherProgramSections.some((r) => r.test(raw))) otherSection = level;
    }
    // A line about Claude Code's or Codex's own options names theirs, not gt3's.
    const aboutOtherPrograms = otherSection > 0 || /\b(claude|codex)\b/i.test(raw);
    for (const span of raw.matchAll(/`([^`]+)`/g)) {
      const code = (span[1] as string).replace(/\\\|/g, '|');
      const m = gt3Line.exec(code);
      if (m) commands.push({ file, line, words: words(m[1] as string), text: m[1] as string });
      else if (code.startsWith('--') && !aboutOtherPrograms)
        for (const f of flagsIn(code.split(/\s/)[0] as string)) bare.push({ line, flag: f });
    }
  });
  return { commands, bare };
}

/** Whether a synopsis shows the option with a value: `--x <v>`, `[--x 5]`, `--x a|b`; not `[--x]` or `--x --y`. */
function shownWithValue(text: string, flagName: string): boolean[] {
  const out: boolean[] = [];
  const tokens = text.split(/\s+/);
  tokens.forEach((t, i) => {
    const m = /^\[?--([a-z][a-z0-9-]*)(\]*)$/.exec(t);
    if (!m || m[1] !== flagName) return;
    if (m[2]) return out.push(false);
    const next = tokens[i + 1];
    out.push(next !== undefined && next !== '|' && !next.startsWith('--') && !next.startsWith('['));
  });
  return out;
}

const accepted = [...VALUE_FLAGS, ...BOOL_FLAGS];

/** Whether the parser takes `--name` (with a value when it is a value option) after these command words. */
function parses(words: string[], name: string): { ok: boolean; message?: string } {
  try {
    const p = parseCliArgs([...words, `--${name}`, ...(VALUE_FLAGS.has(name) ? ['x'] : [])]);
    return { ok: p.flags.has(name) };
  } catch (err) {
    return { ok: false, message: (err as Error).message };
  }
}

describe('gt3 options: documented and accepted', () => {
  const { commands, global } = usageParts();
  const usageFlags = new Set([...commands.flatMap((b) => flagsIn(b.text)), ...global]);

  it('finds the help text commands and options it checks', () => {
    // A parse that found nothing would pass every check below.
    expect(commands.map((b) => b.command)).toEqual(
      expect.arrayContaining(['team create', 'team play-mock', 'export-showcase', 'start', 'race']),
    );
    expect(global.has('data-dir')).toBe(true);
  });

  it('every option in the help text is accepted, by the command it is listed under', () => {
    const refused: string[] = [];
    for (const b of commands)
      for (const f of new Set(flagsIn(b.text))) {
        const r = parses(b.command.split(' '), f);
        if (!r.ok) refused.push(`gt3 ${b.command} --${f}: ${r.message ?? 'not recorded'}`);
      }
    for (const f of global) {
      const r = parses(['start'], f);
      if (!r.ok) refused.push(`global --${f}: ${r.message ?? 'not recorded'}`);
    }
    expect(refused).toEqual([]);
  });

  it('every option the parser accepts is in the help text', () => {
    expect(accepted.filter((f) => !usageFlags.has(f))).toEqual([]);
    expect([...VALUE_FLAGS].filter((f) => BOOL_FLAGS.has(f))).toEqual([]);
  });

  it('every option the CLI reads or names in its own messages is accepted', () => {
    const reads = [
      ...source.matchAll(/\b(?:flag|intFlag)\(parsed, '([a-z0-9-]+)'\)/g),
      ...source.matchAll(/\bflags\.(?:has|get)\('([a-z0-9-]+)'\)/g),
      ...source.matchAll(/\b(?:num|opt)\('([a-z0-9-]+)'/g),
    ].map((m) => m[1] as string);
    expect(reads).toContain('teams');
    const named = flagsIn(source.replace(/export const USAGE = `[\s\S]*?`;/, ''));
    const all = new Set([...reads, ...named]);
    expect([...all].filter((f) => !VALUE_FLAGS.has(f) && !BOOL_FLAGS.has(f))).toEqual([]);
  });

  for (const [file, others] of [
    ['docs/API.md', [/^## Connecting an agent/]],
    ['README.md', []],
  ] as const) {
    it(`every gt3 option in ${file} is accepted, listed in the help text for that command, and takes a value as shown`, () => {
      const { commands: docCommands, bare } = docMentions(file, [...others]);
      // The extraction found the commands with options the documents show.
      const withOptions = docCommands.filter((c) => flagsIn(c.text).length > 0);
      expect(withOptions.map((c) => c.words.slice(0, 2).join(' '))).toEqual(
        expect.arrayContaining(
          file === 'README.md' ? ['team create'] : ['team create', 'team report'],
        ),
      );
      if (file === 'docs/API.md')
        expect(withOptions.map((c) => c.words[0])).toContain('export-showcase');
      const problems: string[] = [];
      for (const c of docCommands) {
        const block = usageBlockFor(commands, c.words);
        if (!block) {
          problems.push(
            `${file}:${c.line}: gt3 ${c.words.join(' ')} is not a command in the help text`,
          );
          continue;
        }
        const listed = new Set([...flagsIn(block.text), ...global]);
        for (const f of new Set(flagsIn(c.text))) {
          const r = parses(c.words.filter((w) => !w.startsWith('-')).slice(0, 2), f);
          if (!r.ok) {
            problems.push(
              `${file}:${c.line}: gt3 ${block.command} --${f} is refused (${r.message})`,
            );
            continue;
          }
          if (!listed.has(f))
            problems.push(
              `${file}:${c.line}: --${f} is not in the help text for gt3 ${block.command}`,
            );
          for (const withValue of shownWithValue(c.text, f))
            if (withValue !== VALUE_FLAGS.has(f))
              problems.push(
                `${file}:${c.line}: --${f} is shown ${withValue ? 'with' : 'without'} a value, the parser takes it ${VALUE_FLAGS.has(f) ? 'with' : 'without'} one`,
              );
        }
      }
      for (const b of bare)
        if (!parses(['start'], b.flag).ok)
          problems.push(`${file}:${b.line}: --${b.flag} is refused`);
      expect(problems).toEqual([]);
    });
  }

  it('export-showcase takes --teams as a list of sessions', () => {
    const p = parseCliArgs(['export-showcase', '--out', 'x', '--teams', 'team_a,team_b']);
    expect(p.flags.get('teams')).toBe('team_a,team_b');
    expect(parseCliArgs(['export-showcase', '--teams=team_a']).flags.get('teams')).toBe('team_a');
    expect(() => parseCliArgs(['export-showcase', '--teams'])).toThrow(/--teams needs a value/);
  });
});
