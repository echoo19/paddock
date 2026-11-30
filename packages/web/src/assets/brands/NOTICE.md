# Brand marks

`claude-color.svg` and `codex-color.svg` are copied unchanged from `@lobehub/icons-static-svg`
1.106.0 (`package/icons/`, https://github.com/lobehub/lobe-icons), whose package is MIT licensed by
LobeHub. The marks themselves are the trademarks of their owners (Claude: Anthropic; Codex: OpenAI)
and are used only to name the vendor of the model an entry ran: every Claude model wears the Claude
mark, every GPT model the Codex mark (Jake, 2026-11-30). `src/lib/brand-marks.ts` holds their path
data, fills and gradient, read from these files by `scripts/gen-brand-marks.ts`; nothing is redrawn.
The Codex mark keeps its own gradient: it is the official logo, not a decoration.

No package carries a Prime Intellect mark (checked: `@lobehub/icons-static-svg` 1.106.0 and
`simple-icons` 16.39.0), so Prime Agent is shown as a wordmark in the type system, in the blue of
its model.
