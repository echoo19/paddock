/**
 * Looking for a team's own number in the labels the page gives a team (Jake's ruling of
 * 2026-11-30: "every team is literally just the model", so no team number anywhere).
 *
 * A label may hold digits that are public and shown by design, and are not the team's number:
 *   - the model label itself, which may hold a digit ("qa9-model-basalt");
 *   - the neutral ordinal between teams of one model and harness ("<model> run 2");
 *   - the finishing place ("P3"), the leaderboard's public order.
 * Those are taken out of the text first (each replaced by a space, so that the digits either
 * side of one cannot run together), and the team's number is then looked for as a whole number:
 * not part of a longer number, a lap time ("1:01.9") or a share ("9%").
 */

const esc = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The text with the model labels, the neutral ordinals and the finishing places taken out. */
export function withoutPublicLabels(text: string, models: readonly string[]): string {
  let out = text;
  // Longest first, so a label that holds another is taken out whole.
  for (const m of [...new Set(models)].filter(Boolean).sort((a, b) => b.length - a.length))
    out = out.replace(new RegExp(esc(m), 'g'), ' ');
  return out.replace(/ run \d+/g, ' ').replace(/\bP\d+\b/g, ' ');
}

/** Whether `number` appears in `text` once the public labels are taken out of it. */
export function showsTeamNumber(text: string, number: number, models: readonly string[]): boolean {
  return new RegExp(`(?<![\\d.:,])${number}(?![\\d.:%])`).test(withoutPublicLabels(text, models));
}

/** Whether a team's codename appears in `text` as a word of its own. */
export function showsCodename(text: string, name: string): boolean {
  return new RegExp(`(?<![A-Za-z])${esc(name)}(?![A-Za-z])`).test(text);
}
