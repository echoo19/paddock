/**
 * A label is cut on its model side, never its " run N" ordinal (showcase/names.ts), since that is
 * what tells same-model teams apart: "qa-model-zi… run 2".
 */
export const RUN_TAIL = /^(.*\S)( run \d+)$/;

export function splitRun(text: string): { head: string; tail: string } {
  const m = RUN_TAIL.exec(text);
  return m ? { head: m[1]!, tail: m[2]! } : { head: text, tail: '' };
}

export function KeepTail({ text, className = '' }: { text: string; className?: string }) {
  const { head, tail } = splitRun(text);
  return (
    <span className={`kt ${className}`}>
      <span className="kt__head">{head}</span>
      {tail ? <span className="kt__tail">{tail}</span> : null}
    </span>
  );
}
