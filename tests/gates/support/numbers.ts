/**
 * Exact number checks for privacy tests. Searching serialized JSON or page text for a number's
 * string form fails by coincidence ("128.4" is inside "1128.45") and passes by coincidence (a
 * shown "128.4" found in a seat's own report). These compare numbers instead.
 */

/** A decimal number standing alone in text: not part of a longer number on either side. */
const NUMBER_TOKEN = /(?<!\d|\d\.)\d+(?:\.\d+)?(?!\d|\.\d)/g;

/** The whole number tokens in a text, as written ("128.40" stays "128.40"). */
export function numberTokens(text: string): string[] {
  return [...text.matchAll(NUMBER_TOKEN)].map((m) => m[0]);
}

/**
 * Every place in `value` that holds the number `n`: a number equal to it, or a string (a value or
 * a key) with a whole number token equal to it. "128.40" holds 128.4; "1128.4" and "128.45" do
 * not. The value is walked as it serializes, so it covers exactly what its JSON would carry. A
 * string passed directly is searched as text, which suits logs and raw event frames.
 */
export function whereNumber(value: unknown, n: number): string[] {
  const inText = (s: string) => numberTokens(s).some((t) => Number(t) === n);
  const walk = (v: unknown, path: string): string[] => {
    if (typeof v === 'number') return v === n ? [path] : [];
    if (typeof v === 'string') return inText(v) ? [path] : [];
    if (v === null || typeof v !== 'object') return [];
    return Object.entries(v).flatMap(([k, x]) => [
      ...(inText(k) ? [`${path} key ${JSON.stringify(k)}`] : []),
      ...walk(x, `${path}.${k}`),
    ]);
  };
  const text = JSON.stringify(value);
  return text === undefined ? [] : walk(JSON.parse(text), '$');
}

/**
 * Every place in `value` where key `key` holds exactly the number `n`, in parsed objects and in
 * JSON text inside strings (`"aero":0.41` and not `"aero":0.415`).
 */
export function wherePair(value: unknown, key: string, n: number): string[] {
  const pair = new RegExp(`"${key}"\\s*:\\s*(-?\\d+(?:\\.\\d+)?(?:[eE][-+]?\\d+)?)`, 'g');
  const inText = (s: string) => [...s.matchAll(pair)].some((m) => Number(m[1]) === n);
  const walk = (v: unknown, path: string): string[] => {
    if (typeof v === 'string') return inText(v) ? [path] : [];
    if (v === null || typeof v !== 'object') return [];
    return Object.entries(v).flatMap(([k, x]) => [
      ...(k === key && x === n ? [`${path}.${k}`] : []),
      ...walk(x, `${path}.${k}`),
    ]);
  };
  const text = JSON.stringify(value);
  return text === undefined ? [] : walk(JSON.parse(text), '$');
}
