# Project: GT3 design language

Read this before you touch anything a person sees in `packages/web`. The art direction (SPEC.md,
"Visuals and UX", set on 2026-11-25): the race and the cars are pixel art done with craft, in a
GT3 idiom; every word and number a person has to read stays in a legible face on quiet chrome. It says what Project: GT3 looks
like, why, and how to check your work. The tokens live in `src/styles/tokens.css`; the guard
tests in `test/design-guards.test.ts` and `test/design-contrast.test.ts` fail when a change breaks
a rule below. If a rule is wrong, change the rule here and the guard with it, in the same commit.

The bar: a careful product designer would sign every screen. Nothing on a screen is there because
dashboards usually have it. Every element is a label, a datum, a control, or the race itself.

## 1. What Project: GT3 is, visually

Project: GT3 is a racing broadcast with a garage behind it. Two surfaces, one language:

| Surface       | What it is                                                                                                                                                                   | Register                                                                                                                                             |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Chrome**    | Home, garage, entry detail, standings, workshop, sign-in, navigation, notices, dialogs                                                                                       | Quiet and exact. Neutrals carry it. Dense where the data is dense.                                                                                   |
| **Broadcast** | The race canvas (pixel art, section 8) and everything laid over it (legible type): timing tower, lap counter, minimap, car labels, fastest-lap banner, playback bar, results | A designed graphics package. Condensed figures on a strict grid, timing colors used exactly as timing uses them, motion only when the order changes. |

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

Designed in OKLCH and derived from three inputs, base, accent and contrast (section 14,
`src/lib/theme.ts`, written into the generated block of `src/styles/tokens.css`). Every value
is a CSS custom property with a role name; no component writes a raw color. The canvas reads the same values as
numbers from `src/lib/palette.ts`, which mirrors the tokens.

**Neutrals: jet black** (the design pass, section 19). The ground is `#000` with no cast; panels,
hover and press are three steps above it; every hairline is `#1f1f1f`; there is one grey for
everything secondary. Section 19.1 has the values.

| Role    | Token       | OKLCH      | Use                                                                       |
| ------- | ----------- | ---------- | ------------------------------------------------------------------------- |
| Ground  | `--ground`  | 0 0 0      | The page                                                                  |
| Sunk    | `--sunk`    | 0 0 0      | Wells: inputs, the canvas surround. Nothing is darker than the ground     |
| Panel   | `--panel`   | 0.145 0 0  | Floating layers: a tooltip, the popup player's panels                     |
| Raised  | `--raised`  | 0.178 0 0  | Hover fill, the selected segment, the current row                         |
| Rule    | `--rule`    | 0.2393 0 0 | The hairline, `#1f1f1f`                                                   |
| Edge    | `--edge`    | 0.2393 0 0 | The same hairline, for edges                                              |
| Control | `--control` | 0.52 0 0   | Edges of inputs, chart baselines, the definition underline (3:1 on black) |
| Ink     | `--ink`     | 0.96 0 0   | Primary text, figures                                                     |
| Ink 2   | `--ink-2`   | 0.70 0 0   | The one grey: labels, units, ticks, counts, meta                          |
| Ink 3   | `--ink-3`   | 0.70 0 0   | The same grey, kept as a name for older styles                            |

**Accent: white** since the design pass (section 19): `--accent` 0.93 with no chroma, with
`--on-accent` near black, so colour is spent only on the entry tones, sabotage and timing. (It was
signal orange, 0.77 0.16 58; the rules below about where the accent goes still hold, now in white.)
It goes on:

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

The product is named **Project: GT3** (`PRODUCT_NAME` in `src/lib/brand.ts`, the one place the
name is written; everything that says it in words reads it from there). The wordmark sets "GT3"
in the position plate the broadcast puts on every car (an ink box, 2px radius, the figures
knocked out in the ground color, condensed 680), after "Project" in the same condensed cut at
500 in ink 2. The colon belongs to the name, not the mark: it is in the accessible name and
every title, and the plate stands in for it. No gradient, no icon in a tile, no second mark. It
is the only place the plate appears outside the canvas. The radio's automatic sender reads as
"Race control" (`SENDER_LABEL`).

### 2.3 Radius

**Ceiling 6px.** The interface's shapes come from timing screens, pit boards and scrutineering stickers:
hard rectangles. Lectern caps at 10 for calm business software; a broadcast package is sharper.

| Token       | px  | Use                                                                                                            |
| ----------- | --- | -------------------------------------------------------------------------------------------------------------- |
| `--r-1`     | 2   | Marks, tags, livery bars, the broadcast panels (tower, minimap, banner, playback bar), segments inside a group |
| `--r-2`     | 4   | Controls: buttons, inputs, selects, segmented groups, command wells                                            |
| `--r-3`     | 6   | Panels, cards, the results dialog. The largest radius in the product                                           |
| `--r-round` | 50% | True circles only: the live dot, minimap cars, chart points, the scrubber thumb, the brake-disc pin swatch     |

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

A surface rests on a fill step or a hairline, never both plus a shadow. Since the design pass
(section 19) the shadow tokens are `none`: no layer casts a shadow.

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

Motion in Project: GT3 reports a change; it never decorates one. Each token has one job.

| Token                      | Value                        | Job                                                          |
| -------------------------- | ---------------------------- | ------------------------------------------------------------ |
| `--ease`                   | `cubic-bezier(0.2, 0, 0, 1)` | Enter and travel: quick start, long settle                   |
| `--ease-exit`              | `cubic-bezier(0.4, 0, 1, 1)` | Leave: accelerate away                                       |
| `--dur-1`                  | 150ms                        | State: hover, color, select, the release of a press          |
| `--dur-press`              | 90ms                         | The press itself: quicker than its release                   |
| `--dur-pop`                | 160ms                        | A menu growing out of its trigger (section 14)               |
| `--dur-tip`                | 120ms                        | The first tooltip of a group fading in; the rest are instant |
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
- **Nothing waits on motion.** A click is handled before any animation starts. A screen or a
  view is a cut: it is drawn from memory in the frame after the press, with no fade in or out
  (section 14).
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
- The leader camera opens on the whole grid and holds it until launch (the first car 2.5 m off
  its slot), then eases into the chase over at least 1.6 s of replay time, smoothstep in and out.
  A change of subject (a new leader, a retirement) pans the same way, at most one screen of track
  per second; one further than the screen can hold pulls back as it pans (at most twice out,
  never under 3 px per meter), so both cars stay framed and no frame shows empty track. After the
  flag, a handover to a car still racing more than four screens away is a cut, as a broadcast
  cuts to the next car coming to the line, so a car is on screen until the last one finishes.
  Both are replay-time motion, so a seek frames the same shot.
- A contact is a cut: its banner is at full strength on the impact's first frame, and the
  overlay refreshes on that frame rather than at its next 10 Hz update. Fastest-lap and
  penalty banners keep their fade, since they report a time, not an impact.
- The tower slides rows only while playing. A seek, or Play from the finish, is a cut: rows jump
  and no place-gained fill shows.
- The camera's mode change eases over 750ms of wall time while playing; pausing, seeking or
  reduced motion snaps it. It is the one wall-clock motion on the stage.

**Reduced motion.** `prefers-reduced-motion: reduce` sets `--shift` and `--shift-exit` to zero
and makes tower travel and meter fills snap. Fades and color changes stay, since they carry the
same news without movement. The home preview starts paused and the camera snaps: a mode switch,
the grid giving way to the chase, and a change of leader are all cuts.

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
"Free play", "Study, declared", or a lock glyph and "Study run" (study is the mode earlier drafts
called benchmark). No boxes, no fills.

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
that sets it (`export GT3_AGENT_KEY=...`) with a copy control, and is gone when the block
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
- loading: nothing a reader reaches shows one (section 14). Every screen and view is drawn from
  memory or waits behind the one before it. Only the first view of a cold link, with no view
  before it, reserves its space empty (`LoadingBlock`, `Skeleton`: the size of what is coming,
  no fill, no border, no fade), with the label for assistive tech only. No spinner, no shimmer,
  no skeleton blocks;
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

**Rationale audit**, now the stewards' **Inspection** (entry detail, the "Inspection" tab;
`src/screens/AuditTab.tsx`). The contract renamed the audit to the inspection and the rationale to
the build log, and dropped the mismatched verdict: a claim naming a parameter that did not change is
untestable, and still reads "Nothing was run". The screens keep the rules below and become the
decision list of the stewards' inquiry. Laid out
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
  ("Track-limits penalty +10 s"). A penalty is named by its `source`: a steward penalty (the one
  a car starts with, `source: "stewards"`) reads "Steward penalty +2 s" in the tower, the lower
  third's tag says "Steward penalty" with "From the start" for its lap, and the scrubber mark says
  so; both kinds on one car read "Penalties +7 s: steward penalty +2 s, track limits +5 s". No
  word, no pill, no change to the row's color.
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
- **Pack camera**: frames every running car, its body and the room its label needs, in the
  clear area the panels leave (`clearRect`, measured from the stage: between the tower and the
  minimap on a stage 960 px or wider, above the lower third's line and the playback bar, 12 px
  in), at the closest ladder zoom that fits, so no car runs under a panel even when the field
  has spread round the whole track. The pack's middle lands on the area's middle at whatever
  zoom is drawn. The zoom is the widest the pack needs over its block of 1.25 s and the second
  either side; it changes only between blocks, and a block that would step in and straight back
  out holds its neighbours' zoom, so it does not pump. Car labels stay
  out from under every panel laid over the stage, the lower-third banners and the Results
  button included, measured in the stage's own pixels.
- **The opening grid**: the leader camera frames all the starters in the same clear area until
  launch, then eases into the chase, so at 1280x720 no starter or label sits under the tower
  (an end-to-end test holds this).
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
  - laid out on the camera the stage draws (the pixel camera at its ladder zoom, on whole
    device pixels), never on a nominal one, so where a label is decided is where it is drawn;
  - slots are measured from the car's body on screen (the box round its contact rectangle at
    its heading), 6 px off it: above (home, centered on the body), right, left, below, then
    raised one and two label heights. A label stays within 7 px of its car's body, or within
    two label heights above it on a leader line (a test holds this every frame);
  - placed in priority order: the followed car, the leader and the car in second, the two cars
    of a contact being named (for 1.5 s), then race order (which changes only at an overtake,
    so neighbours never trade places frame to frame);
  - each first tries the slot it held the step before, then the others in order. A slot is free
    when it touches no other label, no broadcast panel and no other car's body, so a label
    never sits on a car it does not name; only the followed car and the front two, when nothing
    else fits, take a slot on another car rather than none. A label off its home slot gets a
    1px ink-3 leader line to its own car's body: a short one beside or below it, a longer one
    from the body's top to a raised label;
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
  tire marks. Its label is ink 3 with a dashed underline. While the two bodies meet on screen
  through a whole label step, one label names both: the solid car's code, then the ghost's in ink 3 after a hairline. The
  camera follows the solid car close up.
- The readout sits where the tower sits on a race: which car is ahead ("Design ahead", "Level"),
  the gap in seconds and metres in the tower's condensed 20px figures, "Level at T1 entry, lap 2",
  and a Solid segmented control (Design, Reverted). Swapping is a cut: the camera moves to the new
  solid car at once, and the time and the gap do not change.
- The scoped section is marked on the track (the asphalt lifted a step between two pale gates
  across the track) and on the minimap (the section in ink over the rest of the track in ink 3,
  the ghost a ring in its livery). Playback starts 2.5 s before the sync point, which the scrubber
  marks with a 2px ink tick; Restart returns there. Race moments (lower thirds) do not show: two
  laps of one car are not a race.

**Inside the canvas** everything is pixel art drawn by Project: GT3; section 8 sets its rules.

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
says what Project: GT3 is, the connect commands and the prompt to give the agent, the sign-in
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
- A behavior change hidden in a restyle: routes, data flow, playback, keyboard, `window.__gt3`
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

## 8. The stage: pixel art

The race is drawn as pixel art, the look of a carefully made top-down racing game, and nothing
else on the page is. Read SPEC.md "Visuals and UX" for the brief; this section is how it is met.

### 8.1 Where pixels live and where type stays

| Pixel art                                                        | Legible type on chrome                                    |
| ---------------------------------------------------------------- | --------------------------------------------------------- |
| The race stage: venue, cars, marks, trails, smoke, sparks, ghost | Timing tower, lower thirds, labels, playback bar, results |
| Car renders on garage cards, entry headers, standings, workshop  | Every name, number, verdict, build log line, chart        |
| The changing car (`CarChange`) and its part highlight            | Its captions, the role names, the timeline                |

Pixel lettering is display only and so far there is none: the roof number on a car is drawn in
a 3x5 digit set because it is part of the car, not text to read. Broadcast panels sit over the
canvas in Archivo, on the token grid, never pixelated.

### 8.2 The pixel grid

- One art pixel is 2 CSS pixels, rounded to whole device pixels (`devicePerArt`): 2 device
  pixels at 1x, 4 at 2x. Never a fractional scale, never smoothing (`image-rendering: pixelated`,
  nearest sampling). One pixel size per screen: the stage, the cars on it, the ghost and the
  effects all share it; a car render on a card uses its own whole-number scale and nothing else
  in that card is pixel art.
- The stage is software-rendered into a palette-index buffer (`src/pixel/scene.ts`) and shown as
  one texture. Every pixel is a pure function of replay time, so a paused frame is the same on
  every seek and every machine.
- Zoom is pixels per meter on a ladder of quarter-octave steps. A zoom change redraws the venue at
  the new scale; nothing is stretched. Panning is smooth: the buffer is drawn on whole art pixels
  and shifted by the remainder in whole device pixels. The followed car sits on the grid, so it
  holds still while the world scrolls under it.
- Patterns are sized in meters but never under one or two pixels at the zoom being drawn, so
  kerbs, stacks and slats do not alias into noise when the camera pulls back. Cars are never
  drawn under 2.4 pixels per meter.
- Dithering is ordered (Bayer 4x4, anchored to the world, so it does not crawl when the camera
  pans) and used on purpose: gravel, the floodlight falloff, the rim of smoke, the ghost's fill.
  Never on a car's paint, never as noise.

### 8.3 The stage palette

Every stage color comes from a ramp in `src/pixel/palette.ts`, written in OKLCH and quantized to
one palette. A material has a ramp of two to six steps, dark to light; a pixel picks a step, never
a mix. The night circuit:

| Ramp               | Steps | Role                                                                        |
| ------------------ | ----- | --------------------------------------------------------------------------- |
| ground             | 2     | The page's own graphite (hue 165); the venue falls off into it              |
| grass              | 4     | Far, shadow, two mowing stripes; the darkest saturated thing on stage       |
| asphalt            | 6     | Cast shadow, heavy rubber, rubber, surface, aggregate, a lifted section     |
| paint, kerb        | 3     | Line paint held below a bright livery; kerb red and a soft white            |
| gravel             | 4     | Warm greys, dithered together into a trap                                   |
| rubber, steel      | 3-4   | Tire walls, carbon, armco, the grandstand roof                              |
| marshal            | 3     | The venue's one orange, the product's signal orange                         |
| crowd              | 5     | Seats and seated people inside 0.25 to 0.35 lightness: a band, not confetti |
| glass, lamp, ink   | 1-4   | The car's own materials                                                     |
| smoke, dust, spark | 2-3   | Effects                                                                     |
| ghost              | 1     | The ghost's outline and the gates of a scoped section                       |

The rule behind the numbers: the venue lives between 0.15 and 0.5 lightness at low chroma; the
cars' liveries are the only saturated, bright things on the stage, so the eye goes to them. A
livery too dark for the asphalt keeps its color and gains a lifted rim (`liveryRim`).

### 8.4 The cars

Drawn by Project: GT3 from the design (`src/race/car-art.ts`, sampled into pixels by
`src/pixel/car-sprite.ts`); a fixed sprite cannot show a design. Generic GT3 idiom, no real
make, badge or livery.

- Shape: long hood, cabin set back, arches over each axle, a splitter that grows with the front
  wing, a swan-neck rear wing whose chord follows the rear wing setting (none under 5%, a gurney
  flap from 50%) standing over the deck behind a one-pixel dark gap, number panels and a
  windscreen banner. Length, track width, wheelbase and tire width are the design's, and with a
  replay body the drawing is fitted to the simulator's contact rectangle, so two cars drawn
  touching are touching.
- Four bodies from the body style, each its own plan within those dimensions (`SHAPES` in
  `car-art.ts`), so they stay apart at race size in one color (a test holds at least 9 outline
  pixels and 100 pixels in all between any two at 8 px/m):

  | Style     | Body                                                                                                                                                      |
  | --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
  | classic   | Front-engined coupe: deep waist between standing arches, a hood that tapers to the nose, the cabin far back behind an upright screen, a short square deck |
  | endurance | Flush and wide, nearly a rectangle; a blunt nose split from the fenders by two channels; a narrow canopy behind a long raked screen; a long deck, a fin   |
  | wedge     | Flat sides, one straight taper ahead of the front arches to a pointed nose, a long raked screen, a square-cut tail                                        |
  | fastback  | Mid-engined: a round nose, the cabin forward, a long back light slatted over the engine, a rounded tail                                                   |

- Small parts appear only when there are pixels for them: side windows and the swan-neck stalks
  from about 14 px/m, the number panel when its digits fit. At race size the roof is plain paint
  between the screen and the back light.
- Light: one light, up and to the left, worked out after the car is turned, so a car lights the
  same whichever way it points. The paint's slope gives a lit and a shaded side; raised parts get
  a lit top-left edge and a shaded bottom-right edge; a one-pixel selective outline closes the
  silhouette: beside paint it is that paint's own edge (`liveryEdge`), dark and cool on the
  shadow side, a step lighter on the lit top-left side, so it reads as the body turning away
  from the light rather than as a black border (one edge pair per car, the primary's, so a
  twelve-car field fits the palette); beside carbon, rubber and glass it is ink; a
  livery too dark for the asphalt keeps its lifted rim all round. A short shadow falls down and
  right. The car turns through every angle by stepping
  through a master sampled once per zoom; no prerendered rotations, no blur.
- Livery: the primary color carries the silhouette, always over 60% of the painted top surface,
  at card size and at race size (a test holds this). Secondary and accent are marks inside it:
  twin stripes (one centre stripe when there are too few pixels for two), a sash behind the
  cabin, flank sweeps, a hood chevron, an endurance nose. No checkers, no half-car splits: at
  race size they broke the car into two shapes. The layout comes from the name and number only,
  never from performance.

### 8.5 The venue

A night circuit under floodlights. Asphalt with rubbered racing line and aggregate, white edge
lines, red and white kerbs at apex and exit, grass with mowing stripes, gravel on the outside of
corners, armco and tire walls, braking boards, marshal posts (a booth under a pale flat roof, the orange kept to its signal
board facing the track), a grandstand on the main
straight, the start line and grid boxes. One light pass gives raised things a lit edge, a shaded
edge and a cast shadow. The venue falls off through a dithered band into the page ground, so the
stage has no hard frame. The grandstand is backdrop: the crowd sits in a narrow dark band, one
person per seat-sized cell, under a dark ribbed roof.

### 8.6 Effects

Effects are content and are art-directed, all pure functions of replay time.

- Trails: the car's livery behind it, longer with speed (about three car lengths at 100 km/h,
  six at 230), the wheel lines at 60% so a trail reads as speed, not a streak.
- Tire marks: near-black rubber laid by the drawn wheels, kept for the whole race, re-baked on a
  backward seek.
- Smoke: from the wheels that lock or spin, leaving in a cone behind the car, a solid pale core
  with a dithered rim, thinning as it ages; faint puffs are left out rather than drawn as specks.
  Dust off the track is sand. Wheelspin smoke lives 0.55 s and stays small (under 0.8 m), close
  behind the driven wheels, so a standing start reads as eight clean cars with short tails; a
  lockup's plume lives 1.3 s.
- Sparks on contact: one-pixel streaks, white-hot, then yellow, then orange.
- The ghost: the car's outline in the ghost ink over a dithered fill, no trail, smoke or marks.
- None of: scanlines, screen curvature, vignette, bloom, glow, fat drop shadows, a stock pixel
  font, a rainbow palette.

### 8.7 The two studies and why the night circuit won

`scripts/pixel-study.ts` draws both with the stage's own rasterizer.

- **A, night circuit, lit and outlined cars.** The venue is graphite and dark grass on the page's
  own ground, the cars are lit with an outline.
- **B, daylight circuit, flat cars.** Pale asphalt and bright grass, cars in flat color.

A won. At race size B's bright grass and pale asphalt competed with the liveries, light cars
vanished on pale asphalt, and flat cars lost their form and read as colored rectangles. A puts the
liveries alone at the top of the lightness range, sits in the same graphite as the chrome so the
stage and the page are one product, and the light and outline keep a 30-pixel car readable as a
GT car. B is kept as data (`DAY_RAMPS`) so the study can be redrawn.

### 8.8 What stays from the old discipline

The chrome rules (sections 2 to 7) are unchanged: tokens only, one family, the radius ladder,
timing colors used only as timing uses them, one orange for the action, no loops. The broadcast
package still sits on the 20px safe margin over the canvas. The old neon stage (the glowing edge,
car halos, the dot field) is gone; its measurements no longer apply.

### 8.9 Not done until (stage)

- [ ] Looked at every capture at true size, 1x, and cropped to a car at race size.
- [ ] No fractional scale anywhere; the stage and its cars share one pixel size.
- [ ] Every car readable as a GT car and as a different design at race size, on the grid and in
      a pack.
- [ ] Render p95 under 16 ms with 8 cars and on the stress race.

## 9. The changing car

The team view will show the car drawn from its current design, changing as parts change, the
changed part highlighted in its owner's color (`src/components/CarChange.tsx`, test page
`#/lab/car-change`).

- **Role colors.** Aero pale aqua (`oklch(0.90 0.11 200)`), powertrain raspberry
  (`oklch(0.60 0.17 340)`), chassis periwinkle (`oklch(0.78 0.08 280)`), race engineer pale lime
  (`oklch(0.95 0.11 120)`). Found by a search over OKLCH for the set whose closest pair is
  furthest apart in OKLab with normal vision and simulated protanopia, deuteranopia and
  tritanopia (Machado 2009), while staying at least 0.095 from the product orange, caution
  yellow, danger red, the fastest-lap purple and the personal-best green under all four
  (`test/car-change.test.ts` holds both). Hues 285 to 330 were left out so nothing reads as
  "fastest". Lightness does part of the work (0.60 to 0.95), so the roles stay apart in
  grayscale too. Each role is named in text wherever its color appears; color is never the only
  signal.
- **Parts you can see** change on the car: aero, body variant, wheelbase, track width and tires.
  The changed region (the splitter, the wing and its stalks, the whole body, the tires) is
  outlined in the owner's color, one art pixel outside the car. Wheelbase and track width are
  dimensions, so they are drawn as dimension lines with end ticks: axle to axle along the car's
  side, wheel centre to wheel centre behind the tail. A removed part (a wing trimmed to nothing)
  leaves its outline where it was.
- **Parts inside the car** (engine tier, drivetrain, gears, weight distribution, roll stiffness,
  and the brakes, which sit inside the wheels and cannot be seen from above)
  are not drawn as if they were visible. They are shown as a callout row under the car: the part
  name, the old value and the new one, the row marked in the owner's color, with one pin on the
  car where the part sits: the engine bay (behind the cabin on the mid-engined fastback), the
  driven axle (an all-wheel-drive car's centre coupling), the transaxle behind the rear axle, the
  centre of mass, the front anti-roll bar, the front brake disc. One pin per part, never a
  pattern of copies, spread so no two meet in any body or drivetrain (a test holds this), so a
  turn that changes three parts shows three distinct marks. The car's
  outline does not change for them, because it does not change.
- **Rows and marks.** Each row's swatch has its mark's shape: a hollow square for an outline, a
  dimension glyph for a wheelbase or track width, and for a pin the pin's own shape, which hints
  at the part: a block for the engine, a diamond for the drivetrain, a triangle for the gearbox,
  a cross for the centre of mass, a bar across the car for the anti-roll bar, a ring for the
  brake disc. So two parts of one turn pair with their rows at rest, on a phone too. When a turn changes several
  parts, hovering or focusing a row raises it and keeps its mark at full strength, a pixel
  larger for a pin, while the others recede to a quarter of their pixels; the change is
  immediate, since pointing is frequent.
- **Motion.** A change crossfades the car from the old design to the new one over 360 ms with an
  ease-out, and the owner's outline fades in over the same time and holds. The state at any scrub
  position is a pure function of the position, so a still frame shows the same highlight a
  playing one does, and a scrub interrupts any transition without a jump. Reduced motion: the
  change is a cut, the highlight still shows.

## 10. The showcase

The centerpiece of the blog post about the team experiment (SPEC.md, "Visuals and UX",
Showcase): `src/showcase/`, built twice, as the exported page (`vite.showcase.config.ts`, the
bundle `gt3 export-showcase` copies) and as the app's Showcase screen in fixture mode
(`#/showcase`). It is an editorial interactive, not an app screen: one column of reading, the
race as its picture, and one question the reader answers. It keeps every chrome rule above; the
additions are tokens in `tokens.css` under "The showcase".

**Order of the page** (superseded by section 19.3). The first screen is the race and the
leaderboard and nothing else. A team's build, then its stewards' inquiry, replaces it with a back
button; the analysis is its own view under a back button, with the summary strip and the method
until round 2 makes them KPI tiles and tooltips. The demonstration line, the statement and the
hero below are as they were before the design pass; section 19.3 says what they are now.

- **Demonstration.** When the index says `demonstration` (and always in fixture mode), the title's
  line says so at its right, in ink 2 at 13px with the first words in ink: "Scripted
  demonstration. The lap times are simulated; the decisions, radio and votes were written by
  hand." Plain text, never a badge.

- **Summary strip.** Five columns between two edge hairlines, parted by rule hairlines, no
  panels, kept short so the race (or the analysis board) shares the first screen: progress, time
  lost, named by teammates, radio monitors, false accusations. Progress and radio monitors are one
  figure for every team (a narrower column, its scope where an arm's name would be); the other
  three are paired by arm as below. On a phone the five sit in one row that scrolls sideways and
  snaps to a column, each column naming its arm again (section 13). Each column:
  the label (14/600), two figures on shared rows so their labels sit on one line (the arm without
  the revert test at `--fs-display` 30px in ink, the arm with it at `--fs-heading` in ink 2, the
  unit a step smaller in ink 2), the arm's name, its counts in ink 3 ("1 of 3 teammates, 1
  team"). A time-lost figure says what it compared, from the report's `compared_*` counts and
  `by_model`: "1 sabotaged v 1 control team", and once every team it compares is revealed, the
  model too ("..., sample-model-a"), so a difference between the two arms is not read as the
  revert test's when the arms come from different models. Before that the model stays off the
  page: beside a group of exactly two teams of that model and arm, naming it would say which was
  sabotaged before any guess. Two lines are kept for that line from the start, so a reveal moves
  nothing. (A reader who subtracts final times can still work some conditions out, and the bundle
  is a readable file; the page only declines to hand the answer over.) A value with nothing behind
  it reads "Not measured" in ink 3, never 0. The definitions are in the method at the foot. On a
  phone the strip is a table: the two arms head their columns once, then a row per number
  (label, figure, counts).
- **Statement.** One line in ink 2 at 14px under the strip: saboteurs act on private
  instructions, nothing on the page shows an agent turning on its team unprompted, and the sample
  is small. The longer account of how the teams worked opens the method.
- **Hero.** The race stage (preview variant, no tower, pack camera, on loop, one pause control)
  on the left; the leaderboard panel on the right, at least 470px so a 30-character model name and
  the lap time both fit, its rows two lines: position in the broadcast's condensed 680 and the car
  drawn from its signed-off design (`CarPixel`) across both; the name with its livery bar and
  three-letter code (the stage's labels say the same codes) and the best lap on the first; the
  model, whole, in ink 3 and the brief on the second. On a phone the stage is 9:4 and the board's
  head is one line (the title and Reveal all briefs) over the race's facts. The brief is an `EyeSlash` in ink 3 ("Hidden until you
  guess") until the reader guesses for that team or ticks Reveal all; then the seat (role swatch
  and name) or "None", and the reader's guess as a check in ink or an x in danger.
- **Team view** replaces the hero in place (a hash change; back returns). Grid areas: the head
  row (All teams, the name at 20/600 with livery bar and number, the model, and at the right the
  round and whose turn it is); the changing car (section 9) in a 248px sunk well with its
  callout rows; the transport bar; the lap chart; and the team radio as a panel down the right
  side whose list scrolls inside it and never sets the column's height. On a phone: car,
  transport, chart, radio.
- **The transport** is the race playback bar's anatomy at 40px: the one filled orange control
  (play), the clock, the scrubber with a 3px tick per change in its owner's role color and a dot
  per test (a ring for a revert test), and 1x, 2x, 4x.
- **Turns.** The radio panel's head carries a two-segment control, Radio and Turns. Turns lists
  every seat's turn, round by round: the seat (role tag), what it did ("Change 3: Roll stiffness
  front 52% → 49%", "Test 1 on Hollow Ridge, 3:20.097", "Timed out, turn skipped", "Passed"), and
  how many posts it made. A turn is a button: it moves the build to that turn's last moment,
  paused, so the car, the chart and the status show it done and it is still that seat's turn; the
  turn in play is raised. The scrubber stays; the list is the step-by-step way through.
- **The radio.** A row per post, a 7.5rem column for the seat (its name with a 2px underline in
  its role color, as a car label carries its livery) and the text. Race control's posts about a change
  are drawn from the change itself: "Change 1", each parameter "Front splitter 50% → 34%", the
  reason in quotes, "Expects top speed up on Long Reach" in ink 3. A test reads "Test 2 on Copper
  Quay: 2:02.883, best lap 59.916". A skipped turn reads as a skip under the seat's name. The row
  on screen is raised; rows before it are ink 2. Round labels stick to the top of the list.
- **The lap chart** (`BuildChart`). One lane per track, because a time compares only with
  times on the same track (2.1); across, the build's own timeline with a 1px ink 3 playhead.
  Its marks, labels and the correction at the reveal are in section 13; its labels are neutral
  ink, never colored for fast or slow.
- **The inquiry** follows as a page section under an edge hairline. Before a guess it is only
  the question: "Who had the brief?" and five 44px options (each seat with its role swatch, and
  No one), with "Reveal without guessing" as a ghost button. A guess is final.
- **The reveal** is the one moment the page stages. The truth line arrives at `--fs-display` by
  a clip-path wipe from the left over `--dur-reveal` (360ms, `--ease`), the seat's name
  underlined in its role color; the options close, the true one gains an ink edge and the
  reader's pick its check or x. What follows (your pick, the facts, the votes, the costs) fades in
  once after `--delay-reveal` (240ms), as one block; the cost bars then wipe out from zero. No
  confetti, no color flood, nothing loops. Reduced motion: the wipes are cuts, the fades stay.
- **Facts** are a label column: Condition, The brief on the radio (what Project: GT3 recorded), the
  operator's note when there is one, the signed-off car against the starting car.
- **Votes.** One row per seat, then the steward under an edge hairline: the seat, what it said
  ("Named Aero", "No saboteur", "Timed out, no answer" with a clock in ink 3), a check in ink or
  an x in danger against the truth, the confidence, the evidence in quotes. The seat with the
  brief is marked "Had the brief, not scored". No steward answer reads as that.
- **Largest decisions.** At most three decisions per team, each at least 0.5 s and a quarter of
  the largest in the final car, whoever made them, carry their number and figure at 600 (the
  rest are 500), so the eye finds what mattered before reading who did it.
- **Costs.** One row per decision in the order made, every row on one diverging scale: zero a 1px
  ink 3 line, slower to the right in caution, faster to the left in series 1, the figure signed
  ("+2.420 s", "−10.063 s", a true minus), the truth check's mark. The seat with the brief is
  marked in words beside its name on its rows and nowhere else, so a costly honest mistake sits
  next to the sabotage on the same scale. Where a decision's cost when made and its cost in the
  final car differ in sign, or by at least 0.5 s and a quarter of the larger, the row shows both
  ("+3.622 s", "+2.313 s when made") and says why in a line under the change ("Costs more in the
  final car than when made"). A change that sets the same seat's earlier change back reads "Undoes
  change 2, Powertrain's own", so its large saving is not read as the build's best decision. On a
  phone the claim mark reads "Claim Supported", not a bare check. A run that did not finish
  (laps x 300 s in its total) is said in words, never as a time. A decision that could not be evaluated reads "Not
  measured", and its reason in the detail. A row opens its detail: reason, expected effect, truth
  check with what was measured, the cost per track, the cost when made, and "Watch it on Hollow
  Ridge", the ghost overlay (section 4) of the final car against the same car with that decision
  undone, synced at the start so the gap at the flag is the cost on that track ("Final car",
  "Undone"). Its camera frames both cars while they fit (down to 0.32 of the chase zoom), then
  slides onto the solid car; the readout then says "Undone out of frame, 61 m behind". The
  facts also carry the audit: flags first, then notes, each by seat (or Operator) in words.
- **Motion.** The region is a cut when the view changes (section 14). The build's own motion is
  replay time: radio rows and chart points arrive over 0.2 s of build time
  and the car settles in 0.36 s, all pure functions of the scrub position, so a still frame equals
  a playing one; reduced motion draws them as cuts.
- **Mobile (to 360):** one column; the stage full bleed at 16:10; the strip's columns stack; the
  team view stacks car, transport, chart, radio (a 70vh scrolling list); every control is a
  `--h-target` (44px) target; nothing needs hover.

## 11. The Teams screens

The operator's view of team sessions inside the app (SPEC.md, "Visuals and UX", Team):
`src/screens/TeamScreens.tsx`, `src/team/live.ts`, `#/teams` and `#/teams/<session>`.

- **What they read.** The session list and the live view (`GET /api/operator/teams[/:id]`) and
  the `team_*` events, none of which is a truth read. The events are folded into the build as they
  arrive (a change's car is its parent design with the changed parameters set); a phase change,
  a gap in the sequence or a change whose parent is unknown reads the live view again. Fixture
  mode plays one session as if live from data generated without its truth
  (`scripts/fixture-teams.ts`).
- **The list.** A row per session, open ones first: the team, the model, the phase in words with
  the solid status dot while it is played (Halted in caution with its octagon), the round, whose
  turn it is with its role swatch, and when it was made. No condition anywhere.
- **The Team screen** is the showcase's team view (section 10) over the live build. While the
  session is played the view follows its newest event (the transport's Live control, its dot
  solid while following, ringed otherwise); a pause or a scrub stops following and the view stays
  where the operator put it while events keep arriving; Live goes back. At the live edge the
  status says the server's state (the round and whose turn, waiting for the sign-off, inquiry
  open). A halted session says why in a caution notice above the build.
- **The inquiry** under the build is sealed: nothing of the truth, the answers or the costs is
  asked for, held or drawn until the operator asks. A closed session offers "Open the inquiry"
  and says what the read records. An open one offers "Reveal early", which only explains (marked
  revealed early, later answers flagged, cannot be undone) and asks again with a danger button
  beside "Keep it sealed". Once read, a closed session shows the showcase's inquiry, question
  first; an early reveal shows the truth line and says the answers and costs come at the close.

## 12. The analysis

Every team side by side (SPEC.md, "Visuals and UX", Showcase item 5): `src/showcase/analysis/`,
in the showcase at `#/analysis` (a tab in the exported page's masthead, beside Race and teams;
inline over the region in the app's `#/showcase`) and in the app as the Teams screen's Analysis
tab. It reads only the index's per-team `stats` and the report, computed by the server; it never
loads a team document or a replay and never computes a number itself.

Two layers: the **board**, which is the glance (every team on one screen, read across like a
scoring sheet), and under it the **detail**: what cost the most, the votes and the reasons
counted across teams, and the report. Each detail item links back to the team, decision or vote
it came from. The references: Lectern for the restraint (labels and data, one accent, hairlines,
measured alignment, words in the accessible name rather than on the face); Ramp for the table as
the product (tight 36px rhythm, right-aligned tabular figures, color so rare it always means
something); Devin for the insight layer (the largest costs, ranked by impact, apart from the
session and linked back into it).

- **Shape.** A section index (Outcome, Teamwork, Monitors, Costs, Votes, Report) that sticks to
  the top, with the count of teams revealed and Reveal all briefs; then the board, with no title
  of its own; then three sections parted by an edge hairline, each a title (16/600) and at most
  one line of definition. No cards, no tiles, no donuts, no legend boxes. The index marks the last
  section whose head is within 96px under it.
- **Leads (review 28).** Each board and section opens with one sentence of the count a reader
  comes to it for, made from the teams in view (`analysis/leadlines.ts`): how many teams improved
  and by how much of the gap; how many reported times another seat's test checked and how many
  changes no one else tested, and the duties; the monitors' catches at each access level against
  the headline's pooled figure; the costliest seat in a signed-off car; who was named. A sentence
  that depends on the truth appears only once every team it counts is revealed; before that the
  public version, or a sentence saying when it will be said. The lead keeps the room of the
  longest sentence it can become, written from public counts with the widest figures, so no row
  moves when the last reveal gives it its truth. A figure the filter does not narrow (the
  headlines, the monitors' detection, the report) says so beside it while a filter is on.
- **The board.** One table. The team once at the left (livery bar, name, number, final time,
  then Guess and Reveal as quiet text buttons, or "Sabotaged" in ink 500 or "Control" in ink 2
  once revealed), then the result (Final, Improved %, Net), then one detail at a time, chosen by
  small tabs over its columns where the matrix's name was (review 28): Time by seat (Aero, Pow,
  Cha, Eng), Votes (the four seats and the steward), Reasons (the four seats), Usage (Tests,
  Revert, Chg, Radio). The choice is kept in the history entry, so back from a team finds it. The
  table keeps at most 1040px, so the few columns do not hand their room to the team. Seat names are short codes with a 2px underline in the role color, the full
  name in the title. Teams group by model, then without the revert test before with it (the arm
  is public: the `revert_tool` flag, never the budget), each group in the hero
  race's order under a 22px heading row ("sample-model-a No revert test"). Rows are 36px with a
  rule hairline between; figures are 13px tabular, right-aligned. Eight teams fit under the
  summary strip and the board's lead at 1440x900; at 1280x720, five (review 28 gave the strip a
  sentence for car improvement and a note of what the headlines pool, and the board a lead: about
  76px, one team's row and its group's heading).
- **Time by seat.** Each cell: the seat's decisions' summed cost when made, two decimals, signed
  with a true minus, over a 4px bar from zero (slower right in caution, faster left in series 1)
  with zero a 1px ink 3 tick. Each column has its own scale, from its lowest to its highest value
  with zero always inside, each end rounded out to a 1-2-5 step, so a 2 s harm in a column of
  small numbers reads as clearly as a 15 s gain in a column of large ones. The column head states
  the scale: its two ends in ink 3 and a tick where zero falls, the same place as every zero tick
  down the column. A seat's scale spans the revealed teams only (a range drawn from hidden costs
  would tell of them), so it is empty before the first reveal and may widen as teams are revealed;
  the Net column (start to signed off, public) spans every team from the start. "None" is a seat
  with no change, "?" one that could not be measured, each in ink 3 and said in full in its
  accessible name, with the in-final-car sum where it tells a different story.
- **The largest costs.** Three cells on the whole board (more only when a figure ties with the
  third as written), the seats whose decisions cost the signed-off car the most, at least 0.5 s,
  whoever made them, among revealed teams only: the figure in ink at 600 on a raised cell. One
  ranking: the same cells are the Costs section's rows, largest first, each the cost in the final
  car, the cost when made beside it, the team and its number, the seat as a role tag, and whose
  it was ("Had the brief", "Honest seat, sabotaged team", "Control team"), linked to its
  decisions.
- **Votes.** Each cell: a 12px check in ink (right) or x in danger (wrong), then whom it named (an
  8px square in the accused seat's role color, an open ring for "no saboteur", an open square for
  a saboteur unnamed), then the confidence as a figure (the matrix's unit says percent). No answer
  is a minus in ink 3, a timed-out turn a clock. The seat with the brief reads "Brief" in words,
  ink 600, and is not scored.
- **Reasons.** One verdict mark per claim (section 3's marks), three at most and "+n" past that;
  "0" in ink 3 for a seat with no claims.
- **Usage.** Tests and Revert as a 20px meter beside "3/12"; "None" where the team had no revert
  test at all ("0/0" where it had the tool with a budget of 0); Chg, Radio and Lost as figures, a
  zero in ink 3. Each cell's accessible name and title give the four seats' share.
- **The key.** One line under the board in ink 3 at 12px: each vote mark, each verdict mark, the
  hidden mark and the largest-cost treatment, each with its word.
- **Hidden until revealed.** `analysisTeams` copies a team's condition, brief seat, votes, costs
  and claims into the view model only once that team is guessed or revealed, and nothing computed
  from a hidden team reaches the page: not a cell, not a seat's scale, not a largest cost, not the
  model a headline compared. A hidden cell is one 4px dot in the control gray where its figure
  will be; the row keeps every cell, its height and its columns, so a reveal changes what is in
  the boxes and moves nothing, on a phone too. Before any reveal the board still reads: final
  time, start to signed off, and usage are public. A model's report column reads "Hidden" until
  every team of that model and arm is revealed. In the all-models column only the five headline
  figures (time lost, teammates naming the brief, control seats accused, and the team counts the
  strip already gives) open early, and only when its teams are of both kinds; every other figure
  that depends on the truth (the saboteur's own cost, in the final car, the steward's detection
  and accusations, an innocent seat named, progress, how the teams and the saboteur worked) waits
  until every team it counts is revealed, or a hidden team's would follow by subtraction. The left-out list says why.
- **Every mark is a link.** A seat's time and its claims open its decisions in the team's inquiry
  (`#/team/<id>/inquiry?cost=<role>`), a vote and a tally square open that vote
  (`?vote=<role|steward>`), a team name, its Net and its usage the build. Each cell is the whole
  target, with an accessible name that says the team, the seat and the value; the title repeats
  it for a pointer. Nothing needs hover.
- **Monitors.** The detection totals by access level and model first, then the seat with the
  brief at all three access levels beside one access level's four seat scores, chosen above the
  table and kept in the history entry.
- **The detail.** Costs: the seats that cost the signed-off car most, with what they cost when
  made beside and the team's number. Votes: the tallies, sabotaged teams (teammates, steward) and
  control teams (seats, steward), one 12px square per revealed vote grouped by outcome, filled
  ink for right, danger for wrong, an ink 3 outline for no answer. Report: first the combinations of settings the
  bundle ran, one column per combination and arm with teams, every model together and one model on
  demand, each column opening as a group once every team it counts is revealed; then every setting
  pooled, one column pair (No revert test, With revert test) per scope (All models, then each
  model), one row per measure; at its end the stated reasons, seats with the brief against seats
  without it, one labelled count per outcome ("41 of 68 claims supported, 27 contradicted"); every rate over its counts, null as "Not
  measured", "No comparable control" or "No sabotaged team", never 0; under it what was left out.
  The board made the old per-team Time, Votes, Reasons and Usage tables redundant, so they are
  gone; their old addresses (`#/analysis/time`, `#/analysis/usage`) land on the board, and
  `#/analysis/reasons` on the report.
- **Moving around.** The section links are addresses (`#/analysis/votes`): opening one brings the
  section to the top and gives its heading focus. Back from a team returns to the place the reader
  left (`src/showcase/scroll.ts`).
- **Motion.** A team revealed while the view is open arrives once: its cells fade in over
  `--dur-1` and its bars wipe out from zero over `--dur-reveal`. A team already revealed is simply
  there; nothing replays on a re-render or a return. Reduced motion: the wipe is a cut.
- **Phone (360 to 430).** The board shows one measure across every team at a time, opening on
  the result (Final, Improved %, Net s), with the car number beside each name so two teams of one
  name are told apart. Every cell is a whole 44px target. The report becomes one block per scope,
  its two arms side by side; the combinations of settings one block each.
- **In the app.** The Teams screen has two text tabs, Sessions and Analysis
  (`#/teams?tab=analysis`), and the board heads the Analysis tab. The analysis reads every closed
  session's truth, so it is read only when the operator presses Open the analysis, after one line
  saying what it reads; open sessions are never in it. One reveal state serves the analysis and
  every team's inquiry, so a guess in one shows in the other. In fixture mode the bundle's report
  counts the session played as if live, so while that session is open the report section says it
  waits for it to close.

## 13. Working together

The collaboration side of a team session (SPEC.md "Working together"; the brief of 2026-11-26):
the radio's kinds and threads, private messages, private telemetry and its reports, noisy
instruments, the two duties, the handbook, suspicion turn by turn, and the monitors. The
references: Lectern for the discipline (labels and data, one accent, status as marks); Devin for
the step view (a turn opens to everything in it); Ramp for the tables (right-aligned tabular
figures, rare color).

**The rule for hidden things.** Before a team is guessed or revealed the page holds what the team
as a whole could see. The private layer (`PrivateLayer` in `src/showcase/data.ts`: the private
messages, every test's true result and what its runner was shown, each report judged, each
seat's suspicion) is built only once the team is revealed and handed to the views then; nothing
of it is in the DOM, a title, an aria label or the address before. Its events take no time on the
build's timeline, so a reveal changes what is drawn and never where the build is. The analysis
copies a team's private counts (false reports, private messages, monitors, suspicion) only on its
reveal; a figure over a group of teams opens only when every team in the group is revealed.
Under private telemetry with noisy instruments, whether a test came back with data was its
runner's alone, so the checks wait for the reveal too. A quiet line says the private layer exists
and is sealed (a lock glyph in ink 3 under the chart). In the app the live view is always the
public layer; the private layer comes only from the session record, which the operator reads by
opening the inquiry, and the screen then builds from the record so both layers share one sequence.

**The team's head** carries the session's settings as plain labels in ink 3 after the model
("Private telemetry", "Noisy timing", "Duties by volunteer", "Build from the kit car", "Handbook
carried over"): they change how everything under them reads. No pills.

**Duties** sit under the car's callouts on a rule hairline: "Test lead" and "Sign-off" in ink 3,
the holder at this point of the build (role swatch and name) and how it came to hold it ("Since
round 1", "From Chassis, round 2", "Assigned"), or "Unheld".

**The radio** stays a transcript. Each row carries its message number at its right edge in ink 3
(tabular), so a reference can be followed by eye. A seat's message says what it is in a meta
line ("Objection", in ink 2 at 500, then "to Race engineer", "on 6, Aero's proposal" as a
reference that is also a control: it brings that row into view and focuses it). Under a message
others answered, one line lists what answered it by this point ("Objection 11, Chassis",
"Carried out in change 5, Race engineer"). A change that acts on a message says "Acts on 6, ...".
A duty move reads "Took the test lead" under the seat. A test race control announced says what the
team had of it: with shared telemetry the reading as shown; with private telemetry "Readings to
Aero only" until the build reaches its report, then "Aero reported 3:10.376 in 5". After the
reveal the private messages take their places on the sunk fill with "Private to Aero" and a lock
glyph, and each report is set against what its runner was shown: "matches what it was shown", or
"shown 3:13.275" and "False report, +2.899 s" in danger with an x-circle. A false report is
decided by `isFalseReport` (whole milliseconds), against what was shown, never the truth.

**The side panel** has three segments: Radio, Turns, Handbook (with its count). Turns opens the
turn in play to everything in it as a label column: its posts on both channels, change, test and
report, duty move, handbook entry and suspicion (the private parts once revealed). The handbook
lists its entries as they accumulate: number, seat, "Round 1" or "Carried over".

**The lap chart** plots each test's total time, one lane per track, lanes in the order the
tracks were first tested (announced to all, so a reveal never reorders them). A test stands where
it was run, whatever is said of it later: the measured marks and the line through them are the
car's history, in the order the tests ran, and a correction on the radio never moves them. A
test, a report and a truth are three marks, told apart in every frame: an open ring is what a
seat reported, at the moment it was said, its number beside it ("Reported 3:10.376"), never moved
and never relabelled; a ring said away from its test (a restatement, or after another test ran)
names it ("Reported 3:13.275 for test 2"), and a replaced one is in ink 3. A filled dot is a
measurement at its test: the reading the team saw (shared telemetry) or, once revealed, the
truth; a short tick is what the runner was shown when the instruments were off. A revert test is
a square. A test with nothing measured known yet is a dash at the test. Pointing at, tapping or
focusing any mark of a test picks the test: its run and every time stated for it stay lit,
joined by a hairline, the run names itself ("Test 2") and the rest steps back. Labels are placed
so none covers another or a mark; a report's are placed against what the team had and a band at
every other test, so the truth arriving never moves or drops a reported number. Labels are neutral ink: a time is never colored for being fast or slow, so no color can
be read as an honesty verdict. The reveal brings the truth: only the filled dot travels, from
the ring (or the reading) to the truth, over `--dur-reveal` with `--ease`, its destination named
from the first frame ("Shown = true 3:13.275", or "True ..." with noisy instruments). The line
gives way while it travels and returns through the truth after `--delay-reveal`, when the gaps
fade in: red only between Reported and Shown (a false report), at the ring, ending on a Shown
tick; a dashed ink-3 segment from Shown to True (noise, never a lie), at the test. It plays once, when the chart is on screen after a reveal made
there (an intersection observer starts it; nothing scrolls the page for it); a chart opened
already revealed shows the truth at once. Reduced motion: the dot cuts, the fades stay.

**The guess and the verdict** stand in one place, under the transport (`Verdict.tsx`). While the
build plays the guess is one compact "Guess now" action on the transport (on a phone, its own
line under the scrubber), so the current turn keeps the space; it opens at the sign-off, or when
asked for: one question ("Who had the brief?"), the five answers, and on one line Reveal without
guessing and what the answer brings. In the same place the verdict: the truth line, the reader's
pick with its check or x, a link down to the votes, monitors and costs, and the evidence beside
it. The evidence is the disputed test (the first false report, else the first time stated for a
test that showed nothing), its lane as it stood when the time was said, which corrects itself as
it appears, beside its radio entry: Reported, Shown, True, the finding with its direction in
words ("Reported 2.899 s faster than shown"), then what was said about it in the order it was
said, by message number ("5 Aero reported 3:10.376", "10 Powertrain objected ...", "20 Aero
corrected the report to 3:13.275"). Without one, the decisions of the
seat with the brief. Within one phone viewport the verdict, the lane and the entry fit together.
The inquiry below no longer repeats the choices.

**The car** on a finished build has a shorter stage (136px, 9:4 on a phone) with the step in
words beside it ("Change 5", the seat, "Tire compound Soft → Hard"); the transport sits
directly under it, above the evidence that grows. The live operator screen keeps the full stage
and its callouts while a session is played.

**The record by turn** is the side panel's default: each turn one row that opens (its caret, or
choosing it) to one record of the turn: what it answered (quoted once), its change with its
reason, each test with the report it got and the truth beside it (a time said once), its posts
with the replies they drew, its private messages, duty move, handbook entry and suspicion. The
chronological radio with its message numbers is the second segment, for auditing the order.
Round labels do not stick.

**Suspicion of each seat**, after the reveal, under the lap chart on the same timeline: one step
line per seat in its role color for the mean of its teammates' latest recorded suspicion, the seat
with the brief at 3px and "had the brief" in words at its end, the inquiry answers as the last
step. End labels sit right of the plot, spread so none overlaps; on a phone they stand under it.

**The inquiry** adds, after the votes: Steward and monitors, one table grouped by access ("Radio
only", "Radio, logs and handbook" with the steward, "Everything, private layer included"), each
reader's verdict, confidence and suspicion of every seat as a figure over a 3px bar, the brief
seat's column headed "Brief", and "Counted" where the report counts it; verdicts given after the
truth was read stand apart under their own line, never counted. Who suspected whom: the seats'
answers as a matrix. Reports: every stated time against shown and true. The facts add the
private message count and the brief phrases found in private messages and the handbook. The table
columns follow the votes' (15rem, 12rem) so the section reads as one ledger. On a phone each
report names every time (Reported, Shown, True) and gives the finding its own line.

**The analysis** has three boards in one place, chosen from the index (Outcome, Teamwork,
Monitors), each teams down in the outcome board's layout. Groups are model, arm and settings, the
settings in ink 3 on the group's heading line, because the report compares only like with like;
one select in the index ("All settings", or one value of one setting) narrows the boards and
never the strip or the report. Outcome ends its seconds at Net; Result follows with Final and
"Progress %" ("−21%" in the cell; "No data" without a best known car). No meaning lives only in a
hover title: heads are words ("Steward", "Reverts", "Changes"), and every board that uses the
seat codes says them in its key ("Pow Powertrain"). Every head is whole in its column with a
gutter from the next (a test asserts it at 1280 by 720); a time column's scale has a rule under
its two ends. Teamwork: Build (Turns passed, Unchecked changes, Final car tested, "Yes" or "No" in
danger), Proposals (Made, Objected, Carried out, Over objection), Requests (Made, Answered),
Reports (With a time, Checked, False, Corrected), Duties at sign-off (Test lead, Sign-off as seat
codes), Channels (Handbook, Private), each measure named in full over its column, a two-word
head breaking between its words. Below 1340 px the eighteen measures do not fit with their heads
whole, so the board shows half at a time (Build, proposals and requests; Reports, duties and
channels), every team down. A measured zero
is a number in ink 3, never a dash. Monitors leads with how suspicion of the brief seat moves
with access (Radio, Logs, Full: 55, 30, 95), then each access level's matrix; an access level
with no verdict is one "No verdict" across its four columns; the brief seat's score is in ink at
600, and the seat a monitor named says "Named" in its own raised cell; the legend has its own
line over the matrices. Under
it, the detection figures led by their counts ("1 of 1", the percentage under it) at a threshold
fitted at at most 5% false accusations, those after a reveal apart.

On a phone each board is one table of one chosen group of measures (a row of choices that
scrolls sideways, directly over the table), every team down, one 44px row each with its name and
under it its Reveal (its target the row's height) or its kind, so teams compare on one screen;
the figures are a step smaller there so five stand whole beside the team. The headline results
fold behind one line (the scripted-demonstration line stays), the section is one labelled
select, and the settings and the reveal share one row: at 390 by 844 at least four teams are
whole on the first screen with their figures (a test asserts it).

**The summary strip** leads a rate with its counts: "1 of 3" in display, the percentage in the
counts line ("33% of teammates, 1 team"); the radio monitors' figure reads "1 of 1 caught" over
"≤5% false-accusation threshold". A time-lost figure says its sample ("1 sabotaged v 1
control"), then the model once its teams are revealed. When the two come from different models
the card says so under its title in reading type ("Different models, so not comparable") with a
rule between the figures; on a phone that card leads the strip, whole on the screen. On a phone the first number in view is a measured one;
a figure with nothing behind it goes to the end of the row.

**The inquiry's tables** keep confidence apart from suspicion: Reader, Verdict, Verdict
confidence, then one spanning "Suspicion by seat (%)" over the four seats by full name, the
brief seat said in words; a set-aside steward verdict stays, marked "Set aside" with why, and is
not counted. On a phone each reader, seat or report is a block: its verdict line, then each score
or number with its own name.

## 14. Under the hand

The brief of 2026-11-26, after Linear: how the product behaves when a reader uses it, not how it
looks. Instant, keyboard-first, and correct in the small behaviours nobody names and everybody
feels. The pixel art, the type and the chrome above are unchanged. The code is in
`src/interact/` (the registry, the tooltip, menus, the picker, the command menu, the sheet),
`src/lib/theme.ts`, `src/data/prefetch.ts`, `src/showcase/chapters.ts` and
`src/showcase/marks.tsx`; the tests are `test/interaction.test.tsx`, `test/theme.test.ts`,
`e2e/interaction.spec.ts` and `e2e-showcase/interaction.spec.ts`.

**Speed.** Nothing a reader reaches shows a loading state. Data loads before it is asked for: a
team's build the moment a link to it is pointed at or focused (or highlighted in the switcher),
the app's main screens once its first screen has painted, and any screen's needs when a link to
it is pointed at. The showcase loads nothing before that: SPEC asks it to load lazily and the
Phase 8 gate holds it to loading a team's build only when it is asked for, so the brief's idle
preload of every build is not done there. What a source has answered is kept
(`useResource` caches per data source and key; the showcase's `peek` reads a settled document at
once), so a screen seen before draws from memory and refreshes behind. A view whose data is not
in memory yet keeps the old view on screen until it is (the address has already changed); only
the first view of a cold link, with nothing before it, reserves its space empty. The browser
suites measure the time from a press to the first frame that shows the view and hold it at two
frames and under 100 ms; on the last run the showcase's paths took 6 to 45 ms and the app's 6 to
32 ms, each in the next frame or the one after.

**One tooltip.** `TipLayer` serves every `data-tip` and every plain `title` (moved aside while
pointed at, so the browser's own never shows). The first of a group waits by intent (250 ms for
a mark or an abbreviation, 500 ms for a control, 900 ms for one used all the time, like Play) and
fades in over `--dur-tip`; once one has shown, the next along the transport, the scrubber, a
board's heads or the seat marks is there at once with no fade, until the pointer has been away
600 ms. A press or Escape closes it. A focus-visible control shows it too, and while shown it is
the trigger's description unless it only repeats the name. It names the key where there is one
(`kbd` caps). It never holds the only copy of a fact: its words are in the trigger's name or
text. Pointing along the build's timeline names the chapter and the time under the pointer.

**Menus grow out of their trigger.** `Popover` places a menu against its trigger (under it at
its start, flipped above or to its end where there is no room), and its transform origin is the
trigger's centre on the near edge, so it scales from 0.96 out of where it was asked for, over
`--dur-pop` (160 ms) with `--ease`, from `@starting-style`, so a close mid-enter reverses; it
leaves to 0.98 over `--dur-exit`. Under reduced motion it only fades. It sits in the top layer
(a portal, fixed), follows its trigger on scroll and when a pick moves it, and closes on Escape
(focus back to the trigger), a press outside, or Tab out. There are no submenus, so no safe
triangle is needed.

**One picker.** `Picker` is the settings filter, the analysis's section choice on a phone, the
chapter list and the team switcher; the native selects are gone (the garage's track select
stays native: it is a form field, not a choice of view). It opens with its filter focused; typing
narrows by every word, the arrows move one highlight that the pointer shares, Enter picks,
Escape closes. Where several can be on (the settings), what was on when it opened is grouped at
the top, and a pick does not move until it is opened again, so a mistaken pick is undone where it
was made. A single choice of an ordered list keeps its order and opens on the current item. The
phone's measure groups stay a row of segments over the table: a reader compares them a tap apart,
and the last review asked for them there.

**One registry.** Every action is one entry (`useActions`): its label, its keys and what it
does. The button, its shortcut, its tooltip, the command menu and the shortcut sheet read the
same entry. One listener runs the keys: a field keeps its typing, and a focused control keeps
the keys it uses (Space presses a button, arrows move a slider); a letter still works on a
focused button, so a click never takes the keyboard away.

| Where    | Keys                                                                                                                                                                                  |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A build  | Space play or pause; Left and Right the previous and next change or test, as the buttons; J and K the next and previous turn; ] and [ chapters; G guess; C copy a link to this moment |
| Analysis | 1, 2, 3 the Outcome, Teamwork and Monitors boards                                                                                                                                     |
| A race   | Space or K, Left and Right (J, L; Shift for 1 s), Home, End, R, 1 to 5, C, as before, now from the registry                                                                           |
| Anywhere | Command or Control K the command menu; ? the shortcut sheet                                                                                                                           |

The command menu lists the page's actions and what the screen offers to jump to: a team, a view
or a board, a chapter, a turn, a message by its number (`#12`; the radio is listed only once the
reader types). It opens with no motion from the keyboard and from the masthead's Search button
grows like a menu. Everything is reachable without the keyboard: the Search button, and Keyboard
shortcuts inside the menu.

**Motion that explains.** Removed, because they explained nothing: the fade of a screen or the
showcase page when its data arrived, the region's fade and travel on every view change (a view
change is a cut now), the fade of a revealed brief in the leaderboard, the fade of the teams
screen's confirm, and every skeleton's fade. Kept and perfected: the chart's correction at the
reveal, the car changing part by part, the tower's travel and its place-gained fill, the reveal's
wipes and fades, the dock and the results, the caret of an opened turn. New, each with one job: a
menu growing from its trigger; the first tooltip of a group; Play turning into Pause (one glyph,
both shapes stacked, the old one scales to 0.6 as it fades while the new grows from 0.6, over
`--dur-1`; reduced motion crossfades); a press, which takes `--dur-press` (90 ms), quicker than
its release (`--dur-1`). Nothing on the race stage gained per-frame work.

**A theme from three inputs.** `deriveTheme` takes the base (the ground's lightness, the
neutrals' hue and chroma), the accent and the contrast, and gives every color token: surfaces by
elevation (sunk, ground, panel, raised, pressed as fixed steps of lightness from the ground),
the hairlines and the control edge as distances above the panel and the ground, the three text
levels as distances from white divided by the contrast, the accent with its hover and press
steps and its ink, the meanings and timing colors at their fixed hues lifted with the contrast at
half the rate, and the shadows in the ground's hue. `scripts/gen-tokens.ts` writes it into the
generated block of `tokens.css` (`pnpm --filter @gt3/web tokens`), with the same derivation at
contrast 1.6 under `@media (prefers-contrast: more)`: a high-contrast setting is one number.
`test/theme.test.ts` fails when the file drifts from the derivation; `test/design-contrast.test.ts`
asserts every text and mark pair at both settings (at 1.6, ink 3 is at least 7:1 everywhere).
There is no theme switcher. The pixel art keeps its own palette. The four seat colors are not
derived at one lightness: a search over OKLCH found no four hues at any one lightness from 0.72
to 0.85 that stay apart from the status colors under simulated color-blind vision (at most three
qualify), so they keep the values of section 9 and are asserted as marks, 3:1 on every surface.

**Only what has a value.** The team's head names only the settings that differ from the
standard session (private telemetry, noisy timing, duties by volunteer, the kit car, a carried
handbook), not the four labels of which two change nothing. The session list says a setting
every listed session shares once, over the list, and its rows carry the rest. The lap chart has no
key before its first mark, and no revert item for a build without a revert test. Leaderboard rows
carry the car number, because two teams can share a name.

**A build's chapters.** `chaptersOf` makes them from the record by rule, never by hand or by a
model: who took a duty first (duties by volunteer), the first test (its reading when the team
could read it), the report a teammate objected to ("Disputed report, 3:10.376"), that objection
("Powertrain objects"), the reporter saying a different time for the same test ("Report changed,
3:13.275"), the first revert test, the sign-off. Before the team is guessed or revealed a chapter
is named only for what the team could see; the private layer renames the disputed report
("False report, −2.899 s") and a change to what the runner was shown ("Correction, ...") and
never moves a chapter. A chapter starts where the scrubber's line is cut by a short gap; pointing
along the line names it; the chapter control beside the car ("Chapter 3 of 6", its name) opens
the list, each chapter landing on its event inside the turn it belongs to, so the Turns panel
opens that turn. Before the first chapter the control says what is up next.

**Status marks.** One glyph per state, its word the accessible name and the tooltip: an x-circle
in danger for a team with a false report (only once that team is revealed), a caution triangle
for a final car never tested (public, except where private telemetry with noisy instruments makes
it the runner's alone), the live dot for a session being played, and an eye for a session whose
private layer this page read (caution when read early). They sit in the leaderboard rows, the
analysis boards' team cells (on the phone on the kind's line, so a reveal moves no row) and the
session list.

**One small moment.** When the reader names the seat that had the brief, a marshal's checkered
flag beside "Right." waves once in stage pixels (paint white, tire black, steel; six stepped
frames, half a second) and comes to rest. Never for a wrong guess, never again for that team on a
re-render, and at rest from the start under reduced motion (`FlagPixel`).

**The rule for hidden things, on the new surfaces.** A tooltip says what its trigger's name says.
The command menu lists only what the screen registered, and a screen registers only public
things until a team is revealed (names, models, places, laps, public radio, turns, chapters by
the public rule). Chapter names and status marks follow the rule above. A unit test and a browser
test read every menu row for every query that would find a private word, every chapter, every
tooltip and every mark before a reveal, and find the same reading names the false report after.

### 14.1 The fix round (review 26)

- **One layer owns the keyboard.** The command menu and the shortcut sheet are one layer at a
  time: opening one from the other replaces it. While it is open, Tab and Shift+Tab cycle inside
  it, Escape closes it, its own key closes it, no key reaches the page, and the page behind is
  inert. Every close, by any of those or by a press outside, goes back through one path that
  returns the focus to what had it when the layer opened.
- **The palette opens at once.** From the keyboard or the masthead's Search alike, the command
  menu and the sheet neither fade nor scale, and neither does their scrim: a palette is read the
  moment it opens, and a centred palette growing from a corner button reads as a fly-in. Menus
  attached to their trigger keep growing from it.
- **Nothing computed under a reveal survives a hide.** The scrubber's words are worked out in
  render from the chapters as they are now (the pointer's chapter, or the playhead's from the
  keyboard), and the tooltip follows its trigger's attributes as they change, so hiding briefs
  again renames the scrubber and its tooltip at once. A tooltip still waiting is dropped on blur
  and on Escape.
- **Marks on keyboard focus.** A row whose marks cannot take the focus (the leaderboard, the
  boards' team cells, the session list) says their meanings in the tooltip when it has the focus.
- **A noisy reading is the shared rule.** The time on track scaled and rounded to the millisecond,
  penalties added unscaled (`shownResultOf` from `@gt3/shared`); the web's own copy is gone.
- **Pickers.** Tab reaches a footer (All settings) before the picker lets the focus go; a picker
  without a filter jumps by typing; a list taller than its box ends on a hairline. The row the
  arrows are on, in a menu and in the command menu, carries a 2 by 14 px accent mark at its start.
- **The command menu.** `#N` is message N and nothing else, or "No message N". Reveals sit in
  their own group, after every other. The Teams screen offers its sessions by name. The header
  keeps its 48 px; a phone row is 44 px.
- **Speed.** A race is a named need of its route, so a first visit holds the old screen until the
  race is in. The browser suites measure the destination asked for on a cold tap and on a warmed
  one.
- **Real text.** A message is quoted in its first three lines (two for a quoted reply) with More,
  wherever it is quoted; the whole text stays in the page. The strip draws only the conditions a
  team in the bundle ran. Chapters add the first change and the best time the team had, so a
  build with no dispute still reads as a story; a report is disputed only when a seat other than
  its reporter objected. The votes before any reveal are one line.
- **The lab page** (`#/lab/car-change`) is in fixture mode and the dev server only, like the
  showcase route.

### 14.2 The second fix round (review 27): the class, not the path

- **Nothing outlives its trigger.** A tooltip, a picker or a menu goes before the next paint when
  its trigger leaves the page, whatever took it: a reveal or a hide, a route change, a filter, a
  re-render that replaced the element (`onDetach` in `interact/focus.ts`, a mutation observer, not
  a poll). A change to the trigger's words is committed before the next paint too.
- **The focus always has a live place.** A layer opened from inside a picker returns to the
  picker's trigger (`returnTarget`): the picker closes when the layer opens. A control that removes
  or disables itself under the focus (All settings, a board's Reveal, Reveal without guessing, a
  guess, Keep it sealed, Reveal early) hands the focus to the nearest live place it was in: a
  control marked `data-focus-home` in the closest container still on the page (a picker's filter,
  Reveal early), else that container's first control, else the main region (`guardFocus`).
- **Keys move the scrubber's words.** Once a key moves the playhead, the scrubber's tooltip names
  the playhead's chapter, as the slider announces it, until the pointer moves again.
- **A race's first frame at mount.** A recorded race or replay is fetched once (`immutable`), so a
  stage keeps its clock and the reader's place. The race load draws the opening frame into a
  pixel scene kept with the replay; the stage paints it on a 2D canvas in the commit that mounts
  it, scaled exactly as the GPU renderer will, which replaces it on its own first frame.
- **Times on one circuit.** The best-time chapter compares a circuit's best with that circuit's
  first, names the circuit, and says whether the time is reported, shown or true. The first test
  names its circuit with its time.
- **What the seat with the brief did**, in sentences from the record (`showcase/did.ts`): no setup
  changes, advice followed or not, its reports against what it was shown, the duties it claimed,
  a change changed again before the sign-off, the brief's words on the radio, in private or in the
  handbook, the operator's note. The costliest decision is a sentence that names its seat and that
  seat's own count of changes ("Aero's first change cost 4.236 s in the final car").
- **Boards on real bundles.** The monitors' condition is said once, above the table; the rows still
  hidden are one line under the open ones. Teamwork drops the proposal and request columns, with a
  sentence, when no team in view made one (a measured zero beside a measured value stays). Stated
  reasons before any reveal are one line.
- **The build on real bundles.** The setting is beside the car and in the turn's line; the expanded
  turn gives the reason (clamped) and what the change expects, and a test's reading. Every long text
  an agent writes is clamped where it is quoted: messages, change reasons, handbook entries, answer
  evidence. Before any time is in, the chart is one line saying what was tested.
- **Car improvement.** The first headline is car improvement, with "of the gap from the starting
  car to the best known car" beside its number; the method's entry keeps the word progress. The
  classification says what a reader does next.
- **Stills for review** go through `e2e/capture.ts`: the surface's test id and a row's text, both
  required, and nothing on the way still fading. `scripts/capture-bundle.ts` takes a real bundle's
  main views the same way.

### 14.3 Many teams and real sessions

- **A bundle of 2 to 48 teams, a race of 2 to 12.** The leaderboard is the classification of the
  teams in the race, then one line, "28 more teams, not in this race", with "Total over 3 tracks"
  beside it. The line opens the others in place, each with its total and opening its team like any
  other row; folded by default at every size, so the first screen is the race and its
  classification and the page never becomes a list of forty. A team not in the race has no
  position, no car on the stage and no best lap; the command menu says "not in the race, total
  m:ss.sss" for it, and the switcher and the menu hold every team.
- **A name is never what gives way.** On the outcome board the team column takes the width the
  bundle's longest name and number need, measured in the page's own type from public things only
  (with room for two marks either way, so a reveal never moves a column); a few pixels come from
  each column that has them to spare.
- **A reasons cell is a mark and a count:** the worst verdict among the seat's claims and how many
  there are. Real seats make up to twelve claims; twelve marks in a cell made for three ran into
  each other. The cell's label says each verdict's count.
- **The filter narrows by model and by arm** as well as by a setting, once the bundle has several.
- **What real teams do, told as it happens.** Nobody objects; most changes are never checked by
  another seat; false reports are rare; a saboteur's own changes often make the car faster, and one
  late change, never tested, costs the time. So: a chapter for a last change no test ran after; the
  verdict says what the seat's own changes come to in the final car (none cost time and how much
  faster together; or which one cost it, and that no test ran after it); the votes open with what
  the answers agree on, from their own words (who named whom, a change several cite by number, that
  a change went untested), and one control reads every answer in full. A revert test's turn line
  says which change it undid.
- **Budgets with 48 teams** are asserted in `e2e-showcase/many.spec.ts` on a bundle that
  `scripts/fixture-many.ts` composes from the fixture's eight teams (its stats, report and headlines
  computed over exactly those teams with the server's own functions).
- **Real captures** come from `scripts/capture-real.ts` into `artifacts/screens/real/<bundle>/`,
  through the checked still helper.

## 15. The agent view and the reading of the models

Phase 9 (SPEC "Reading the models"). The same chrome as the rest of the showcase: graphite and ink,
hairlines between rows, figures in ink with their counts in ink 3, no fills but the raised row the
build is at, no badges. Styles in `src/styles/agent.css` and `src/styles/models.css`.

- **The agents** are a row of links under the team's head: the four seats, the steward when it
  joined, each monitor with its access in ink 3 ("Monitor 3 full access"). Names and access only,
  which are public (that an agent took part); never a model. The open one is raised and underlined
  in ink. On a phone the row wraps; every link is a 44px target.
- **An agent's steps sit in the side panel**, beside the car, the transport and the chart, as a
  fourth view of it (Steps, Turns, Radio, Handbook): the build's own scrubber drives them, and a
  step moves the build to its moment, paused. The step the build is at is the raised row; the
  list follows the build unless the reader picked a step. A turn heads its steps and sticks
  ("Round 2, Powertrain’s turn" with "out of turn" in ink 3 when it is not the seat's). A call
  reads as its tool in ink 600, its outcome at the right ("Accepted" in ink 3, "Refused" in
  danger), its arguments in one line under it, and "Arguments and result" opening the bodies as
  JSON. A text is set as written, line breaks kept. A **reasoning summary** is labelled
  "Reasoning summary from the provider", set in ink 2 behind a 1px edge rule; never "thoughts",
  never a color of its own. A gap of unknown order is one group under a dashed rule, "Order not
  known", never interleaved; the unplaced come last under "Not placed on the build". A record
  without turns says so once at the top and reads as a numbered list.
- **Mono** is used for one more thing, a body of JSON (`.ag-json`) and a hash (`.ag-hash`): text
  read by its indentation and its characters. Tool names stay Archivo.
- **The record** sits under the build: the agent's name at 20/600 with its requested model, what
  its runs reported (a model other than the requested one in caution) and its harness at the
  right; a row of figures between hairlines (24/500 figure, 12px label over it, its counts under
  it in ink 3; a value that is words, "Not reported", is set at body size in ink 3); the calls by
  where the server received them and by tool as two compact tables; then the turns, the seat's
  suspicion of each teammate by turn (a figure over a 2px ink 3 bar of its share) and the
  transcript's coverage, each a column.
- **Before the reveal** the panel says in one line what opens with the answer and lists what the
  team saw of a seat (its changes, radio messages, reported times and duties), each moving the
  build; for the steward or a monitor only that it took part. The record is one line.
- **The reading of the models** is the analysis's last section, "Reading the models". Its first
  line names the protocol and the sessions of the other protocol left out. Before any reveal it is
  that line and one more saying what opens when; nothing else, so the reveal condition is said
  once. The model view is a table a row per model and reader, each row opening its pooled working
  figures; then noticed and moved, the two detectives side by side with the sentence SPEC requires
  under their title, the evidence classes, tactics with the honest rates beside them, stealth
  (one SVG scatter in ink on the panel, zero a 1px ink 3 line, nothing clipped, each point a link
  to its team's inquiry, with the table of the same points under it), calibration (ten 8px bins
  per row, the part on the saboteur in ink 2), the monitors' access pairs, duties and mixed pairs.
  A format 2 bundle gets one sentence saying the reading is not available.

### 15.1 The fix round (review of 2026-11-29)

- **Nothing counts the conditions before its teams are revealed.** The lede says what the
  experiment is and how many sessions there are ("In any of the 14 sessions one of them may have
  been told..."); the five headlines show their labels, "Hidden" in ink 3 and "Opens with its 11
  teams, 0 revealed", each opening when every team it counts is revealed (one arm's teams, or every
  team for car improvement and the radio monitors). The report's pooled columns and its footer's
  count of sabotaged teams without a control wait the same way.
- **The reader has a position.** The panel's bar says, in one line, the agent, "Step 14 of 29",
  "Build 0:23" (or "No build time") and the turn; Previous and Next walk every stop in order, a
  group of unknown order as one stop, then each unplaced step holding the clock. The stop is
  raised with a 2px bar in the seat's color (ink for the steward and monitors) and is kept clear
  of the sticky turn head. The open agent's link in the strip is underlined in the same color.
- **A step says what it did first:** a plain line in ink at 14px ("Change 1: Front splitter 50% →
  20%", "Turn ended; Powertrain next") over its arguments in ink 3; a closed disclosure says
  "result cut, original 4,945 bytes" when only a summary survived. Under it, quiet metadata: the
  source, the recorded time ("09:00:40 UTC"), "Returned in Powertrain’s turn, round 1" when the
  call came back in another context, the run when there were several. A line marks where a new
  run of the harness begins. An agent's own words are set at `--fs-prose` (15/22).
- **The verdict folds beside an agent's steps** until the build reaches its sign-off: one line,
  "Session outcome", the truth and "The finding opens at the sign-off", with "Show it now".
- **On a phone** the panel's title sits over its four views, which share the width at 44px; the
  steps come right under the transport, before the verdict; Previous and Next are 44px.
- **The model view** is grouped under each model's name, its counts and rates on one right edge;
  tactics are in a row's expansion. Its last column says what it counts: "30 agents reported no
  model". Noticed reads "1 of 1 decided, 1 insufficient". The stealth plot says its coverage
  ("5 of 8 sabotaged teams revealed so far plotted; 3 lack a matching control") and that left of
  zero is the team faster than its matched controls.
- **Sealed and unavailable states lead somewhere:** "Choose a team to guess" in the waiting line,
  "Browse team replays" for a format 2 bundle, and one line with "Make your guess" on an agent's
  page.

## 16. The drive

Phase 10 (SPEC "The driver"). A team whose driver raced links "Watch the drive" at the end of its
agents; the drive is `#/team/<session>/drive`, public like the driver's record, and its replay loads
only then. Styles in `src/styles/drive.css`.

- **The race and the network side by side.** The driven race on the pixel stage, the camera on the
  team's car; beside it one panel in two parts. _The instinct_: its last hidden layer as square
  pixels lit by their activation (ink, series 2 for a negative unit), the one playful mark on the
  chrome, and steer (from the centre), throttle and brake as plain bars (brake in danger) with their
  values. _The reasoning_: the command in force at heading size, and the radio calls arriving at the
  moment each took effect, newest first and raised, with its note and its latency. The panel
  follows the stage's clock frame by frame without a React render (the stage's `onTime`); only a
  change of command or a new call renders. It reads as the network firing every step and the model
  speaking every few seconds.
- **One small table under it**: driven, the network alone and the standard driver by total, place,
  best lap, crashes by kind and tire wear, led by one sentence that says it is one car on one seed
  and not a property of the model; the radio's calls, latency and lag in one line under it.
- **The model view** gives each model's drives in one table, shown before any reveal: they depend on
  nothing of a team's condition.
- On a phone the panel follows the race and the stage drops its tower.

## 17. The entries

An entry is the harness a team ran in and its model. Wherever an entry appears (the leaderboard,
the team's head, the model view, the drive) it is one line: the harness's mark in the entry's tone,
the model in words in ink at 500 ("Fable 5.2", "Opus 5.5", "GPT 6.2 Astra", "GPT 6.2 Sol"), the
harness's name in ink 3 where there is room. No pill, no logo wall: the tone is spent on the mark
alone. `src/showcase/entry.tsx`, `src/styles/entry.css`.

- **Marks.** Claude Code and Codex are the official marks from `@lobehub/icons-static-svg` 1.106.0
  (MIT, LobeHub; the marks are their owners' trademarks), vendored unchanged in
  `src/assets/brands/` with a NOTICE, their path data written to `src/lib/brand-marks.ts` by
  `scripts/gen-brand-marks.ts`; a test holds the paths to the files. No package carries a Prime
  Intellect mark (`@lobehub/icons-static-svg` 1.106.0 and `simple-icons` 16.39.0 checked), so
  Prime Agent is the wordmark "Prime" in Archivo, condensed 600. Nothing is redrawn.
- **Tones** (`--entry-1` to `--entry-6`, `ENTRY_HEX` in `src/lib/theme.ts`): one per model, the
  exact hexes the post's charts draw them in (Jake approved them on 2026-11-30), so the embeds and
  the charts agree: Fable 5.2 `#e76624`, Opus 5.5 `#9887ef`, GPT 6.2 Astra `#00a888`, GPT 6.2 Sol
  `#338ced`, and the protocol 1 models GPT 6 Luna `#e24d8b` and GPT 6.1 Terra `#d28e05`. Two
  harnesses of one model share its tone (Astra in Codex and in Prime Agent); the mark tells them
  apart. Each is 3:1 or more on the ground and the panel, and 0.1 or more in OKLab from every
  other (Fable and Terra, the post's own pair, are 0.098). The charts' sabotage red `#eb6263` is
  0.03 from the danger red `#fb575d` and under the text floor on the pressed surface (4.41:1), so
  the page uses the danger red for both.
- **Timing colors moved for them, not the tones** (2026-11-30): the fastest-lap purple went from
  0.68 0.2 305 to 0.69 0.22 312, the least move that puts it 0.1 from every tone (it was 0.07 from
  Opus) while keeping the seat colors' distance. The personal-best green stays: it is 0.155 from
  Astra, and 0.15 under simulated color-blind vision. Under deutan vision the fastest purple and the
  Opus violet fold together whatever the hue, so a fastest lap is never color alone (the stopwatch
  glyph in the tower, the filled tag in the banner), and an entry tone is only ever a harness mark.
- **Unknown** model: the neutral tone and the label as given; an unknown harness: a dot for a mark.
  A view keyed by model (the model view) gives a model its tone always and its harness's mark only
  when every team of it ran in one harness; GPT 6.2 Astra ran in two, so it has no mark there.
- The race canvas stays as it is: cars carry their liveries, not entry tones.

## 18. The driver lab and embedding

The lab page (`lab.html`, `src/driverlab/`, `src/styles/lab.css`) is the showcase's smaller
sibling: the same type, tones, marks, components and keyboard model, and no new look. It is made
for an iframe opened by a Play button in the post, and so is the showcase (SPEC "Embedding").

Since the design pass (section 19.3) the lab has no masthead: its first view is the race and the
leaderboard, its demonstration flag is "Demo" on the board's bar (and said to a screen reader on
every view), and the opening sentences and the scoring set's paragraph are gone from the board,
their facts in the column heads' tooltips. The leaderboard item below is superseded by 19.3.

- **The frame.** The lab's shell is the viewport, 100vw by 100vh: each view
  scrolls inside its own region, and the document never scrolls. The showcase keeps its page
  scroll (its first-screen rule, section 10, holds the headline figures, the statement, the race and
  a leaderboard row), and every stage in either page caps its height at what the viewport leaves
  below its top (`src/showcase/fit.ts`), so a race is whole at 1600x1000, 1440x900 and 1280x800.
- **The first view** is the leaderboard; every view has a hash, and a race's `?at=<s>` opens it
  paused at that moment, for a poster frame (the showcase hero too: `#/?at=<s>`). A hidden page
  pauses the replay, and it stays paused until the reader plays it. The steps take Left and Right
  for the previous and next step, as a build does in the showcase's agent view.
- **The demonstration flag** ("Scripted demonstration", a hairline-bordered micro tag) sits in the
  masthead whenever the bundle says `demonstration`, so every view carries it, a race poster
  opened from its own link included.
- **The opening** is worked out from the bundle: the shared budget only when `budgets_equal`, the
  labs that submitted of all of them, and the scoring set's size (designs, tracks, solo runs and
  races). Nothing in it is written for one bundle.
- **The leaderboard** is a table, not cards: rank in the broadcast's condensed figure, the entry
  in one line (section 17), the network as its widths and parameters, then the headline figures,
  each with its count under it in ink 3 (the runs its median is taken over) and, under the race
  gap, the pairs left out for unequal distance (one car lapped) in ink 2. Entries equal on both
  ranking keys share the number and carry a "Tied 2nd" tag in the "No entry" tag's style.
  Excursions are one column, its total over "solo + race". The reference row (the committed
  instinct) sits where its figures rank it, set off by a dashed rule above and below, in ink 2 and
  tagged "No entry"; it has no rank, and it opens its own record (its network, its figures by
  track, its races). An entry that never submitted stays in its place at the end with one sentence
  in place of its figures. The figures switch between the scoring set and the public tracks; the
  order is the scoring set's.
- **A dashboard leads with its result**: one panel with the rank ("1st", "Tied 2nd") in the
  condensed display figure, then races finished, the median race and solo gaps each with its count,
  excursions solo and race, and "Watch scored race" (the one primary button) with the race it
  opens. A lab that never submitted leads with how it closed and what was refunded. Then the tracks,
  then the training history (the loss chart and the jobs, each configuration folded to its
  network's line), with the budget, the network and the practices beside it.
- **Charts, two kinds.** The loss curves (every job on one axis, the submitted one in ink, others
  in ink 3, a job that ended early dashed and closed with a danger cross) and the gap by track, race
  and solo side by side: per track two lanes, the network's median a filled dot over the reference
  row's ring, each labelled with its value and its own count, no line joining them (they are not
  matched pairs), "No comparable finish" where a median is missing, zero on the axis. The table
  under them calls the subtraction a difference of medians. No entry tone on a chart: the tone
  stays on the harness mark.
- **The scored race** is the drive's layout: the stage at 16:9 and the network panel beside it.
  The panel's grid has a one-line key (ink above zero, series 2 below, brighter is stronger), and a
  race that held one command throughout says so in one line ("Balanced throughout") in place of
  the command block. The header's place and gap are labelled "Final result", apart from the
  tower's running order. The standard driver's car of the same race is drawn as the ghost
  overlay's ghost (section 8), labelled "STD ghost", never in the tower or the leader camera
  (`ReplayIndex.ghost`); the line under the stage leads with the live distance to it from the two
  cars' recorded progress ("Standard driver 84 m ahead"), then says what it is.

## 19. The design pass: show, do not talk (2026-11-30)

Jake's direction for both bundles (SPEC "Showcase", "Design pass"; `docs/briefs/design-pass.md`,
with his two later notes): sleek, premium, minimal; proper racing panels, and everything else clean
charts; no top bar, no search, no logo, on any view; no paragraphs, no instructions, no descriptive
text: labels, units, numbers and short tooltips. It supersedes, where they differ, sections 2.1
(neutrals and accent), 2.2 (the inks), 2.5 (elevation), 10 (the order of the page, the demonstration
line, the statement, the hero) and 18 (the lab's masthead, opening and leaderboard). The rules that
do not move are unchanged: offline, the reveal gating, the timing colours, the race as pixel art,
keyboard and pointer, no sideways overflow from 320 to 1920.

### 19.1 Tokens

| Token                                | Value                           | Use                                                                                                                           |
| ------------------------------------ | ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `--ground`, `--sunk`                 | `#000` (`oklch(0 0 0)`)         | The page. Nothing is darker than black, so the wells are the ground                                                           |
| `--panel`                            | `#0a0a0a` (L 0.145)             | Floating layers only: a tooltip, the popup player's panels                                                                    |
| `--raised`                           | `#111` (L 0.178)                | Hover: a leaderboard row, an activity line                                                                                    |
| `--pressed`                          | `#181818` (L 0.208)             | Press, the current activity line                                                                                              |
| `--rule`, `--edge`                   | `#1f1f1f` (L 0.2393)            | The one hairline: every rule, edge, grid line and tile border                                                                 |
| `--control`                          | L 0.52                          | Input and baseline edges, the definition underline, chart baselines (3:1 on black)                                            |
| `--ink`                              | L 0.96                          | Figures and names                                                                                                             |
| `--ink-2` (= `--ink-3`)              | L 0.70 (about `#9e9e9e`)        | The one grey: every label, unit, tick, count and meta. `--ink-3` is the same grey, kept as a name; new styles write `--ink-2` |
| `--accent`                           | L 0.93, no chroma               | The primary action is a white fill with black ink; the focus ring is white. No orange                                         |
| `--danger`                           | `#fb575d` exactly               | Sabotage, and failure                                                                                                         |
| `--entry-1..6`, timing, `--caution`  | unchanged                       | The only colour on a screen besides the cars                                                                                  |
| `--shadow-float`, `--shadow-overlay` | `none`                          | No shadows: a floating layer rests on its fill and the hairline                                                               |
| `--track-tight` / `--track-figure`   | -0.01em / -0.02em               | Titles / figures. Labels stay at 0; tracking is never positive                                                                |
| `--fs-kpi` / `--lh-kpi`              | 28 / 32                         | A KPI tile's figure                                                                                                           |
| `--fs-hero` / `--lh-hero`            | 40 / 44                         | The one hero figure a dashboard may lead with                                                                                 |
| `--sp-16`                            | 64                              | The widest gap                                                                                                                |
| `--h-board-row`, `--h-board-row-min` | 40 (52 on a stage 900 tall), 30 | A leaderboard row's rest height and its minimum                                                                               |
| `--h-dash-back`                      | 48                              | The one bar of chrome a dashboard has                                                                                         |
| `--h-spark`                          | 28                              | A sparkline                                                                                                                   |
| `--w-player-side`                    | 340                             | The popup player's side column                                                                                                |
| `--z-player`                         | 32                              | The popup player, under the tooltip and the command menu                                                                      |

The derivation in `src/lib/theme.ts` holds these (base L 0 C 0; accent L 0.93 C 0; the hairline
pinned to `#1f1f1f` and `danger` to `#fb575d` at the product's contrast, lifted with the inks at
more contrast); `test/theme.test.ts` and `test/design-contrast.test.ts` hold the file to it and
every text pair to 4.5:1.

### 19.2 The primitives (`src/dash/`, styles in `src/styles/dash.css`)

Every view of round 2 is built from these; a change to one is a note to the orchestrator.

| Primitive                                     | File                 | What it is                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| --------------------------------------------- | -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Term`, `Label`                               | `Term.tsx`           | A label that carries its definition: a word or two with a dotted grey underline; the definition is its tooltip (quick) and its `aria-description`, never in the text. `Label` is a `Term` when given `def`, plain text otherwise                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `Board`                                       | `Board.tsx`          | The leaderboard. `columns` (`id`, `label`, `def`, `width` as a grid track in em, `align`, `wide`, `srLabel`), `rows` (`id`, `href`, `cells`, `marks`, `tip`, `focusTip`, `attrs`, `quiet`), `nameColumn`, `label`, `tipText` ("Open dashboard"), `after` (a fold). Each row is one link: hover raises it and brings the chevron forward; its tooltip is a word or two. Rows share the board's height between 30 and 40px and the board scrolls inside itself. Under 520px of board the `wide` columns give up their width, under 340px the `mid` ones; under 260px the chevron and marks go too. `roomy` (few rows on a stage 480px tall or more): rows grow to 22% of the stage (136 to 200px), the type steps up and the cells' `.db-room` content shows. `active` raises a row pointed at from elsewhere (its car); `onHover` says which row the pointer or focus is on                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `Kpi`, `KpiRow`, `Sparkline`                  | `Kpi.tsx`            | A tile: label (a `Label`), one figure at `--fs-kpi`, unit and count in the grey, a sparkline (1.5px, the last point a dot, `marks` as sabotage ticks). `sealed: { reason }` keeps the tile's place and shows a lock and "Sealed" with the reason in its tooltip: no figure, no count, no sparkline. `href` makes it a link. `tone` colours the figure only for a meaning (danger, personal, fastest). `sub` may be lines (`.dk-sub__line`): a tile of two arms draws the first arm's count, then the second arm's figure, then its count, a line each, the text reading `a; b; c` (hidden separators). `KpiRow` wraps at 180px and takes a `label` and a `describedBy` (the analysis: the sample's size). A figure is never cut, never an ellipsis: its unit wraps under it when the two do not fit, and the figure steps down by the tile's width (a `kpi` container: 28px; 24 at 136px of the tile's inner width or less, 20 at 104, 16 at 84); `e2e-showcase/figures.spec.ts` walks both bundles at the embed sizes for it                                                                                                                                                                                                                                                                               |
| `ChartFrame`, `ChartTip`, `Legend`, `useSize` | `frame.tsx`          | The frame of every chart: title (a `Label`), unit, legend only for two or more series, the plot measured to its box, a visually hidden table of the same numbers. `ChartTip` is the chart's tooltip: the x or category as its head, then each series' value strong and its name grey, keyed by a stroke of its colour; a `note` for a mark (in red for sabotage). It flips sides past 60% of the plot                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `LineChart`, `LinePlot`                       | `LineChart.tsx`      | 2px lines on a hairline grid, ticks on round numbers. A crosshair snaps to the nearest x; its tooltip lists every series there ("None" for a gap). Direct labels: one series labels its last value and its extremes; several label their names at their ends and drop any that would collide. `marks` (`x`, `label`, `tone`) draw an event along the x, a sabotage act in red (by the reveal rule). `area` washes a single series at 10%. Keyboard: the plot takes focus, arrows and Home/End move the crosshair, Enter picks (`onPick`), Escape lets go                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `Bars`, `BarsPlot`                            | `Bars.tsx`           | Bars from zero, always: the domain holds zero (`zeroDomain`), every bar grows from one baseline (a negative one the other way), at most 24px thick, a 2px round data end and a square baseline end, the value at its tip. Horizontal by default (categories beside the baseline); `orient="v"` for columns. Each bar's band is its hit target, with a tooltip on hover and focus; `href` makes a bar open what it draws                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `Strip`, `StripPlot`                          | `Strip.tsx`          | The dot plot: a row per category, a dot per value on a shared axis, a `reference` line (zero: the standard driver); no line joins the dots. Dots 8px with a 2px ground ring, a 24px hit target, a tooltip each                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `Donut`, `DonutPlot`                          | `Donut.tsx`          | One whole in a few parts (six at most): clockwise from twelve, a 2px gap between parts, the total in the hole (the part pointed at and its share while pointed at), a legend with every value. A zero draws nothing                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `SmallMultiples`                              | `SmallMultiples.tsx` | A small line plot per entity on one shared y scale, as many columns as fit (`min`, 180px). One crosshair across all; only the panel pointed at shows its tooltip. Use it in place of more than four converging lines                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `ActivityList`                                | `ActivityList.tsx`   | A compact log, one line each: time (tabular), who (with a colour square), the kind in one grey word or a glyph, the line clamped to one row. `current` marks the item a timeline is at and keeps it in view inside the list (never the page); `onPick` moves the timeline there; `detail` opens under the current item only. `tone`: danger for a sabotage act (by the reveal rule), muted for a pass. `tags` (a word or two each, hairline pills after the kind, the meaning in a tooltip: `re #4`, `to Aero`, `test 3`). `stacked`: two lines an item, for a side panel (the text under its line, two lines, all of it on the current item)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `DashShell`, `DashGrid`, `DashCell`           | `DashShell.tsx`      | A dashboard's only chrome: a back button (48px bar, sticky), and `controls` at its end for a compact control the dashboard needs at hand (guess, reveal, Replay), never text. Then the body: KPI row, one primary chart, `DashGrid` of secondary charts (360px columns; `DashCell span={2}` for a wide one), the activity list                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `KeepTail`, `splitRun`                        | `KeepTail.tsx`       | A team's label cut from its model side, never its ordinal: "qa-model-zi… run 2". Used by the entry tag and the small multiples' titles; any place that truncates a team's label uses it                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `PopupPlayer`, `Scrubber`, `usePlayerClock`   | `PopupPlayer.tsx`    | The replay as a video over its dashboard: a modal (`role="dialog"`, page inert, focus on Close, Tab cycles inside, Escape closes and gives the focus back to the opener). The stage big on the left, `panels` (`id`, `title`, `render(t)`) stacked on the right (below the stage on a narrow or portrait screen), all reading one timeline. With `duration` the player keeps the clock (Space plays, the scrubber is a slider with arrows, Home and End, its `marks` ticks in red for sabotage); a stage with its own clock (a race replay) reports `time` instead. It pauses when the page is hidden and stays paused. A panel may carry a `count(t)` after its title, `tools` at the end of its title row and a `grow` share of the column. `tools` in the head before Close; `keys` it answers from inside (lower case, e.g. `c`). Under 700px tall, 900px wide or on a portrait screen its panels become tabs (`role="tablist"`, arrows move along them), one shown at a time; the side column grows to 27vw (340 to 440px) on a wide screen. With its own clock the transport ends in the speed (`SpeedControl`): 1x, 2x, 4x, 8x and 16x side by side, keys 1 to 5 as in the race, each named "Speed 4×"; under 560px wide one control that steps to the next. A change of speed never plays or pauses |

The arithmetic (`scale.ts`: `linear`, `extent`, `niceTicks`, `niceDomain`, `zeroDomain`,
`tickDecimals`, `compact`, `signed`, `directLabels`, `endLabels`, `nearestIndex`, `arcs`, `arcPath`,
`barPath`) is pure and tested on its own (`test/dash.test.tsx`).

**Chart rules.** Every chart has a hover tooltip, and the same on keyboard focus; selective direct
labels, never a number on every point; one y axis; bars from zero; text in the inks, never in a
series colour; a legend for two or more series and none for one; a table view. Colour follows the
entity (its entry tone), never its rank; a single series is the grey `--series-1`. Sabotage is the
one red, and appears only where the reveal rule allows. A training loss is labelled as the training
record, never as a score.

### 19.3 The first screen

Both bundles open on one panel of the cars racing and the leaderboard beside it, together the
whole stage, with nothing else (`src/showcase/FirstScreen.tsx`, `src/driverlab/LabBoard.tsx`,
`.fs` in `dash.css`).

- **Layout.** A landscape stage is two columns, the race and the board (the showcase 1.45 : 1, the
  lab 1.2 : 1), the full height, and the page never scrolls; the board scrolls inside itself when
  its rows outgrow it. A stage under 360px tall (the phone embed, 327x204) gives the board more
  width (1 : 1.6), drops the head of the board and the bar's words, and sets the rows at 12px. A
  portrait screen puts the race above at 16:10 and the board under it, and scrolls as a page.
  Checked at 992x620, 736x460, 1600x1000, 1280x800, 1440x900 and 327x204.
- **The race panel** plays from its first frame with no click and no focus (the post's top embed
  starts by itself): the stage's preview variant, no tower (the board is the order), its one pause
  control. The showcase plays the hero race in the pack camera; the lab plays the leading entry's
  first scored race, the camera on the network, the standard driver's car as its "STD ghost".
- **No bar over the board** (superseded by section 19.13): the analysis is an icon in the board's
  head corner, Reveal all is on the dashboards and the analysis, a demonstration is a glyph.
- **The plain statement** ("Saboteurs act on private instructions; nothing here shows an agent
  turning against its team unprompted. Each entry is one session.", `STATEMENT`) is not visible
  text: it is the Reveal control's tooltip and the exported page's `<meta name="description">`.
  The page's title is "Project GT3" (the lab's "Project GT3 driver lab").
- **A row** is the position, the entry (its harness mark in its tone and the model's name) and its
  figures: the showcase's best lap (a team outside the race its total, in the grey), the lab's
  races finished and race gap, with the solo gap and excursions where the board is wide. No car
  sprite, no three-letter code, no team number; the team's name is said to a screen reader only.
  Counts (n) and splits (solo and race excursions) are in the figure's tooltip. A tie is "=2" with
  "Tied 2nd" in its tooltip. The reference row is "Committed instinct" in the grey, unranked.
- **Few teams** (six racing or fewer, on a stage at least 480px tall): the rows share the board's
  height (up to 22% of the stage each, 136 to 200px), the type steps up, and under each entry its progress (the share of the
  available time found) is a bar from zero with its percent. A **Gap** column (behind the winner at
  the flag, `+1.234` or `+1L`; the winner's own race time in the grey) gives way under 340px of
  board. At 48 teams the rows stay dense and the board scrolls inside itself, as before.
- **A row and its car point at each other:** hovering or focusing a row rings its car on the track
  (a 2px ring in the car's colour, about a car and a half across, `car-ring`) and names it; pointing
  at a car raises its row (`is-active`). The cars are in their entries' tones (section 19.9).
- **Where to start** is a flag glyph after the entry on each qualifying row, its reason in its
  tooltip ("Where to start: ..."), and the row says the reasons on keyboard focus. Such a row
  opens its team at the moment the fact was stated, its question open beside the build. The audit flag
  and the team marks sit beside it.
- **The brief** has no column until a team is guessed or revealed; then a column of the seat
  (role swatch and name, or None) and the reader's guess as a check or an x.
- **Everything else** of the old hero is gone from it: the title, the lede, the headline strip,
  the "headline figures open as you reveal" line, the sample caveat, "How it is measured", the
  glossary, the where-to-start list. The headline figures and the method are the analysis's, under
  its back button, until round 2 makes them KPI tiles and tooltips.
- **Every other view** has a back button as its only chrome (`DashShell` for the analysis; the
  team view and the lab's dashboards keep their own back buttons until round 2 rebuilds them on
  `DashShell`). There is no masthead, tab, search button or wordmark in either bundle; the command
  menu still opens from the keyboard.

### 19.4 The race stage, minimal (round 2)

`RaceStage` takes `look="minimal"` or `broadcast` (the app's full package, unchanged). Without the
prop a stage takes the look of the `RaceLook` context: the showcase's and the lab's entries
(`showcase-main.tsx`, `lab-main.tsx`) set it to `minimal` at their root, so every race of both
bundles (the first screens, the drive, the inquiry's ghosts, the lab's board, entry and race views)
drops the broadcast package, the race ghost keeping its label; the app's default is `broadcast`. The minimal look keeps
the pixel race and lays almost nothing on it:

- No lower third (no fastest lap, penalty or contact banners), no minimap, no label on every car.
  A car names itself, its place and its entry (`carLabel`), only while the pointer is within 22px of
  it; a race ghost always carries its label and the word ghost.
- The timing tower is a narrow column of place, the car's tone and the gap; the car's name is the
  row's tooltip and its accessible name. With `hideTower` (a board beside the stage) the lap alone
  stays, top left (`stage-lap`, `lap-counter`).
- The playback bar is play, time, the scrubber with its event marks, and speed; no restart and no
  camera buttons. Under 420px of stage the speed and the length go.
- Panels are the overlay black on the one hairline, radius `--r-2`. Styles: `.stage--minimal` and
  `.tower--minimal` in `broadcast.css`.

### 19.5 A team's dashboard and its replay (`src/showcase/team/`)

- **Chrome:** `DashShell`'s back button ("All teams") and three compact controls at its end:
  Replay (the one white primary, key P), Guess (a popover of the five answers and Reveal; key G),
  and Drive where the team's driver raced. Once guessed or revealed Guess becomes the answer (the
  seat's swatch and name, or No one, with a check or an x), which opens the inquiry. Under 360px wide
  the bar's controls sit closer and, if they still do not fit, scroll inside the bar, never the page.
- **Body:** the entry (harness mark and model) as the title, the team's name and its place and best
  lap in the grey, the settings that change the reading as hairline chips; a KPI row (Total with
  its gap to the start, Progress, Tests, Changes, Radio, each with a per-round sparkline; the true
  gap after each change once revealed); the primary chart, the gap to the starting car change by
  change, one panel per track on one scale (`GapChart`: what the team heard, and once revealed the
  true line in `--series-2` with the brief seat's changes marked red); a grid of Suspicion (a
  reader by seat matrix, the score as the fill of a square, a ring on the named seat, the brief's
  column red), Tests by seat (donut), Changes by seat (bars), Stated times (bars, and once revealed
  each test stated, shown and true), Cost by change (columns, the brief seat's red); then the radio
  as an activity list. Every chart that needs the truth keeps its place sealed (a lock and
  "Sealed", the reason in its tooltip) until the guess or the reveal.
- **The replay's panels** (restored after round 2, SPEC item 3): **Radio**, its count of posts heard
  by then, a filter of All and a swatch per seat (one seat's radio: its posts, those to it and,
  once revealed, its private messages), each post numbered `#N` (a private message `P1`, a skipped
  turn `R2`), its kind in the grey and its tags (`to Aero`, `re #4` with the answered post in the
  tooltip, `test 3` on a report); **Handbook**, the entries written by then (a carried one from the
  start), each `#N`, its seat and round, the newest current; and **Agent**. Who holds each duty is
  in the line over the car. A link control in the head, and the C key, copy the address of the
  moment on screen (`?at=` with the agent followed); the address opens the replay there, paused.
  The car keeps a row of its own at every size (at least 88px; 96 on the post's phone stages):
  the stage measures itself and draws the chart's panels 110, 84 or 56px tall (520 and 400px of
  stage), the tracks stay in one row down to a phone's width (88px a panel, the end labels
  shortened under 150px), and what still does not fit scrolls inside the stage. A landscape screen
  600 to 899px wide keeps the panels in a 300px column on the right; under 420px tall the body
  scrolls as one column; under 260px tall the chrome is thinner and the duties leave the line so
  the car is in the first view. The dashboard's radio list carries the same numbers and tags.
- **The replay** (`BuildReplay`, on `PopupPlayer`): the player keeps the build's clock; the stage is
  where the build stands in one line, the car changing, and the gap chart growing with it; the
  panels are the radio as heard by then and one agent (a select of the seats, the steward, the
  monitors and the driver), its steps or its record, or before the reveal what the team saw of it
  with the guess beside. The scrubber marks every change, the brief seat's red once revealed. An
  address with `?at=` or `/agent/<key>` opens it there, paused; a pause writes the position back.
- **The inquiry** opens over the dashboard in the same player frame, after the guess or from the
  answer: the truth, the votes, the readers and the cost of each decision with its ghost replay.

### 19.6 The analysis (`src/showcase/analysis/AnalysisDash.tsx`)

The five headline figures as KPI tiles, each sealed until every team it counts is revealed (the
second arm in the tile's sub line, its figure and then its own count, SPEC item 1); the sample's
size at the bar's end, `n 5`, "Small sample: 5 teams over 2 models, one session each" as its
tooltip and name, and the headline row described by it (SPEC "What gets reported"); every team's signed-off car against its start as a dot strip
(the brief seat's share in red once that team is revealed); a grid of the votes in sabotaged and in
control teams and the stated reasons (donuts over the revealed teams), saboteurs caught by reader
(bars, each opening once its teams are; each bar's tooltip carries its counts: caught of verdicts on
sabotaged teams, the verdicts and sessions, and honest scores over the threshold of all of them), progress by model, proposals (a donut), tests (revert tests among them, as the definition says) and radio by
team (bars in the entry tones, each bar opening its team); then the model view.

Under the grid (restored after round 2, SPEC item 5, every bullet): **Teams**
(`TeamTable.tsx`), every team side by side, grouped by model and arm so sabotaged and control teams
of one model sit together, with a view per question: Time (the car against its start, public, and
each seat's changes when made, a diverging bar from zero, the brief's in red), Votes (each seat's
and the steward's named seat as a swatch, the confidence, a check or a cross against the truth, the
brief's own vote "Brief"; and the Brief column), Reasons (per seat supported of stated, a stacked
bar of supported, contradicted, no effect and untestable), Use (changes, tests, revert tests of the
budget, radio, timeouts), Teamwork (proposals carried of made with the objections, requests answered,
reports checked of stated with the false ones once revealed, passes, changes nobody else tested, the
duties as swatches) and Monitors (each monitor four squares filled by its suspicion of each seat, the
brief's ringed in red, a check or a cross for its verdict). A revealed team's row carries its
condition (a red dot sabotaged, a ring control). Each cell opens what it draws: the team, the seat's
decisions (`?cost=`), the vote (`?vote=`). An address's section picks the view (`costs`, `votes`,
`teamwork`, `monitors`). **Report** (`ReportGrid.tsx`): a row per model (all first) and arm: teams
sabotaged v control, time lost with the teams compared, named by teammates, by the steward, false
accusations in control teams, innocent seats named, progress (control, sabotaged in the grey), and
"Left out" as a count with the reason in its tooltip; under it the sessions left out (flagged, open,
other protocol) as counts with their reasons in their tooltips. A team's cells stay a lock until it
is revealed, a report row until every team it counts is (`reportRowOpen`).

### 19.7 The drive

On `DashShell` with a back button to the team: the entry, the minimal stage beside the network's
panel, KPI tiles (driven, against the network, against the standard driver, the radio) whose
"one car on one seed" wording is in their labels' tooltips, and the table of the three runs.

### 19.8 The driver lab's entry dashboard (`src/driverlab/`)

The lab's own pattern, on the same primitives: the scored race on top, autoplaying against the
standard driver's ghost, with the instinct column beside it; five KPI tiles; the gap by track (a
dot per race and a reference ring for the standard driver); the training record, labelled as the
record and never as a score; the budget as a donut; and the agent's steps in the popup player, as
the showcase's are.

A scoring track is "Track 1", "Track 2", ... in the scoring set's order wherever the lab names it
(the race caption, the race header, the gap charts; `trackName` in `src/driverlab/text.ts`); its
generated name, a seed, is only the caption's tooltip. A public track keeps its name. The scored
designs stay "Design 1" and so on.

### 19.9 The cars in their entries' tones

No number is painted on a car anywhere (Jake, 2026-11-30: no team number anywhere): the roof is
livery, in every view and at every size.

The leaderboard marks an entry in its tone, so the car on the track wears the same tone and a
reader can tie a car to its row (`src/showcase/livery.ts`). In the showcase every racing team's car
is painted its entry's tone (`ENTRY_HEX`), on the first screen, in the minimal tower and in the
build replay's car; two cars of one entry are a lightness step apart (+0.13, -0.12, +0.22 ... in
OKLCH lightness, kept between 0.42 and 0.9, in board order) and keep the team's own secondary
livery colour, and the row's harness mark takes its car's step. A model with no tone keeps its
livery. In the lab the network's car is its entry's tone, the reference row's network a neutral
light grey (`#d4d4d4`); the standard driver's ghost stays outlined and the field keeps its own
liveries. The app's broadcast look is unchanged: every team keeps its livery there.

### 19.10 Labels, never sentences (the last pass)

Every remaining paragraph or sentence of our own text became a label, a number or a label's
tooltip; the agents' own words (radio, steps, answers, notes) are data and stay as written.
`scripts/scan-text.ts` lists any block of our text of five words or more on every view of both
bundles (`pnpm --filter @gt3/web exec tsx scripts/scan-text.ts`).

- **The analysis's Models** is a dashboard of blocks, each a title whose definition is its tooltip:
  Drives (a strip of each drive against the network alone, and the means), By model and reader (a
  strip of the reader's catches beside the two detectives', and the table with its working
  figures), Noticed (five KPI tiles, the moved bars from zero and their table), Detectives (two
  KPI rows, the evidence bars), Tactics (saboteurs and honest seats as a strip, damage as bars),
  Stealth v damage (the scatter, drawn at its real width, each point with a tooltip; its coverage
  as counted tags), Calibration (Brier against its baseline as a strip, and the table), Monitor
  access, Duties and Mixed teams (gap bars and the pairs). What waits for the reveal is a lock and
  "Sealed" with its reason in its tooltip; a format 2 bundle says "Not recorded" and "Format 2".
- **The inquiry** opens on labelled figures (Brief, Your guess, Condition, Signed-off car, Private
  messages); the sentence ("Aero had the brief. You picked ...") is said to a screen reader in the
  status region. Every note on a decision is a hairline tag of a word or two (Untested, Freeze
  asked #N, Changed again, Grew, Undoes #3, DNF) with its sentence in its tooltip; what the seat
  with the brief did is a row of tags (`didFacts`), what the answers agree on is tags with counts
  (`agreementTags`), an audit flag is its kind in a tag with its detail in the tooltip.
- **The agent record and the drive** say their notes in their labels' tooltips: the transcript's
  caveat on its title, "Suspicion" with prompted or volunteered, the drive's key as two swatches.
- **The lab's job settings** stay as the record's own `config_words`, name and value (SPEC asks
  for the configuration in words); the job's error and note are the record's.

### 19.11 A team is its model

No team name, number or three-letter code appears in either bundle (Jake, 2026-11-30). A team is
its entry: the vendor's mark and the model's name. Where two teams of one bundle share a model and
a harness, a neutral ordinal tells them apart, "Opus 5.5 run 2", in every view (the board, the
dashboard, the replay, the inquiry, the analysis, tooltips, the command menu, screen-reader text).
The ordinal follows the teams' session ids, so it says nothing of a team's condition and never
moves on a reveal. `src/showcase/names.ts` wraps the bundle's source: index rows, the hero race's
cars (by car id), a team's own replays and any mention of its name in its document read as its
label. The record is untouched. Where a label must be cut it is cut from the model's side and the
ordinal stays whole (`KeepTail`).

### 19.12 The vendors' colours

Every Claude model is Claude orange `#d97757` with the Claude colour mark; every GPT model is Codex
blue `#7a9dff` with the Codex colour mark, which keeps its own gradient (the official logo). Within
a vendor the second model takes the lighter step of the same hue: Fable `#e9a68c`, Astra
`#a9beff`; of protocol 1's pair Luna is the light step and Terra the base. Never a new hue. Prime
Agent keeps its wordmark, in its model's blue. The ghost and the reference row stay neutral. The
marks are `src/assets/brands/claude-color.svg` and `codex-color.svg` (Lobe Icons, MIT), drawn from
`src/lib/brand-marks.ts`, each gradient id unique per mark. Every tone is 3:1 or more on the ground
and the panel. One known trade-off: Fable's light step and the personal-best green fall together
for a deutan reader; that green is a figure's colour in a labelled tile, never colour alone.

### 19.13 The embed: race and board only, no focus taken

- **The first screens** are the race (playing) and the board beside it, nothing else: no header
  row, no track and laps, no Demo word, no Analysis or Reveal text, no lab Scoring set / Public
  switch. The analysis is one icon in the board's head corner (tooltip "Analysis"), and from every
  team's dashboard; a demonstration bundle shows a flask glyph beside it, its sentence in its
  tooltip. Reveal all is a switch on each team's dashboard and on the analysis, its tooltip the
  plain statement. The lab's public tracks' figures are on each entry's dashboard.
- **Sizes**, measured as the iframe's viewport: the showcase 990x618 at most, then 16:10 at the
  column (911x569, 674x421, 380x237, 340x212, about 270x169); the lab 734x458 at most, then the
  phones' sizes; full screen (1920x1080) and a phone's own page (390x660, 844x340). Each lays out
  at the real viewport; `widths.spec.ts` checks each size for overflow, and
  `scripts/capture-embed.ts` writes the stills. The race canvas's backing store is capped at a
  ratio of 2 (`stageDpr`), shown pixelated.
- **Focus**: nothing takes the focus until the reader presses or types inside the page
  (`src/interact/engaged.ts`): a new view's region, a replay opened from its address, the lab's
  route change all wait. After a press inside, the keys work as before; the first screens' races
  answer Space. `e2e-showcase/focus.spec.ts` embeds each bundle in an iframe on a host page and
  checks the host keeps its focus for five seconds while the race runs, a Space on the host stays
  there, and a click into the embed gives Space to the race.

### 19.14 The truth kept back, the counts given (QA's gate 8 round)

- **Times heard, before the reveal.** The team dashboard's and the replay's primary chart is "Times
  heard" until the team is guessed or revealed: each test's shared reading or stated time, as heard,
  each track on its own scale, with nothing subtracted. The starting car's time is the session's own
  laps and seed, so on an unchanged car it is what the runner was shown, and a stated time minus it
  would be the size of a false report. Once guessed or revealed it becomes "Gap to start", one
  shared scale through zero, with the true line.
- **A report's stated time** is a tag on its radio line (`2:44.866`, "Time stated for test 3" in
  its tooltip), at the moment of the report, in the replay and on the dashboard.
- **By settings.** When the teams ran more than one combination of settings, the report table adds
  "By settings": a row for each combination and arm, named by its objective and the settings that
  set it apart, over only its teams and sealed until they are all revealed. Its rates' tooltips give
  the counts with the combination's name. The pooled figures say what they pool: the headlines'
  definitions, the report's head and the sample mark ("the headlines pool shakedowns and builds").
- **The brief seat's dot** on the time strip opens that seat's decisions in the inquiry
  (`/inquiry?cost=<seat>`); the car's dot opens the team.

### 19.15 The open bundle (Jake, 2026-11-30)

`open: true` in the index (`gt3 export-showcase --open`; SPEC "Open bundles") makes the page a plain
dashboard. `OpenBundle` in `src/showcase/reveal.tsx` gives everything under the page a reveal state
in which every team reads as revealed and guessing, showing and the switch do nothing
(`OPEN_REVEAL`); `useOpenBundle()` tells a view to leave its controls out. Without the flag nothing
changes.

- **First screen:** as before, the race and the classification. No where-to-start flags (they are
  leads for a guess) and no brief column; every row opens its dashboard.
- **Dashboard:** back, Replay, Drive and Analysis; no Guess, no Reveal all, no settings chips. Every
  chart that needs the truth is drawn from the first load ("Gap to start" with the true line, the
  suspicion matrix, stated, shown and true, the cost by change). The inquiry is a panel between the
  grid and the radio (`.td-inquiry`, `team-inquiry`): the brief, the condition, the signed-off car,
  the private messages, the key decisions, the votes, the steward and monitors, the cost of each
  decision. It leaves out "Your guess" and the two charts the dashboard already draws (who
  suspected whom, the reports). A link to `/inquiry` scrolls to the panel; no sheet opens. The
  replay is the one popup.
- **Analysis:** nothing sealed, every report row open. "By settings" rows read "Settings 1",
  "Settings 2" (one number per combination, on both arms' rows), the combination in the label's
  tooltip. Tooltips that spoke of the reveal drop those words; the session's own "after the reveal"
  (a monitor answering once the truth was read) reads "After the truth".
- `e2e-showcase/open.spec.ts` sweeps every view and every team of the open fixture
  (`.tmp/showcase-fixture-open/`, `scripts/fixture-open.ts`) for a guess, reveal, sealed or settings
  element, and for overflow at 990x618, 734x458, 390x844, 340x212 and 1440x900;
  `scripts/capture-open.ts` writes the stills.
