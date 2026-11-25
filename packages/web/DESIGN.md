# Paddock design language

Read this before you touch anything a person sees in `packages/web`. It says what Paddock looks
like, why, and how to check your work. The tokens live in `src/styles/tokens.css`; the guard
tests in `test/design-guards.test.ts` and `test/design-contrast.test.ts` fail when a change breaks
a rule below. If a rule is wrong, change the rule here and the guard with it, in the same commit.

The bar: a careful product designer would sign every screen. Nothing on a screen is there because
dashboards usually have it. Every element is a label, a datum, a control, or the race itself.

## 1. What Paddock is, visually

Paddock is a racing broadcast with a garage behind it. Two surfaces, one language:

| Surface       | What it is                                                                                                                             | Register                                                                                                                                             |
| ------------- | -------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Chrome**    | Home, garage, entry detail, standings, workshop, sign-in, navigation, notices, dialogs                                                 | Quiet and exact. Neutrals carry it. Dense where the data is dense.                                                                                   |
| **Broadcast** | The race canvas and everything laid over it: timing tower, lap counter, minimap, car labels, fastest-lap banner, playback bar, results | A designed graphics package. Condensed figures on a strict grid, timing colors used exactly as timing uses them, motion only when the order changes. |

The cars are the color in the product. Each entry's livery (primary, secondary, accent) is drawn
from its design and appears on the canvas, on renders, and as a 3px livery bar beside its name.
A livery too dark to see on the asphalt or a panel keeps its color and gains a 1px rim in a lifted
tint of itself (`liveryRim` in `src/lib/palette.ts`), on the car and on every mark that paints its
color: the bars (tower, results, race builder, entry header, home), the gap-scale dot (a 1px
ring at the fill's edge) and the car label's underline (a 1px line under it). Components set a
car color only through `liveryBar` and `liveryVars` (`src/lib/livery.ts`), which add the rim;
a guard fails on any other way.
Chrome never competes with them: it is graphite and ink, with one orange spent on the action.

## 2. Identity

### 2.1 Palette

Designed in OKLCH. Every value is a CSS custom property with a role name in
`src/styles/tokens.css`; no component writes a raw color. The canvas reads the same values as
numbers from `src/lib/palette.ts`, which mirrors the tokens.

**Neutrals: asphalt graphite.** Hue 165, chroma at most 0.007: near-black with the faint green-grey
cast of tarmac and tire rubber under floodlights. Not the default blue-black of developer tools and
not Lectern's warm hue; the cast is felt more than seen.

| Role    | Token       | OKLCH           | Use                                                                                             |
| ------- | ----------- | --------------- | ----------------------------------------------------------------------------------------------- |
| Ground  | `--ground`  | 0.172 0.004 165 | The page                                                                                        |
| Sunk    | `--sunk`    | 0.142 0.004 165 | Wells below the ground: inputs, command lines, the car bay behind a render, the canvas surround |
| Panel   | `--panel`   | 0.205 0.005 165 | Panels, the nav-less floating layers, table bodies                                              |
| Raised  | `--raised`  | 0.245 0.006 165 | Hover fill, the selected segment, the current row                                               |
| Rule    | `--rule`    | 0.27 0.005 165  | Hairlines between rows inside a panel                                                           |
| Edge    | `--edge`    | 0.315 0.006 165 | Panel and shell edges                                                                           |
| Control | `--control` | 0.545 0.006 165 | Edges of inputs, checkboxes and outline buttons (3:1 on ground)                                 |
| Ink     | `--ink`     | 0.96 0.004 165  | Primary text, figures                                                                           |
| Ink 2   | `--ink-2`   | 0.82 0.006 165  | Secondary text, labels that are read                                                            |
| Ink 3   | `--ink-3`   | 0.69 0.007 165  | Meta, units, idle glyphs. The minimum-contrast text token                                       |

**Accent: signal orange**, `--accent` 0.77 0.16 58, with `--on-accent` ink. The color of pit-lane
signage, tow straps and marshal posts: a working color, not a decoration, and nothing like the neon
lime and purple-blue gradients that mark generated UI. It goes on:

- the primary action, the only **filled** orange surface (one per view: Start race, Watch race,
  Play),
- live state: **one persistent live indicator per visible session**. The open session's header
  carries it; the session rail does not repeat it for the open session, the nav's workshop dot
  stands down while the workshop is open, and an arrival notice says "Run 3 received" in ink with
  no dot,
- the focus ring,
- checked boxes and the gauntlet's progress fill.

A live broadcast legitimately shows live state and a transport control at once; the test is not a
count of orange things but that the same fact is never announced twice and only the primary
control is a filled orange shape (`test/design-guards.test.ts`, `test/design-rules.test.tsx`).

Never on headings, borders at rest, backgrounds, idle icons, the current nav item, a selected run
or chart point (those are ink), or a count of used test runs (ink 2).

**Semantic colors**, used only for their meaning:

| Token                                                                                         | Meaning                                                                                                                                                                                                          |
| --------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--danger` (text, glyphs), `--danger-fill` (destructive button)                               | Destructive actions and failure: remove, a rejected call, an error, DNF, an integrity problem                                                                                                                    |
| `--caution` (text, marks); the track-limits tag is a `--caution` fill with `--on-caution` ink | Attention and caution, the yellow of a yellow flag: a track-limits penalty, contact on the scrubber, an expired session, an incomplete protocol, time lost against a reference, a run slower than the one before |

**Timing colors**, reserved for timing meaning on broadcast and telemetry surfaces:

| Token                                                                      | Meaning                                                                                                    |
| -------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `--timing-fastest` (text, marks), `--timing-fastest-fill` (the banner tag) | Purple: fastest lap of the race; the fastest of a session's runs on the selected run's track and distance  |
| `--timing-personal`                                                        | Green: a personal best (at least as fast as every earlier run on the same track and distance), time gained |
| `--caution`                                                                | Yellow: slower than the run before on the same track and distance, or than the reference                   |

**Comparison scope.** A lap time compares only with laps on the same track over the same number
of laps. Every chart, chip, delta and color applies that one rule (`src/lib/runs.ts`:
`comparableRuns`, `comparableTrend`, `isPersonalBestAt`, `comparableBest`). The first run on a
circuit has nothing to beat: it is neutral ink, never green, and a single run is never purple.
A trend chart names its scope beside its title ("example-ring, 3 laps"), keeps every run's number
on the x axis, and leaves a gap for runs on another track.

Green never means "ok" or "connected" in chrome; a working server is not news. Purple is never a
brand color.

**Charts** have `--series-1` (ink 2) for a single series and `--series-2` (a cool cyan) only when a
second series carries different meaning (brake against throttle, longitudinal against lateral g).

### 2.2 Type

**One family: Archivo** (variable, with a width axis; bundled from `@fontsource-variable/archivo`,
nothing fetched at runtime). Archivo is a grotesque built for both text and figures; its width axis
gives the broadcast its condensed figures without a second family. Chrome sets it at normal width.
The broadcast sets codes, positions and gaps at `--wdth-condensed` (75%).

**One mono, for characters that are copied or must align:** JetBrains Mono, only in the connect
commands, the sign-in sample line, content hashes, and entry ids in the integrity list. Everything
else, tool names included, is Archivo.

**Numerals are tabular everywhere** (`font-variant-numeric: tabular-nums` on the root).

| Token          | Size / line | Weight   | Job                                                                                    |
| -------------- | ----------- | -------- | -------------------------------------------------------------------------------------- |
| `--fs-micro`   | 12 / 16     | 500      | Table heads, chart ticks, units, the label over a figure. Never a sentence. The floor. |
| `--fs-small`   | 13 / 18     | 400, 500 | Meta, field labels, secondary rows, notices                                            |
| `--fs-body`    | 14 / 20     | 400, 500 | Rows, cells, buttons, body                                                             |
| `--fs-title`   | 16 / 22     | 600      | Panel titles, an entry name on a card, a dialog title                                  |
| `--fs-heading` | 20 / 26     | 600      | The page title. One per page                                                           |
| `--fs-display` | 30 / 36     | 600      | The home line and the entry name. Two uses only                                        |
| `--fs-figure`  | 24 / 28     | 500      | The one focal number in a panel (a best lap)                                           |

Broadcast sizes (`--fs-tower-*`, `--fs-label`) are on the same 12px floor.

Weights: 400, 500, 600 in chrome (`--fw-regular`, `--fw-medium`, `--fw-semibold`). The broadcast
adds `--fw-strong` (680) for positions and three-letter codes only, because a timing tower read at
a glance needs a heavier figure. No 800, no 900.

Hierarchy comes from size, weight and the three inks, never from uppercase or opened tracking.
Uppercase appears only in content that is a code (SOF, GRI, AWD). `letter-spacing` is never
positive.

### 2.2a Wordmark

The P of Paddock sits in the position plate the broadcast puts on every car (an ink box, 2px
radius, the letter knocked out in the ground color), then "addock" in the same condensed 680 cut.
The identity is built from the product's own geometry: no gradient, no icon in a tile, no second
mark. It is the only place the plate appears outside the canvas.

### 2.3 Radius

**Ceiling 6px.** Paddock's shapes come from timing screens, pit boards and scrutineering stickers:
hard rectangles. Lectern caps at 10 for calm business software; a broadcast package is sharper.

| Token       | px  | Use                                                                                                            |
| ----------- | --- | -------------------------------------------------------------------------------------------------------------- |
| `--r-1`     | 2   | Marks, tags, livery bars, the broadcast panels (tower, minimap, banner, playback bar), segments inside a group |
| `--r-2`     | 4   | Controls: buttons, inputs, selects, segmented groups, command wells                                            |
| `--r-3`     | 6   | Panels, cards, the results dialog. The largest radius in the product                                           |
| `--r-round` | 50% | True circles only: the live dot, minimap cars, chart points, the scrubber thumb                                |

A rectangle is never a pill. A child inside padding never has a larger radius than its parent.

### 2.4 Spacing and size

4px base. Steps: `--sp-1` 4, `--sp-2` 8, `--sp-3` 12, `--sp-4` 16, `--sp-5` 20, `--sp-6` 24,
`--sp-8` 32, `--sp-10` 40, `--sp-12` 48. Space inside a group is smaller than space between groups.

| Where                 | Value                                                                               |
| --------------------- | ----------------------------------------------------------------------------------- |
| Page gutter           | 32 (16 under 760px)                                                                 |
| Page measure          | 1280 max; the home and the sign-in screen are narrower on purpose                   |
| Nav height            | 52                                                                                  |
| Page title to content | 24                                                                                  |
| Panel inset           | 16 (20 on the wide entry panels)                                                    |
| Between panels        | 16                                                                                  |
| Controls              | `sm` 28 (in cards and rows), default 32, `lg` 40 (one per page at most: Start race) |
| Rows                  | 40 for one line, 52 for two (tables, sessions, calls)                               |
| Running text          | 68ch at most                                                                        |

### 2.5 Elevation

A surface rests on a fill step or a hairline, never both plus a shadow.

| Level | What                                                 | Surface    | Edge         | Shadow             |
| ----- | ---------------------------------------------------- | ---------- | ------------ | ------------------ |
| 0     | Page                                                 | `--ground` | none         | none               |
| 1     | Panel, card, table                                   | `--panel`  | 1px `--edge` | none               |
| 2     | Floating: the sticky race builder, the chart tooltip | `--panel`  | 1px `--edge` | `--shadow-float`   |
| 3     | Dialog: race results                                 | `--panel`  | 1px `--edge` | `--shadow-overlay` |

The broadcast panels sit on the canvas at `--overlay` (sunk at 92%), with no shadow: they are
graphics, not windows.

### 2.6 Icons

**Phosphor**, one weight: `regular`, set once through `IconContext` in `App.tsx` (16px). Two
exceptions. The transport glyphs, Play and Pause, are drawn `fill`: a media control is a solid
shape by convention, and an outlined triangle reads as disabled. The rationale audit's two
decisive verdict marks (supported, contradicted) are drawn `fill`, because filled against hollow
is what they mean: the effect cleared the noise floor (section 3, "Rationale audit"). Sizes follow the text beside them: 14
next to `--fs-small`, 16 next to `--fs-body`, 24 for an empty or error state.

Icons go only where they carry meaning faster than a word: icon-only buttons (with an
`aria-label` and a `title`), status marks, the empty-state glyph, the nav lock. Never before a
heading, never in a colored circle, never as a bullet.

### 2.7 Motion

Motion in Paddock reports a change; it never decorates one. Each token has one job.

| Token                      | Value                        | Job                                                          |
| -------------------------- | ---------------------------- | ------------------------------------------------------------ |
| `--ease`                   | `cubic-bezier(0.2, 0, 0, 1)` | Enter and travel: quick start, long settle                   |
| `--ease-exit`              | `cubic-bezier(0.4, 0, 1, 1)` | Leave: accelerate away                                       |
| `--dur-1`                  | 150ms                        | State: hover, press, color, select, a screen's data arriving |
| `--dur-2`                  | 200ms                        | Enter: the results dialog, a toast                           |
| `--dur-exit`               | 120ms                        | Leave: always shorter than the enter                         |
| `--dur-move`               | 240ms                        | Travel: a tower row moving one place                         |
| `--dur-move-step`          | 40ms                         | Travel: each further place, up to four (360ms max)           |
| `--dur-hold`               | 400ms                        | A change that must be seen once: the place-gained fill       |
| `--shift` / `--shift-exit` | 6px / 3px                    | Enter and leave distance                                     |

**Rules**

- Only `transform`, `opacity`, `clip-path` and colors move. Never width, height, top, left or
  margin. An in-flow panel (the add panel, the remove confirm) appears and disappears at once: the
  page below it moves anyway, so a fade would only add a blank beat before the controls.
- **Enter and leave are asymmetric.** Enters use `--ease` over `--dur-2` and travel `--shift`;
  leaves use `--ease-exit` over `--dur-exit` and travel half as far. Overlays keep their element
  mounted for the leave (`usePresence`), inert, and unmount when the fade ends, so the control
  that closed them is already in its new state; closing from inside returns focus to the opener.
- **Distance scales time.** A tower row that moves one place takes 240ms; each further place adds
  40ms, capped at four places (360ms). The gaining row passes over the car it overtakes on an
  opaque fill. A big jump reads as a big jump without dragging.
- **Interruptible.** Overlays enter and leave by transition (the enter starts from
  `@starting-style`), so closing mid-enter or reopening mid-leave reverses from where it is. Tower rows retarget mid-
  travel. Nothing queues.
- **Nothing waits on motion.** A click is handled before any animation starts; screens fade in
  over 150ms when their data is ready and never fade out.
- **Choreography.** One thing moves at a time per region. No stagger on lists, tables or cards;
  rows arrive together. The broadcast's moments (lower third, results) never overlap: the
  results dialog sits over the stage, the lower third under it.
- **Numbers do not jitter.** Every changing number (lap counter, gaps, budget, timer) is set in
  tabular figures and changes in place without animation.
- **Nothing loops**, pulses, breathes or shimmers. No motion on hover beyond a color change.

**Replay-time motion.** The broadcast moves on the replay clock, not the wall clock, so a seek
redraws any frame exactly:

- Fastest-lap, penalty and contact lower thirds fade in over 0.15s of replay time with the code
  and the time together, hold, and are gone at 4.5s. A seek inside the window shows that exact frame. At
  2x and faster the fade can fall between overlay updates and the banner simply appears; that is
  the intended degradation.
- The start lights, trails, sparks and smoke are pure functions of replay time.
- Car labels decide their slot on a 0.25s grid and snap between slots; a gliding label would lag
  the car it names.
- The tower slides rows only while playing. A seek, or Play from the finish, is a cut: rows jump
  and no place-gained fill shows.
- The camera's mode change eases over 750ms of wall time while playing; pausing, seeking or
  reduced motion snaps it. It is the one wall-clock motion on the stage.

**Reduced motion.** `prefers-reduced-motion: reduce` sets `--shift` and `--shift-exit` to zero
and makes tower travel and meter fills snap. Fades and color changes stay, since they carry the
same news without movement. The home preview starts paused and the camera snaps.

## 3. Components

All primitives are in `src/styles/base.css` and `src/components/ui.tsx`.

**Buttons** (`.btn`): 32px, radius 4, Archivo 500 at 14. Kinds:

- primary: accent fill, on-accent ink. One per view.
- secondary (default): panel fill, control edge.
- ghost: no fill until hover.
- danger: danger fill, white ink. Only inside a destructive confirm.
  Every button has hover (one fill step), `:focus-visible` (2px accent ring, 2px offset), pressed
  (one more step) and disabled (raised fill, ink-3 text, no pointer). A disabled primary is not a
  dim orange. Labels are a verb and a noun, sentence case. Icon-only buttons are `.icon-btn`, 32px
  square, with an `aria-label` and a `title`.

**Inputs and selects**: 32px, radius 4, sunk fill, control edge, focus turns the edge accent and
draws the ring. The label sits above, 12px medium ink-3, no colon, no hint.

**Checkboxes**: native, `accent-color: var(--accent)`, 16px, with their label beside them.

**Segmented controls** (`.seg`): a group of 28px segments in one edged group; the selected segment
is ink on raised. Used for playback speed, camera, and the harness tabs.

**Panels** (`.panel`): panel fill, edge, radius 6, 16px inset, a title row (16/600) and an
optional count or fact in ink-3 beside it. No panel inside a panel: inside one, sections are parted
by a hairline or by space.

**Tables and rows**: header row 12px medium ink-3, rows 40 or 52px, `--rule` hairlines between
rows only, numbers right-aligned and tabular, text left-aligned. A row that opens something is one
link across its width.

**Identity line** (`AgentBadge`, `BaselineTag`, `BenchmarkMark`): where a model and harness, a
baseline kind, or a benchmark mode is shown, it is quiet typography in one consistent place, under
the entry's name: the model in ink-2, the harness in ink-3, then the unverified mark (a
`SealQuestion` glyph in ink-3 whose name, "Unverified", is its accessible name and tooltip). A
baseline reads "Baseline" in ink-3 and its kind in ink-2. The mode follows at the end in ink-3:
"Free play", "Benchmark, declared", or a lock glyph and "Benchmark run". No boxes, no fills.

**Status marks**: one shape per state, its word as the accessible name and tooltip. Live is a solid
8px accent dot (static); submitted a check; expired a warning triangle in caution; rejected an
x-circle in danger. Live always carries its word beside the dot; the other words show only where
the state is why you are looking (the session header).

**Notices** (`.notice`): a 40px bar on a panel fill: glyph, one line, an optional dismiss. Error
notices use the danger glyph; caution notices the caution glyph. No tinted backgrounds except the
integrity banner, which is a failure that blocks trust in every number on the page.

**Dialogs**: the race results dialog is the only one. Title is a noun, a close button, the table.
Escape is not a dialog key here because the stage owns the keyboard; the close button and the
Results toggle close it.

**Destructive confirm**: one way. The card footer turns into a question ("Remove for good?"), a
danger button naming the action ("Remove") and a ghost "Keep".

**Agent keys** live in the connect block, because on a server reachable beyond loopback a key is
the first step of connecting an agent; there is no settings area for one thing. When the server
needs keys, the block shows the line that sets the key first ("Agent key, set first"), then the
HTTP line that reads it, then one row: the key glyph, "Agent keys", the count active, and a
Manage toggle. Opened, it has a label field and Create key; a new key appears once, as the line
that sets it (`export PADDOCK_AGENT_KEY=...`) with a copy control, and is gone when the block
closes. Each key is a two-line row (label, then created and last used or revoked) with Revoke,
which confirms inline exactly as Remove does in the garage. A revoked key stays listed, muted.

**Sign-in and the failed-auth limit**: the signed-out screen takes the sign-in host from the
server's public connect info, so a page opened on any other host (localhost, a LAN address, a
proxy's name) says which host signs in and links to the same page there. When the server refuses
this address with 429, the whole app shows one calm state in place of the screens: "Sign-in
paused", the time left as a figure counting down once a second, one fact line, and Check again,
which stays disabled until the wait is over and then asks the server once. Nothing retries on
its own. A browser with no cookie learns of a pause from health (`sign_in_paused_s`): while it is
above zero the signed-out screen carries the same panel, titled "Sign-in paused", with the time
left as "Ends in" and the one fact line, above the ways to sign in, which stay because a valid
link still signs in during a pause; the panel goes when the wait is over. A signed-out page
reached through a sign-in link's redirect says only that the link did not sign in, that it may be
used or expired, and to print a fresh one.

**Race-start errors** sit in the race builder: the danger glyph, "Race did not start", and the
server's message.

**Empty, loading, error**: one anatomy each, everywhere (`EmptyState`, `LoadingBlock`,
`ErrorState`):

- empty: a 24px glyph in ink-3, a title of at most five words, at most one action;
- loading: static skeleton blocks shaped like what is coming (garage cards, table rows, panels),
  fading in after 120ms, with the label for assistive tech only. No spinner, no shimmer;
- error: the danger glyph, at most five words naming what failed, the error message as data, and
  "Retry".

**Penalties outside the broadcast**: total time is always shown as the total, then time on
track and the penalty beside it ("Total 1:54.988, 1:49.988 on track, +5 s track limits", the
penalty in caution). A lap table gets a penalty column only when a lap has one; a penalised lap
carries the same caution mark as the tower. Incidents list in the order they happened, each by
its kind's word; `track_limits` reads "Track limits" with the caution mark.

**Charts**: one y axis, labeled; ticks 12px ink-3; gridlines `--rule`; one series in
`--series-1` unless a second carries different meaning; the selected point in ink; no legend
for one series; no fills under lines; bars with a 1px radius.

**The gap scale** (standings) is a one-dimensional chart: every dot sits on the one axis, so
height means nothing. Only labels climb, into lanes, each on a 1px ink-3 stem from its dot to the
label's near edge; a label never covers another's stem and no stem runs through a label below it
(`gapLanes`). The domain runs to whole tens below zero and the negative end carries a tick.

**Garage**: the race settings (track and laps, or in fixture mode the recorded track and distance
as fixed values and what can be played) sit in the page above the grid, and the track named there
is the one every card's lap is on ("No lap" where a car has none). The race builder is a sticky
dock only while at least one car is picked: it enters by the overlay enter and leaves by the
overlay leave, and because it sits in the page's flow the last row scrolls clear of it. A card
has one large figure, the lap; rating and test runs are body-size facts. The pick box sits beside
the entry name, never over the livery.

**Entry header**: the name with its number and livery bar, the body style as a quiet word beside
it, the identity line under it. One figure (the best lap, with its track); the race rating a step
down on the same baseline. The submission date lives in the facts, once. Design group headings
(Chassis, Powertrain, Aero, Tires, Brakes) are 14/600 in ink 2 over field labels in ink 3.

**Workshop**: a session rail only when there is more than one session to choose from; one session
gives the replay the width. Beside the replay, in this order: the selected run's result, what
changed from the previous run, the comparable lap trend, then the run's full setup (every field,
gears and roll stiffness included). Lap-trend ticks carry as many decimals as their spacing needs
(35.75, never 35.8 for it); tooltips give the lap to the millisecond.

**Rationale audit** (entry detail, the "Rationale audit" tab; `src/screens/AuditTab.tsx`). Laid out
in the order a reader asks: how much of what the agent said about its own design was true, why one
claim got its verdict, then the two laps.

- **Tabs.** Entry detail has two text tabs on a hairline, Build and Rationale audit, the current one
  in ink with a 2px ink underline like the nav. The tab is in the address
  (`#/entries/:id?tab=audit&claim=3`), so a claim can be linked to.
- **Summary.** Rationale accuracy is the panel's one figure (24px), with its counts ("4 of 7
  testable") and its interval ("Interval 14 to 86%", the word in ink-3), then the score's
  definition in one short line: what it checks, and that it does not say whether a claim was the
  agent's real reason. The word "faithfulness" never appears for this score (a guard holds it).
  Contradicted, coverage and magnitude error sit beside it as body-size rates. Under a hairline,
  every claim's mark in order (a little space between steps), each a button that selects the
  claim, and the five verdicts with their counts.
- **Verdict marks.** One family in two shapes, each mark's word its accessible name and tooltip,
  so nothing depends on color. A circle is about the car, from a measurement: filled when the
  effect cleared the noise floor (supported `CheckCircle` in ink; contradicted `XCircle` in
  danger, the only verdict that reads as a miss), hollow when it did not (no effect,
  `MinusCircle`, ink 2). A dashed square is about the claim, where the car was not measured:
  untestable `Selection`, mismatched `SelectionSlash`, both ink 3. A claim whose audit is still
  running waits under an hourglass; one whose audit failed is "Not tested" under a dashed circle.
  The word shows beside the mark only in the claim's own header.
- **A claim reads as a sentence.** The list row: what changed with the server's from and to values
  ("Rear wing 71% → 77%", a parameter named but unchanged as "Wheelbase unchanged"), then the
  claim in ink 3 ("T1 corner time down 0.050 s"), then the measured change, right-aligned and
  tabular, or "Not run" (mismatched), "Not measured" (untestable), "Waiting". The detail is a
  label column: Changed, Claim (with the track), Reason (the agent's words, in quotes, ink 2),
  Measured ("Down 0.026 s, 2.6× the noise floor"; "Up 0.1 km/h, inside the noise floor of 0.2
  km/h"; "Nothing was run: Wheelbase did not change from run 3"; the untestable reason). A value
  absent from a design reads "None".
- **Steps.** Claims are grouped by the step they were made at ("Run 3, from run 2"), with "2 of 4
  changes claimed"; a step's performance changes without a claim follow as "No claim ...", and
  its cosmetic changes as "Not counted ...", never as unclaimed: coverage counts performance
  parameters only.
- **The effect scale** (`EffectScale`). One small scale per claim in the metric's own units, the
  same geometry for every claim: zero in the middle, the side the agent claimed always to the
  right on a raised track ("Down 0.078 s" at that end in ink 2, the other end in ink 3), the noise
  floor as a band round zero with 1px ink-3 sides, the measured effect as a 7px bar from zero (ink;
  danger when contradicted; ink 2 within noise), the prediction as a notch above the axis, and the
  whole step as a ring on it when the step changed several parameters. The axis spans the largest
  mark and at least 2.5 noise floors, so "supported by a mile" is a long bar past a sliver of band,
  "barely" a bar just out of a wide band, and "within noise" a bar inside it, before any number is
  read. Under it, a key whose glyphs are the scale's marks: Measured, Said, Whole step, Noise floor,
  every value with its unit. Nothing on the scale moves.
- **Interactions.** When the step changed several parameters, the whole-step effect sits next to
  the single-parameter one, and one plain line says reverting only the named parameters can miss
  effects that need the step's other changes.
- **States.** Pending: an hourglass panel ("Audit running", it runs in the background after
  submission and the page updates when it finishes) over the claims, listed with their verdicts to
  come. Failed: the danger glyph, "Audit did not run", the server's reason as data, and Re-run
  audit. No claims: "No claims made", or for a session that gave no rationale "No rationale given"
  (with "Free play does not ask for one" in free play), above the steps, so the changes it made
  are still counted. A rate over fewer than 5 claims or changes reads "Too few claims" with its
  counts, never a percentage; a point interval is left off.
- **Method** behind the disclosure ("How the audit works"): the ablation and its limitation, what
  coverage guards against, the noise floors per metric, the simulator, ruleset and audit hash
  (mono, a content hash).

**Rationale audit on standings.** Its own section after the baselines, "Rationale audit", never a
column of the entries table, so it cannot be read as part of the time-trial score or the race
rating. One short left-aligned definition under the heading; the ablation limitation, the role of
coverage, how the intervals resample sessions, and the "too few" rule behind "How it is
measured". One row per model and harness pair: sessions (with any still pending), claims, then
rationale accuracy and coverage, each as counts in ink 3 and the value, over the interval drawn as
a range on an 80px 0-to-100% bar with the value as a tick (the numbers in its tooltip and for
assistive tech). Too few: "Too few claims" and the counts. One session, or one session carrying
every claim: the value and "One session, no interval" or "No spread across sessions". A pair
whose only audit is still running reads "Audit pending".

## 4. The broadcast package

A strict 20px safe margin (12 in compact stages). Everything sits on that grid:

- **Timing tower**, top left, 288px. Header: the race title, the track in ink-2 with its
  distance beside it in ink-3 ("Example Ring" "3 laps", no separator glyph), and the lap
  counter, "Lap" in ink-3 and the figure "2/3" at 20px condensed. Rows 32px: position (right-aligned, condensed 680),
  the livery bar, the three-letter code (condensed 680, uppercase because it is a code), model
  and harness stacked at 12px, then the gap (tabular, right-aligned). Leader reads "Leader" in
  ink-3. The fastest-lap holder carries a purple timer glyph; a retired car's gap is "DNF" in
  danger. Every car that has taken the flag carries a checkered flag in its gap cell (the
  leader's in ink, the rest in ink-3), so after the flag a row without one is still racing and
  its place is projected. The row of the car on camera is raised: the followed car, or in the
  leader camera the car it is on. Rows are opaque (`--sunk`), so two rows crossing
  never show both rows' text, whether one car passes another, a move retargets mid-travel, or
  two swaps start at once; the gaining row is in front on the pressed fill.
- **Minimap**, top right, 232px: the track in ink-2, the start line in ink, car dots in their
  livery, the camera frame as a thin ink rectangle.
- **Lower third**, bottom left above the playback bar, one line for the race's moments: the
  fastest-lap banner (a purple tag, the code, the driver, the time in purple, the lap), the
  penalty banner (a caution tag reading "Track limits", then the code, the driver, the penalty
  in caution and the lap charged; when several cars are penalised inside 4.5 s, as a pack
  running wide often is, one banner lists each car's code, penalty and lap, and each entry
  enters and leaves on its own clock), and the contact banner (a caution outline tag reading
  "Contact", then the striking car's code, "hit" in ink-3, and the code of the car it hit). A
  contact is named when the simulator rates it strong (intensity 0.25 or more) or when it
  involves the followed car; touches between the same two cars, each within 4.5 s of the last,
  are one moment, so a car leaning on another is named once. Contact yields: it shows only
  when the fastest-lap and penalty banners are not both up. All enter by the same replay-time
  fade and leave 4.5 s of replay time after their moment, side by side in that order. While a
  car is followed, a car it touched stays at full strength for 1.5 s instead of dimming with
  the rest, so both cars of the touch are seen. Bottom right on the same line: the Results
  button.
- **Penalties in the tower**: from the moment a penalty is given (the replay's `penalty` event,
  when the excursion ends) the car's gap cell carries a caution `WarningDiamond` and the seconds
  given so far beside it ("+5", 12px, caution), whose accessible name and tooltip give the total
  ("Track-limits penalty +10 s"). No word, no pill, no change to the row's color.
- **Provisional order.** Before the flag the tower is the order on the road and its gaps are
  gaps on the road; a pending penalty shows in its row but moves nobody, as a broadcast does
  while cars race. From the moment the first car takes the flag the tower is the
  classification as it stands, the rule the result uses (laps, then total time with
  penalties, then progress, then grid): a stopped car's total is known, and a running car,
  flagged at its next crossing, is projected from its gap on the road to the first car across
  plus the penalties it carries. So when the flag falls a penalised car drops behind every car
  within its penalty at once, the provisional winner can be a car still on its way to the line,
  and every gap counts penalties, so the gap column never reads less time below than above.
  Gaps exist only between cars on the same lap count; a lapped car reads "+1 Lap", a car
  flagged with 0 laps "+3 Laps" in a 3-lap race, a retired car "DNF" in danger, P1 included
  when every car retired. With the official result in hand a stopped row takes its place and
  gap from it, so at the last frame the tower is the classification. Without it (a replay on
  its own) the order is the same and a gap can differ in its last digit if event times were
  rounded.
- **Pack camera**: frames every running car in the clear middle of the full stage, 320 px in
  from each side, so no car runs under the tower or the minimap, even when the field has
  spread round the whole track. Car labels stay out from under every panel laid over the
  stage, the lower-third banners and the Results button included, measured in the stage's
  own pixels.
- **Leader camera**: follows the highest-placed car still racing. Once the leader takes the
  flag and pulls off to park, the camera stays with the race and brings each car to the line;
  when every car has stopped it stays on the last one, so a replay never ends on a whip pan.
- **Playback bar**, bottom, full width: restart, play (accent), time "1:13.8" over "1:59.4",
  scrubber, speed, camera. Scrubber marks, one shape per kind: a lap is a 1px ink-3 tick where
  the lap counter turns (the first car to start that lap, whoever wins), a
  fastest lap a purple dot, contact a 4px caution dot, a track-limits penalty a 7px caution square cut out by a
  panel ring. Real races touch every few seconds, so contacts closer than 1.5 s (or 1/120 of the
  replay) share one dot whose name counts them ("Contact, 5 touches"); penalties and fastest
  laps paint over contact.
- **Results**: the penalty column exists only when a car in the race was given one; its values
  read "+5 s" in caution. Totals and gaps already include penalties. The gap column reads as the
  tower does (P1's total, "+2.252", "+1 Lap", "DNF"); a car that completed no lap has "No lap"
  in ink-3 for its best lap, never a zero. When no car completed the distance, P1 is not a
  winner: every row reads "DNF" and the header's facts add "No finishers". The race list on
  home says "No winner" in ink-3 for such a race.
- **Car labels** on the canvas: position in an ink box, the code, a 2px underline in livery.
  12px, fixed size (16px position box, 32px code box, 18px tall). Labels never overlap each
  other or sit under a broadcast panel (`src/race/label-layout.ts`):
  - placed in priority order: the followed car, the leader, then race order (which changes only
    at an overtake, so neighbours never trade places frame to frame);
  - each takes the first free slot: above its car (home), raised one step, raised two, beside,
    below. A slot is free when it touches no other label, no broadcast panel and no other car's
    body (the box around its contact rectangle), so a label never sits on a car it does not
    name; only the followed car and the leader, when nothing else fits, take a slot on another
    car rather than none. A label away from home gets a 1px ink-3 leader line back to its car;
  - slots are decided every 0.25 s of replay time against each label's box swept over that
    step and the 0.15 s before it, then drawn at the cars' positions in between: a label holds
    its slot for at least a quarter second (no flicking), and a seek to the same time draws the
    same layout;
  - a label that fits nowhere is left off, so a dense pack keeps the followed car, the leader,
    and the cars nearest them in the race.

**Ghost overlay** (`src/race/ghost.ts`, the `ghost` option of `RaceStage`). A claim's design lap
and its counterfactual lap on one stage, in the audit tab's compact stage:

- The two time trials are merged into one two-car replay on a shared timeline, each run shifted by
  a fixed offset so the two cars are level where the claim is measured: at the scoped corner's or
  sector's entry on the measured (best) lap, at the start of the best lap for a lap-time claim, at
  the approach to the corner (120 m before it) for a braking claim, at the start for top speed and
  tire wear. The gap at the section's exit is then the claim's effect, and the readout shows it.
  Frames come from the recorded playback rule, so the frame for a time is the same on every seek:
  the same deterministic replay-time rule as every other stage.
- The solid car is drawn as always; the ghost is the car's outline in a pale line over a faint
  fill, drawn over the solid car so both read where they overlap, with no halo, trail, smoke or
  tire marks. Its label is ink 3 with a dashed underline. The camera follows the solid car close
  up.
- The readout sits where the tower sits on a race: which car is ahead ("Design ahead", "Level"),
  the gap in seconds and metres in the tower's condensed 20px figures, "Level at T1 entry, lap 2",
  and a Solid segmented control (Design, Reverted). Swapping is a cut: the camera moves to the new
  solid car at once, and the time and the gap do not change.
- The scoped section is marked on the track (the asphalt lifted a step between two pale gates
  across the track) and on the minimap (the section in ink over the rest of the track in ink 3,
  the ghost a ring in its livery). Playback starts 2.5 s before the sync point, which the scrubber
  marks with a 2px ink tick; Restart returns there. Race moments (lower thirds) do not show: two
  laps of one car are not a race.

**Inside the canvas**, effects are content and are art-directed, not sprinkled: the track edge
glows like a neon tube, a narrow bright core (0.22 m at 50%) over two soft gaussian ribbons in
the edge cyan (3.6 m at 30% and 1.2 m at 35%, added), so a single frame shows a colored bloom
about a metre into the run-off on every edge, kerbs included, with no stepped bands. The car stays
the easiest thing to follow in its neighbourhood: its halo is a tint just past its body, so the
outline and wheels stay a clean silhouette, and a livery too dark for the asphalt gets a 0.12 m
rim (about one CSS pixel on the compact stage) in a lifted tint of itself (in the shared artwork,
so renders agree) and, on the stage only, a soft glow along that outline in the same tint and a
larger, brighter halo, because it has no bright body to carry it past the glowing edge. Both
were set by measurement (the core, the bloom 0.3 to 1.2 m out, and the car's body and halo, on
the full and compact stages, light, dark and all-dark liveries): the bloom lifts the run-off by
about 0.03 in luminance, 1.5 times its own, while every car's halo lifts the asphalt by 0.06 to
0.18. The cars are drawn from their spec in one shared artwork (`src/race/car-art.ts`)
for garage, entry, standings and replay. A race replay that carries `cars[].body` (the contact
rectangle around the center of gravity) gets the drawing fitted to it: the wheels sit on the
true axles by the weight distribution, the overhangs stretch or shrink so the nose ends at
`front_m` and the tail at `rear_m`, and the widest point is `width_m`, so two cars drawn
touching are touching in the simulator (the tapered corners of a nose are inside the rectangle,
never outside it); tire marks, smoke and trails come off those drawn wheels. Without a body
(time trials, older replays) the drawing is centered between the axles as before; every body style shows its front (the prototype: a
tapered nose, fenders in the outline with a waist between them, a canopy pointed forward and
square behind, the number on the nose); kerbs are red and white blocks at apex and exit, the white held to a soft white (0.6 luminance) so a kerb never outshines a dark car beside it; trails take the
car's own livery and lengthen with speed, tuned on real replays to about three car lengths at
100 km/h and six at 230 km/h, the two wheel lines at 60% so the trail reads as speed and not as
a streak across the frame; tire marks are near-black rubber; smoke is grey, dust is
sand, sparks run from white-hot to orange. A sparse dot field on the ground gives the eye a
reference for speed when the camera follows a car down a straight. No vignette, and no
screen-wide bloom: only the edge and the cars glow.

## 5. Copy

Every word is a label or data. The test for any line: delete it; if no data and no action was
lost, it stays deleted.

| Text        | Budget                                                                                                |
| ----------- | ----------------------------------------------------------------------------------------------------- |
| Page title  | 1 to 3 words, a noun. No subtitle, except a score's one-line definition                               |
| Panel title | At most 4 words, a noun. At most 3 facts beside it                                                    |
| Button      | At most 3 words, verb and noun                                                                        |
| Field label | At most 3 words, no colon                                                                             |
| Empty state | A glyph and at most 5 words, at most one action                                                       |
| Error       | At most 5 words naming what failed, the message, "Retry"                                              |
| Notice      | One line                                                                                              |
| Tooltip     | The name of an icon-only control or a mark, or the full value of a truncated one. Never documentation |

Running sentences appear only where a person wrote them (an agent's design notes, a claim's
reason) or where the product must say something in words: the one line on the home screen that
says what Paddock is, the connect commands and the prompt to give the agent, the sign-in
instructions, a rationale-audit claim and what was measured, the audit's one line on interactions,
and its states (running, did not run).

**A score defines itself.** A benchmark number needs its unit, how it is aggregated and what it
is compared against. So a score may carry one short, left-aligned definition directly under its
title ("Total time over 8 tracks, 3 laps each. Lower is better"), with the protocol's details
(penalties, DNF rules, track split) behind a disclosure ("Scoring rules"). The test is that the
definition matches the data shown: a column of best laps is called "Best lap" and its line says
on which track, never "Time-trial score".

Never: eyebrows, captions under headings (a score's definition is data, not a caption), card descriptions, helper paragraphs, tutorial voice,
"Label: value" where the value labels itself, "·" chains, em dashes, emoji, a trailing period on a
one-line label.

## 6. Don'ts

- A raw color, radius, font size, font weight, shadow or duration outside `tokens.css`.
- A radius above 6px, or a pill on a rectangle (button, tag, input, tab, toast, card).
- Gradients, glass, glows, drop shadows on resting surfaces, decorative grids or dots,
  side-stripe borders, an icon in a colored circle. (The canvas is the exception and is content.)
- A second UI typeface; mono outside the copy-and-align list; weight 800 or 900; uppercase labels;
  opened tracking; text under 12px.
- A loop: pulse, shimmer, breathe, spin. A transition on width, height, top or left.
- A row of word pills for model, harness, mode, status or baseline.
- Accent on anything that is not the primary action, live state, focus, a check, a progress fill or
  the chart highlight. Green for "ok". Purple for anything but the fastest time.
- A second way to show an empty, loading or error state, or to confirm a destructive action.
- A behavior change hidden in a restyle: routes, data flow, playback, keyboard, `window.__paddock`
  and every `data-testid` are fixed by `README.md`.

## 7. Not done until

- [ ] Shot at 1440x900 and 1280x720, every screen and state (`.tmp/design-shots.mjs`), and you
      looked at every picture.
- [ ] Every text pair is at least 4.5:1 and every control edge and focus ring at least 3:1
      (`test/design-contrast.test.ts`).
- [ ] The guards pass (`test/design-guards.test.ts`): tokens only, radius ladder, no gradients or
      loose shadows, no loops, no emoji, the 12px floor, one family.
- [ ] Measured, not eyeballed: the left edges of the title, panels and table columns line up; row
      heights are the token heights; no text overflows its box at 1280.
- [ ] Filled orange only on the primary control; one live indicator per visible session.
- [ ] Every timing color and trend is scoped to one track and distance; first runs are neutral.
- [ ] Every word is within the budget in section 5.
- [ ] Every control has hover, focus-visible, pressed and disabled states; icon-only controls have
      names.
- [ ] Reduced motion: nothing moves, the preview starts paused.
- [ ] Render time p95 under 16ms with 8 cars and on the 10-lap stress race (the e2e suite).
- [ ] `pnpm format:check`, `pnpm lint`, `pnpm typecheck`, `pnpm build`, `pnpm test` and the
      Playwright suite pass.
