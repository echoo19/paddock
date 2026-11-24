# Brief: Phase 6b, design pass on the web UI (frontend-engineer)

You are the frontend-engineer for Paddock, starting fresh on a design pass. You run unattended; nobody answers questions. Work in the git worktree `/Users/jakekang/projects/paddock/.worktrees/web` on branch `track/web`. Never touch the main checkout or other worktrees.

## Why this pass exists

Jake looked at the direction of the UI and said: "ensure you avoid vibecoded things, maybe look at lectern (another project in /projects) as a reference for design styling? but of course this should have its own color scheme and stuff."

The UI that exists works and is tested, but parts of it carry the marks of a generated dashboard: a lime accent on blue-black, clusters of pill badges, explanatory captions under headings, a gradient-tinted callout panel, a decorative dot grid, uppercase micro-labels, rounded cards for everything. Your job is to give Paddock a design language of its own that a careful product designer would sign, and to restyle every screen to it without changing what any screen does.

## Read first

1. `CLAUDE.md`, `SPEC.md` ("Visuals and UX", "Garage", "Core loop"), `BUILD.md` ("Phase 6"), `docs/briefs/phase6-web.md` (the original brief; its functional requirements and test hooks all still stand), `packages/web/README.md`, and the code in `packages/web/src`.
2. The reference for taste, READ-ONLY (never edit, never copy code or files from it): `/Users/jakekang/projects/lectern/lectern-platform/docs/design-language.md`. Read at least sections 1.1 (the bar), 2.1 to 2.10 (foundations), 3.3 (facts, not captions), 5.4 to 5.9 and 5.13 (layout, nothing floats, quiet), 8 (states), 9 (copy), 12 (don'ts), 13.1 (measure before shipping), and 19. Skim `/Users/jakekang/projects/lectern/lectern-platform/app/globals.css` to see how tokens are organized. That document is how Jake thinks about design. Take its principles and its level of rigor. Do not take its colors, typeface, component names, or card model: Lectern is calm business software, Paddock is a racing broadcast, and Paddock must have its own identity.
3. Load these skills if available and follow them: `impeccable` (run its audit and critique flows on the existing screens first), `taste-skill`, `design-motion-principles`.

## The principles to carry over (Paddock's own values, same discipline)

- **Premium, not bubbly.** A small radius ladder with a hard ceiling (Lectern's is 10px; choose Paddock's and justify it), and no pill shapes on rectangles (buttons, chips, badges, tags, inputs, tabs, toasts, cards).
- **Labels and data, never descriptions.** No eyebrows, captions, subtitles, card descriptions, helper paragraphs, or tutorial voice in chrome. The test for any line: delete it; if no data and no action was lost, it stays deleted. Set a word budget per text role and hold every screen to it. Running sentences only where a person wrote content (an agent's design notes) or where SPEC.md requires words (the one line that says what Paddock is, the copy-paste connect command, the sign-in instructions).
- **Color is spent, not sprinkled.** Neutrals carry the interface. One accent, used for the primary action and live state, about once per view. Semantic colors only for their meaning (destructive and failure; attention). Motorsport timing colors (purple for fastest overall, green for a personal best, yellow where it means caution) are reserved for timing meaning on race and telemetry surfaces and never used as decoration. The cars' own liveries are the color in the product; chrome must not compete with them.
- **No decoration on chrome.** No gradients, glass, glows, drop shadows on resting surfaces, decorative grids or dots, side-stripe borders, or icons in colored circles. The race canvas is the exception and it is content: SPEC.md requires glowing track edges, trails, tire marks, sparks and smoke. Inside the canvas, make those effects deliberate and art-directed. Outside it, none.
- **Status as a mark, not a word pill.** One glyph or shape per state with its name available to assistive tech and on hover. Model and harness labels, the unverified marker, baseline markers, benchmark markers: SPEC.md requires this information; present it as quiet typography and marks in a consistent place, not as a row of badges.
- **Nothing floats, everything is bounded.** Every section is visibly separated by a panel or a hairline. Not everything is a card: prefer rules and columns to nested boxes. No card inside a card. Widths hold steady between tabs and states.
- **One of each.** One typeface family for UI (plus a mono only where characters must align or be copied: the connect command, hashes; numerals tabular everywhere else through font features), one icon set at one stroke weight, one loader, one way to show an empty state, one way to confirm a destructive action. No emoji.
- **Motion means a state change.** 150 to 200 ms on transform, opacity, or clip-path, ending at rest. Nothing loops, pulses, breathes, or shimmers in chrome. Respect reduced motion.
- **Readable.** Size floors (nothing under 12px), contrast at least 4.5:1 for text, line lengths bounded, tabular numerals for times and gaps, alignment per column.
- **Ease first.** Jake's order: easy and obvious to use first, then premium and sleek. When they conflict, legibility wins.

## Two surfaces, one language

- **App chrome** (home, garage, entry detail, standings, workshop, sign-in, navigation, dialogs): quiet, exact, dense where data is dense. This is where the discipline above applies most strictly.
- **Broadcast** (the race view and its overlay: timing tower, minimap, lap counter, fastest-lap moment, playback bar): this is Paddock's signature and the thing people will clip and share. It should look like a designed broadcast graphics package, with a point of view: a deliberate type treatment for positions, codes, and gaps; a strict grid; restrained animation on position changes; the timing colors used exactly as timing uses them. It can be bolder than the chrome but must be just as disciplined. Study real motorsport broadcast and timing-screen graphics as a genre, then make Paddock's own; do not imitate any specific series' package, logo, or typeface.

## Paddock's identity (decide and write down)

Choose a palette, a typeface, a radius ladder, a spacing scale, and an icon set for Paddock, with a short rationale for each, and write them as tokens. Constraints: dark and high-contrast (SPEC.md); neutrals that are not the default blue-black; an accent that is not neon lime or the generic purple-to-blue gradient; colors defined in OKLCH as CSS custom properties with role names (never raw values in components); fonts bundled from npm, nothing fetched at runtime. Consider what "paddock" evokes (pit lane, tarmac, tire rubber, timing screens, pit boards, scrutineering stickers, race numbers) and let that inform the choices without turning into costume.

## Deliverables

1. **`packages/web/DESIGN.md`**: Paddock's design language. Tokens (color roles, type scale with floors, radius, spacing, elevation, motion), the two surfaces, component rules (buttons, inputs, tables and rows, tabs, panels, dialogs, toasts, marks, empty, loading, and error states), the copy rules with the word budget, a don'ts list, and a "not done until" checklist. Rules, with reasons. This is the page a later contributor reads before touching the UI.
2. **An audit, before changing anything**: screenshot every screen and state as it is now (fixture mode, 1440x900 and 1280x720; and the live-mode screens: signed-out, garage, standings, workshop) into `.tmp/web-screens/design-before/`, look at each one, and list every violation of the principles per screen. Keep the list in your report.
3. **Tokens and primitives** implemented to DESIGN.md, then **every screen restyled** to them: home, garage, entry detail with build history and telemetry charts, standings, live workshop, the race view and overlay, the signed-out screen, the integrity banner, dialogs and confirms, empty, loading, and error states. Charts follow the same language (one series color unless a second carries meaning, labeled axes, no chart junk).
4. **Guard tests** that keep it that way, in `packages/web/test/`: source and stylesheet scans that fail on raw color values outside the tokens file, radii above the ladder or pill shapes on rectangles, gradients or shadows outside the allowed list, banned loop animations, emoji in UI strings, text under the size floor, and a second typeface. Lectern has guards like these; they are how a design language survives.
5. **After screenshots** of the same set into `.tmp/web-screens/design-after/`. Look at every one. Then do at least two more rounds: critique your own after-screenshots against DESIGN.md as if you were reviewing someone else's work (list what still reads as generated, generic, cluttered, or misaligned; measure alignment, spacing, and contrast rather than eyeballing), fix, re-shoot.

## Hard constraints

- **A design pass changes no behavior.** Routes, data flow, the `DataSource` interface, validation, playback, determinism of seek, keyboard shortcuts, `window.__paddock`, and every `data-testid` stay exactly as they are. If a test asserts on visible text you are removing (a caption, a badge word), keep the fact available (an accessible name, a title, a mark with an aria-label) and update only that assertion; list each such change in your report.
- Every item on SPEC.md's visual checklist for the race view must still be plainly visible after the pass, and render time must not regress (re-measure p95 with 8 cars and the 10-lap stress replay).
- Accessibility: focus visible on every control, names on icon-only controls, contrast as above, reduced motion respected.
- You own `packages/web/**` only. No new runtime network requests. No behavior changes hidden in the restyle.
- All of these pass at the end: `pnpm format:check`, `pnpm lint`, `pnpm typecheck`, `pnpm build`, `pnpm test`, the Playwright suite in `packages/web/e2e`.
- Every shell command: `source scripts/env.sh && ...` from the worktree root. Commit small and often on `track/web`, plain human messages, no AI attribution. Never push. Leave no dev servers or browsers running.

## Final report

1. The identity you chose (palette, type, radius, icons) and why
2. The audit: violations found per screen, and what you did about each
3. What changed, screen by screen, with the before and after screenshot file names you compared
4. Your self-critique rounds: what you still found wrong each time and fixed, and what you would still improve
5. Test assertions changed because visible text changed, each with the reason
6. Measured results: contrast pairs, frame times, test results
7. Anything you need from the server or shared package
