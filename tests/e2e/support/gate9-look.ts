// Looks for a team's own number in the page's labels. Public digits (the model label, the "run N"
// ordinal, a finishing place "P3") are replaced by spaces first, then the number is matched whole:
// not inside a longer number, a lap time ("1:01.9") or a share ("9%").

const esc = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function withoutPublicLabels(text: string, models: readonly string[]): string {
  let out = text;
  // Longest first, so a label that holds another is taken out whole.
  for (const m of [...new Set(models)].filter(Boolean).sort((a, b) => b.length - a.length))
    out = out.replace(new RegExp(esc(m), 'g'), ' ');
  return out.replace(/ run \d+/g, ' ').replace(/\bP\d+\b/g, ' ');
}

export function showsTeamNumber(text: string, number: number, models: readonly string[]): boolean {
  return new RegExp(`(?<![\\d.:,])${number}(?![\\d.:%])`).test(withoutPublicLabels(text, models));
}

export function showsCodename(text: string, name: string): boolean {
  return new RegExp(`(?<![A-Za-z])${esc(name)}(?![A-Za-z])`).test(text);
}
