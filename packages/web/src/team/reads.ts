/**
 * Which team sessions' private layer this page has read (the operator opened
 * an inquiry, revealed early, or opened the analysis), so the session list can
 * mark them (DESIGN.md section 14). The server's list does not say it yet (see
 * the report's proposed change); the live view's `truth_read` does, and is
 * folded in where the page read it.
 */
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
