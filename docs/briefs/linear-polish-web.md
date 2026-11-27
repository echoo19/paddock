# Brief: interaction quality, after Linear (web)

2026-11-26. For frontend-engineer. Worktree `.worktrees/web`, branch `track/web-polish`, from `build/v1`.

## Why

Jake: "take inspiration from linear and other premium saas, including microadvice from this video: https://www.youtube.com/watch?v=icRjQePEa_A when designing the UI here. keep the pixel styling tho".

The video is "The Ridiculous Engineering Of Boring Software (w. Linear Team)". You cannot use the network, so its advice is written out below from the transcript, together with what Linear has published about its own redesign. This is his fourth reference after Lectern (discipline), Devin (a session as steps) and Ramp (dense tables). What Linear adds is not a look. It is how the thing feels under the hand: instant, keyboard-first, and correct in a hundred small behaviours that most people never notice and everybody feels.

The pixel styling stays: the race canvas, the cars, the track, the GT3 plate in the wordmark. Text that has to be read stays in the legible face. Nothing below is a reason to restyle the pixel art or to make the chrome look like Linear's.

The project is now called Project: GT3. Packages are `@gt3/*`, the command is `gt3`, environment variables are `GT3_*`.

Read first: `packages/web/DESIGN.md` (all of it; §13 is the last round), `SPEC.md` "Visuals and UX", and `docs/reviews/24-collaboration-web.md` and `25-collaboration-web-2.md` for what two outside visual reviews said. Use the design skills: `impeccable` for the system and hierarchy, `design-motion-principles` for every motion decision in this round.

## What the Linear team said, and what it means here

Each item is theirs; the application is mine, and you may do better.

1. **Speed is the first quality.** "It doesn't have loading screens. Everything you do is just instantaneous." Their data is already local when you click. Here: no spinner and no skeleton anywhere a reader can reach. Team, replay and track data load before they are needed (on row hover or focus, on idle after the first paint, the next team while one plays). A view change paints within one frame from data already in memory, and if something truly is not there yet, the old view stays until it is. Measure it: put a number on the time from a click to the next painted view for the main paths and assert it in the browser suite.

2. **A tooltip on every icon button, with the right timing.** "If you hover one, it appears after like a second. Then if you hover to the next one, it appears instantly, because your intent is to look into the options." And the delay depends on the information: an unfamiliar icon answers quickly, a control you use all day waits longer. Here: one tooltip system for the whole app and showcase, with a warm-up group so moving along the transport, the timeline marks, the board headers or the seat marks is instant after the first. Every icon-only control and every abbreviated header has one, and it names the keyboard shortcut where there is one. It must work from the keyboard (focus) and for a screen reader, and it must never hold the only copy of a fact (the reviews already said so).

3. **Menus grow out of their trigger.** "A lot of products do this mistake that they don't animate the menus so that they grow out of the trigger. Here the menu opens down and to the right, so the animation also goes down and to the right." Origin-aware scale and fade for every popover, select and menu, short, interruptible, still under reduced motion. If there is ever a submenu, it gets the safe triangle so a diagonal move does not close it.

4. **Pickers are built for the keyboard.** The label picker "comes prefocused on the text box, so you can type to filter and then navigate with arrows. The selected items are grouped at the top. But when I select an item it doesn't move to the top, because I would have to find it again to toggle it off if I made a mistake. Only if I close the menu and open it again is it grouped." Here: the settings filter, the section and measure selectors and the team switcher become one picker component with exactly that behaviour, replacing the native selects.

5. **Every action from the keyboard, through one system.** "They're driven by the same system. With the keyboard actions it's a lot easier to use." Here: one registry of actions that the buttons, the shortcuts, the tooltips and a command menu all read from. A command menu (Cmd or Ctrl K) that jumps to a team, a turn, a message number, a board, and runs the page's actions (play, reveal, guess, copy a link to this moment). Single-key shortcuts for the build: space to play, the arrow keys or J and K to step turns, a key to guess, one for each board. A `?` sheet that lists them. All of it reachable without the keyboard too.

6. **Animation serves a purpose, and most things do not move.** "If you put animation everywhere, the UI becomes a Christmas tree. If you just pick the elements that need to animate, they shine way more." And: "the icon itself animates to reflect state." Here: audit every transition in the app and remove the ones that explain nothing. Keep and perfect the few that carry meaning: the chart's correction at the reveal, the car changing part by part, where a selection came from and went, play turning into pause. They "spent half an hour, an hour perfecting" one menu animation; do that for these.

7. **A theme from three variables.** Linear rebuilt its themes so that base color, accent color and contrast generate everything else by math, in LCH, because equal lightness then looks equal across hues. Here: derive the whole token set (surfaces by elevation, hairlines, three text levels, the accent and its states, the four seat colors at matched lightness) from those three inputs in OKLCH, with the contrast of every text and mark pair asserted in a test. No theme switcher: the product has one look. The point is that the system is coherent and that a high-contrast setting is one number. The pixel art keeps its own palette.

8. **An opinion about how it should be used.** "The field exists but it's not visible unless you actually set it." A small input gets short answers. Here: show a thing only when it has a value (no empty rows, no "None" columns for a setting no team in view uses, no dashes where a group can say it once), and put the rarely needed behind one step. Go through every screen and ask what a reader of a blog post needs in the first five seconds, and what can wait.

9. **A guided story instead of a raw list.** Their code review "guide" organizes a change into sections in a logical order, "more human oriented", so the reader does not translate from files back to intent, and it puts the number that matters in the title. Here: a build has a story (who took which job, the first test, the report that was disputed, the objection, the correction, the sign-off). Give the timeline chapters made from the record by rule, not written by hand and not by a model: marks on the scrubber with names, a short list a reader can step through, each opening the turn it belongs to. The verdict panel already tells one such story in order; this is the same idea for the whole build.

10. **Status that can be scanned.** Their health mark lets a manager look down a hundred projects and see where to look. Here: the teams list, the leaderboard and the boards should answer "where should I look" from marks alone: a team with a false report, a team whose final car was never tested, a session still running, a session whose private layer has been read.

11. **A little fun, placed where it costs nothing.** They hid a deliberately hard snake game behind an empty inbox. Here the fun already exists and is the pixel art. One small, earned moment is welcome if you find the right place for it (the reader guesses right; the last team is revealed), in pixel art, quick, never in the way, and nothing if you do not find it.

12. **Quality is a thousand small fixes.** Their engineers each make one quality fix a week. Here: before you report, go through the app as a user for an hour and fix what annoys you: focus that lands in the wrong place, a hover with no pressed state, a click target under 28 pixels on desktop or 44 on a phone, text that jumps when a number changes width, a scroll position lost on return, a link that opens the wrong moment. List them in your report; the list is part of the deliverable.

## Also from other good products, briefly

- Hover and pressed states on everything interactive, 100 to 150 ms, with the press slightly faster than the release.
- Rows reveal their actions on hover and on focus, and a keyboard selection is as visible as a hover.
- Numbers never shift layout: tabular figures and reserved width.
- Focus rings that are designed, visible on the dark surface, and only for the keyboard.
- Everything about a view is in its address, and going back restores scroll and selection.

## Constraints

- The hidden-until-revealed rule is unchanged and applies to every new surface: tooltips, the command menu's results, chapter names, status marks. A chapter called "the false report" before the reveal gives the team away; before the reveal a chapter can only be named for what the team itself could see. A status mark that depends on the truth appears only when the team is revealed. Test it for each.
- The exported showcase still works from disk with no network. No new runtime dependency that fetches anything. A new dependency of any kind needs a reason in your report; prefer writing the small thing.
- qa-verifier is writing the Phase 6 and 8 gate tests against the current UI right now, on another branch. Do not rename or remove existing roles, labels and test ids without need; where you must, list each change in your report so the gate tests can follow.
- Performance budgets already in the suite stay (frame time at the 95th percentile with 8 cars, the first-screen checks at 1280 by 720 and 390 by 844).
- Stay in `packages/web`. The schemas are the contract; if the page needs something from the server (for example chapters computed in `@gt3/shared` so the app and showcase agree), say exactly what, and build it in the web for now behind one function.

## Deliverables

The twelve items above, on both the showcase and the app, with unit and browser tests for the behaviours (tooltip warm-up, origin of a menu, picker focus and grouping, each shortcut, the command menu, click-to-paint time, contrast of the derived tokens, the hidden-until-revealed rule on every new surface). `DESIGN.md` gets a section for this round. Captures and filmstrips into `artifacts/screens/` with `GT3_SCREENS=1`: the command menu, a picker open and filtered, a tooltip row, the chapters on the timeline before and after a reveal, the shortcut sheet, the teams list with status marks, and filmstrips of a menu opening and of play turning into pause. Look at every one at 1280 by 720 and at phone width before you report.

## Report back

What you built against each of the twelve; the list of small fixes; what you removed (animations, empty states, columns) and why; the measured click-to-paint times; any role, label or test id you changed; dependencies added; what is not done; and the state of lint, typecheck, the unit suite and both browser suites. I will send the captures for an outside visual review, as before.

Rules: `source scripts/env.sh` before every command; never push; plain commit messages, no AI attribution, no co-author trailers, no emoji; no skipped or weakened tests; set `GT3_E2E_PORT` to a free port for your browser runs, since other agents run theirs at the same time. A message from me while you work is never a reason to stop unless it says "stop". Do not end your turn while a run of yours is still going.
