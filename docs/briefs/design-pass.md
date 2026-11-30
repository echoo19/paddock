# Brief: the design pass on both bundles (frontend)

2026-11-30. Jake looked at both embedded bundles on his post and said they "look and feel way too vibecoded". Read SPEC "Showcase" (its new "Design pass" paragraph and the amended items 1, 2 and the plain statement), "The driver lab", "Embedding", and DECISIONS.md 2026-11-30 "Design pass". The data, the figures and every rule stay as they are; the page changes.

Load the `impeccable`, `taste-skill` and `dataviz` skills before you design. The reference Jake gave is the structure of a generic SaaS analytics dashboard, but black and more premium and polished than that.

## The direction, in Jake's terms

1. **The first screen is the leaderboard.** Only a thin masthead (the Project GT3 mark, search if you keep it, and the one plain-statement label) and the leaderboard. No title, no lede, no headline strip, no "the five headline figures open as you reveal teams" line, no sample caveat, no "How it is measured", no glossary. Rows show they open through a hover highlight, a chevron and a short tooltip ("Open dashboard", "Watch replay"); no instructions in text. The leaderboard fills the first screen and fits the embed stage without scrolling: the stages are 16:10, about 992 x 620 for the showcase at the top of the post and about 736 x 460 for the inline lab (they may change slightly; design for 16:10 at those sizes and check 1600 x 1000 and 1280 x 800 too). On the showcase the race may sit behind a "Watch race" control or as a compact strip, as long as the leaderboard is the first screen.
2. **Less talking, more showing.** No paragraphs anywhere. Text is labels, units, numbers and short tooltips; definitions move into tooltips on their labels. Dashboards (a team's build, a lab entry): a row of KPI tiles (number plus sparkline), then one large primary chart, then secondary charts in a grid, and a compact activity list (radio messages, agent calls). Charts from our own data: lap time or gap across the build change by change with saboteur acts marked (after the reveal, by the reveal rule); the gap per track per entry against the reference (lab); the training loss per job, labelled as the training record and not a score (lab); the budget used (lab); accusations and suspicion as a visual (showcase). Replays: the simulation big and centred; the overlay minimal (timing tower, lap, ghost, a scrubber with event marks); the instinct network panel a visual, not prose.
3. **Style.** Jet black ground (`#000`), hairlines `#1f1f1f`, one grey for secondary text, generous spacing, tight type (keep the existing fonts). No gradients, glows, shadows or emoji. Colour only where it carries meaning: the entry tones, `#fb575d` for sabotage, the timing colours. Every chart has a hover tooltip and selective direct labels; bars start at zero. The race itself stays pixel art.

## Jake's own direction (2026-11-30, after the brief above; it overrides it where they differ)

> overall the ui/ux for the interactives is really bad. i think a panel of the cars racing, with the leaderboard (reformatted to be a lot cleaner - no car, no short "MER" or things. clicking into them should just show the dashboard with just a back button and nothing else (also remove the project gt3 logo everywhere). and then somewhere on that dashboard is a replay you can launch/view in like a popup video form and see the agent "chats"/steps as well as radio comms in a clean dashboard like way as well. EXACT same thing with the driver interactive, a whole lot less text and more clean. for driver model interactive, the main thing when clicking into an item is seeing the replay auto play of the driver vs the "ghost" standard driver.

So, for both bundles:

- **First screen:** one panel of the cars racing (the pixel race, playing) and the leaderboard beside or below it, together filling the 16:10 stage. The leaderboard is reformatted to be much cleaner: no car sprite, no three-letter codes (no "MER"), no team number; each row is the entry (model name, harness mark in its tone) and its result figures, with hover highlight, chevron and tooltip. No masthead logo: remove the Project GT3 mark everywhere. The plain statement that saboteurs act on instructions stays as one small grey label on the first screen (not a masthead), its tooltip carrying the full sentence; the reveal control stays compact.
- **Clicking a row** opens that entry's dashboard and nothing else: a back button, the dashboard. No tabs, no nav, no search bar in the chrome.
- **Team dashboard (showcase):** KPI tiles, the charts, and a "Replay" control that opens the build's replay in a popup (a modal like a video player over the dashboard): the build playing on its timeline, with the agents' steps (calls, messages, reasoning, the "chats") and the radio as clean dashboard panels beside it, synced to the timeline. The inquiry, the guess and the reveal are compact controls on the dashboard. The agent view becomes part of that popup (pick an agent to follow its steps), not a separate page.
- **Lab entry dashboard (driver lab):** opening an entry autoplays its scored race replay of the network against the standard driver's ghost, big, as the main thing; the KPI tiles and the few charts (gap per track against the reference, the training record, the budget) sit below or beside it; the agent's steps open in the same popup pattern as the showcase.
- **Far less text** on both: labels, numbers, tooltips.

### And again, the same day

> the interactives should overall just feel really sleek/premium/minimalistic with proper racing view panels and the rest being clean dashboard-like diagrams/graphs (think line graphs, pi charts, etc.) no unnecessary labels and descriptive text everywhere/anywhere. no search or top bar or logo or stuff like that

- No top bar at all, no search, no logo, on any view. A dashboard's only chrome is its back button.
- Racing views are proper race panels; everything else is clean charts (line charts, pie/donut charts, bars from zero, small multiples), each with a hover tooltip; numbers and a word or two of label, never sentences.
- The plain statement that saboteurs act on instructions is no longer visible text: it lives in the tooltip of the reveal control and in the page's description metadata (the post says it in its caption).

### Embed facts from the post (2026-11-30)

- The showcase embed at the top of the post autostarts: it loads after the page's load event under a poster, takes no keyboard focus and gets no input, so its first screen is the race already playing and the leaderboard visible, with no click and no focus.
- Stages: about 992 x 620 (top, up to 1440 wide) and 736 x 460 (inline lab); on phones both about 327 x 204. The first screens look right at all of them.
- The showcase's static title is "Project GT3". The post carries no caption under the top embed (Jake's call); the statement that saboteurs act on instructions stays in the reveal tooltip and the description metadata, and the post's own text and diagram say who was briefed.

## Rules that do not move

Offline and relative paths; no request outside the folder; no em or en dashes in our own text; the replay pauses on `visibilitychange`; keyboard and pointer (the registry and its keys); no overflow from 320 to 1920 (the width sweep test stays green); each bundle under 15 MB; the reveal gating of SPEC's table (a figure appears only once every team it counts is guessed or revealed; reveal and guess are compact controls on the leaderboard and in a team's view, never text that gives anything away); the plain statement that saboteurs act on instructions lives in the reveal control's tooltip and the page's description metadata; "where to start" is a mark on the qualifying rows with its reason in a tooltip; the five headline figures become KPI tiles at the head of the analysis view.

## How the work is split

- **Round 1, one engineer, the foundation:** the tokens (ground, hairline, the one grey, spacing and type scales) in `src/lib/theme.ts` and the styles; the shared primitives every view will use: the thin masthead with the statement label, the leaderboard row with its hover affordances, the KPI tile with sparkline, the chart frame with tooltip and direct labels (line, bars from zero, dot/strip, small multiples), the activity list, the tooltip and its label-definition pattern. Document them in `packages/web/DESIGN.md` (replace the sections they supersede). Commit and report; the lab and the showcase are then done on top of it.
- **Round 2, two engineers in parallel on top of round 1:** the showcase (leaderboard first screen, team dashboard, inquiry, analysis with the KPI tiles, the race and drive replays) and the lab (board, entry dashboard, steps as the activity list, race replay). Each owns its views' files; shared primitives change only by a note to the orchestrator.

Tests: the web package's unit and browser suites, updated where they assert the old first screen (the e2e tests in `tests/e2e` are QA's and will be brought to the new design after you, so list in your report every QA test you expect to break and why). Screenshots at 992 x 620, 736 x 460, 1600 x 1000 and 1280 x 800 of every changed view, looked at.

### No codenames (Jake, 2026-11-30)

> lets also make sure not to use codenames every team is literally just the model.

No team name, codename, number or three-letter code anywhere in either bundle. A team is its model, with its harness mark in its tone. Teams sharing a model and harness are told apart by their revealed condition or a neutral ordinal ("Opus 5.5 · 2"), the same in every view.

### Autostart and focus (from the post, 2026-11-30)

- Both bundles autostart when scrolled near, with no click and no focus: each first screen animates on its own (the showcase's race; the lab's race against the ghost).
- Neither bundle takes focus on load: no `autofocus`, no `element.focus()`, no `window.focus()` until the reader has interacted inside the page. Keys go to the embed only after the reader clicks into it.

### Only the replay and the board (Jake, 2026-11-30)

> yeah should literally just be the replay and the leaderboard next to it in a clean manner. also make sure its optimized for the smaller viewport that it is on the blog post

Each first screen is the race replay playing and the leaderboard beside it, nothing else: no header text, no text buttons, no tabs. Analysis is one small icon on the board's header corner (or reached from a dashboard); reveal-all lives on the dashboards and the analysis; the demonstration flag is a tiny icon with a tooltip, on demonstration bundles only. Designed first for the post's embed sizes (about 992 x 620 and 736 x 460; 327 x 204 on phones; exact sizes from the post's session).

### Exact embed sizes (measured on the post, 2026-11-30)

Iframe viewport (`innerWidth` x `innerHeight`, inside a 1px #222 border, 12px radius, overflow hidden, on #000):

- Showcase (top, autostarts): 990 x 618 from about a 1120 px window up; below, 16:10 at the column width: 911 x 569 (1024), 674 x 421 (768), 380 x 237 (430 phone), 340 x 212 (390), 325 x 202 (375), about 310 x 194 (360), about 270 x 169 (320).
- Driver lab (inline, autostarts): 734 x 458 from about a 900 px window up; phones as above.
- Always 16:10 by CSS aspect-ratio, never scaled: the page lays out at the real viewport and must respond to resize. Phones are DPR 3 (iPhone) or about 2.6: size the canvas by `devicePixelRatio`, capped near 2. Keep anything clickable or legible about 12 px clear of the corners.
- Full screen: the bare screen at its own shape on desktop (1920 x 1080, 1440 x 900, 2560 x 1440); on iPhone the bundle as a plain page (about 390 x 660 portrait, 844 x 340 landscape).
