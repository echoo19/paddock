// Sessions whose private layer this page has read, and whether that was an early reveal.
// Adds to the server's `truth_read` so the list updates without a refetch.
import { useSyncExternalStore } from 'react';

export type ReadKind = 'read' | 'early';

const reads = new Map<string, ReadKind>();
const listeners = new Set<() => void>();
let snapshot: ReadonlyMap<string, ReadKind> = new Map();

export function markRead(id: string, kind: ReadKind = 'read'): void {
  if (reads.get(id) === 'early' || reads.get(id) === kind) return;
  reads.set(id, kind);
  snapshot = new Map(reads);
  for (const l of listeners) l();
}

export function useReads(): ReadonlyMap<string, ReadKind> {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => snapshot,
    () => snapshot,
  );
}
