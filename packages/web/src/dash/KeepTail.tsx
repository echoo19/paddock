/**
 * A team's label cut from its model side, never its ordinal (DESIGN.md section 19). Teams that
 * share a model and harness are told apart by " run N" (showcase/names.ts), so when a label does
 * not fit its place the model's name takes the ellipsis and " run N" stays whole: "qa-model-zi… run
 * 2", never "qa-model-zircon…". A label without an ordinal is cut at its end as before.
 */
export const RUN_TAIL = /^(.*\S)( run \d+)$/;

/** A label's model part and its ordinal (" run 2"), or the whole label and no ordinal. */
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
