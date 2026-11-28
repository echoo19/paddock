/**
 * A choice of view kept in the current entry of the history (a fold opened, a board's detail),
 * so back and forward return the reader to the page as they left it, the way the scroll is put
 * back. A new visit to the same address is a new entry and starts from the default.
 */
import { useCallback, useState } from 'react';

function read<T>(key: string, valid: (v: unknown) => v is T): T | undefined {
  if (typeof history === 'undefined') return undefined;
  const st: unknown = history.state;
  if (!st || typeof st !== 'object') return undefined;
  const v = (st as Record<string, unknown>)[key];
  return valid(v) ? v : undefined;
}

function write(key: string, value: unknown) {
  if (typeof history === 'undefined') return;
  const st: unknown = history.state;
  const base = st && typeof st === 'object' ? (st as Record<string, unknown>) : {};
  history.replaceState({ ...base, [key]: value }, '');
}

export function useHistoryState<T>(
  key: string,
  initial: T,
  valid: (v: unknown) => v is T,
): [T, (next: T) => void] {
  const [value, setValue] = useState<T>(() => read(key, valid) ?? initial);
  const set = useCallback(
    (next: T) => {
      write(key, next);
      setValue(next);
    },
    [key],
  );
  return [value, set];
}

/** A guard for a value that must be one of a few strings. */
export const oneOf =
  <T extends string>(values: readonly T[]) =>
  (v: unknown): v is T =>
    typeof v === 'string' && (values as readonly string[]).includes(v);

export const isBool = (v: unknown): v is boolean => typeof v === 'boolean';
