/**
 * Characters that can drive a terminal or reorder displayed text: C0 controls,
 * DEL, the C1 range, and the bidi marks, embeddings, overrides, and isolates.
 * Agent-supplied labels must not contain them; anything that prints agent text
 * escapes them. Checked by code point (no control characters in regexes).
 */
export function isUnsafeCodePoint(cp: number, allowNewlines = false): boolean {
  if (allowNewlines && (cp === 0x0a || cp === 0x09)) return false;
  return (
    cp <= 0x1f ||
    (cp >= 0x7f && cp <= 0x9f) ||
    cp === 0x061c ||
    cp === 0x200e ||
    cp === 0x200f ||
    (cp >= 0x202a && cp <= 0x202e) ||
    (cp >= 0x2066 && cp <= 0x2069)
  );
}

/** The first unsafe character in `text` as U+XXXX, or undefined if there is none. */
export function unsafeCharacter(text: string, allowNewlines = false): string | undefined {
  for (const ch of text) {
    const cp = ch.codePointAt(0) ?? 0;
    if (isUnsafeCodePoint(cp, allowNewlines)) {
      return `U+${cp.toString(16).toUpperCase().padStart(4, '0')}`;
    }
  }
  return undefined;
}

/** Replaces each unsafe character with a visible `\uXXXX` escape. */
export function escapeUnsafe(text: string, keepNewlines = false): string {
  let out = '';
  for (const ch of text) {
    const cp = ch.codePointAt(0) ?? 0;
    out += isUnsafeCodePoint(cp, keepNewlines) ? `\\u${cp.toString(16).padStart(4, '0')}` : ch;
  }
  return out;
}
