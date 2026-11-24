import { describe, expect, it } from 'vitest';
import { escapeUnsafe, isUnsafeCodePoint, unsafeCharacter } from '../src/index.js';

describe('unsafe text', () => {
  it('flags C0, DEL, C1, and bidi controls, and allows newline and tab only when asked', () => {
    for (const cp of [
      0x00, 0x07, 0x1b, 0x0a, 0x09, 0x7f, 0x85, 0x9f, 0x061c, 0x200e, 0x202e, 0x2066, 0x2069,
    ]) {
      expect(isUnsafeCodePoint(cp), cp.toString(16)).toBe(true);
    }
    for (const cp of [0x20, 0x41, 0xa0, 0xe9, 0x2014, 0x1f3ce]) {
      expect(isUnsafeCodePoint(cp), cp.toString(16)).toBe(false);
    }
    expect(isUnsafeCodePoint(0x0a, true)).toBe(false);
    expect(isUnsafeCodePoint(0x09, true)).toBe(false);
    expect(isUnsafeCodePoint(0x0d, true)).toBe(true);
  });

  it('names the first unsafe character and escapes them visibly', () => {
    expect(unsafeCharacter('Café Racer 🏎')).toBeUndefined();
    expect(unsafeCharacter('m\u001b[2J')).toBe('U+001B');
    expect(unsafeCharacter('a\nb', true)).toBeUndefined();
    expect(unsafeCharacter('a\nb')).toBe('U+000A');
    expect(escapeUnsafe('Evil\u001b[31m\nX')).toBe('Evil\\u001b[31m\\u000aX');
    expect(escapeUnsafe('one\ntwo\u0007', true)).toBe('one\ntwo\\u0007');
  });
});
