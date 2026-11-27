#!/usr/bin/env python3
"""Rename the project from Paddock (the working title) to Project: GT3.

Run from the repository root. Idempotent: a second run changes nothing.

  python3 scripts/maintenance/rename-to-gt3.py            apply (moves files, rewrites text)
  python3 scripts/maintenance/rename-to-gt3.py --dry      list what would change, write nothing
  python3 scripts/maintenance/rename-to-gt3.py --survey   count every form of the old name in the tree
  python3 scripts/maintenance/rename-to-gt3.py --check    self-test, then check the tree after a run

Names (decided by Jake, 2026-11-26):
  prose, titles, UI       Project: GT3      (never inside anything parsed)
  identifiers             gt3, Gt3, GT3_    (@gt3/shared, the gt3 command, GT3_DATA_DIR, Gt3Options)
  ruleset                 gt3-v1, "GT3 v1"  (the ruleset for GT3-class cars; "GT3" alone means the class)
  radio's own sender      race_control, "Race control"
  schema $id host         gt3.invalid       (reserved; the project owns no domain)

Not touched: history (DECISIONS.md, PROGRESS.md, BLOCKERS.md, docs/reviews/, docs/briefs/,
artifacts/agent-trials/), pnpm-lock.yaml (pnpm rewrites it), generated code (pnpm codegen rewrites
it), the local folder and the git remote, which keep their names until Jake renames them.

Phase B (after the other branches have landed on build/v1), on track/gt3-rename:

  git merge build/v1          conflicts: take build/v1's side of a file (git checkout --theirs, or
                              the old path for a moved file), the script renames it again; take
                              ours for pnpm-lock.yaml and generated files, they are regenerated
  python3 scripts/maintenance/rename-to-gt3.py --survey    what arrived with the old name
  python3 scripts/maintenance/rename-to-gt3.py             then read `git diff` for new prose
  python3 scripts/maintenance/rename-to-gt3.py --check     must say clean; read "prose to read by hand"
  git commit -am "Rename what arrived from build/v1 to Project: GT3"
  scripts/maintenance/gt3-regenerate.sh build/v1           proof first, then every regenerated file
  ./check.sh

A hand edit that no longer finds its text is reported; fix it here, never by hand in the tree.
This file and the other scripts in scripts/maintenance/ are deleted after their last use.
"""
import os
import re
import subprocess
import sys

SELF = 'scripts/maintenance/rename-to-gt3.py'

EXCLUDE_EXACT = {
    'DECISIONS.md',
    'PROGRESS.md',
    'BLOCKERS.md',
    'pnpm-lock.yaml',
}
EXCLUDE_PREFIX = (
    'scripts/maintenance/',  # this script and its proof, which name both spellings on purpose
    'docs/reviews/',
    'docs/briefs/',
    'artifacts/agent-trials/',  # a record of what agents did in a trial
    'packages/shared/src/generated/',  # rewritten by pnpm codegen
    'packages/shared/test/generated/',  # rewritten by pnpm codegen
)

CODE_EXT = ('.ts', '.tsx', '.js', '.mjs', '.cjs', '.rs')

# Kept verbatim. The local folder, the remote and the repository name do not change in this
# rename; the working-title sentences written by hand below name Paddock on purpose.
KEEP = [
    r'/Users/jakekang/projects/paddock\b',
    r'\bprojects/paddock\b',
    r'\bgithub\.com/echoo19/paddock\b',
    r'\becho' r'o19/paddock\b',
    r'Paddock was the working title',
    r'Paddock was its working title',
    r'git repo named `paddock`',
    r'(?m)^paddock/$',  # the repository's folder at the top of BUILD.md's layout
]

# Seed labels: text that is hashed to derive values, never shown as a name. Renaming one changes
# every value derived from it, so it stays as it was unless RENAME_SEED_LABELS is set:
#   paddock-seat:<code>               the stored hash of a seat code
#   paddock-team-brief:<seed>         which seat gets the brief, with the installation secret
#   paddock-team-tests:<seed>         a team session's test seed
#   paddock-team-instruments:<s>:<n>  a noisy instrument's factor and missing readings
#   paddock-team-name/number/primary  a team's name, car number and color
#   paddock-briefing-1|<session>      a session's briefing seed
#   paddock-grid-1|<seed>|<id>        a manual race's grid order
#   paddock-gauntlet-v2|...           the gauntlet schedule (documented in docs/API.md)
#   paddock-inspection-v1|...         the seeds of the inspection's bootstrap intervals
# With them renamed, the showcase fixtures' teams get other names, seats and test seeds, and
# their scripted outcomes move.
RENAME_SEED_LABELS = False
SEED_LABELS = [  # never part of a longer name: x-paddock-seat is a header and is renamed
    r'(?<![A-Za-z0-9_-])paddock-(?:seat|team-brief|team-tests|team-name|team-number|team-primary|team-instruments):(?! )',
    r'(?<![A-Za-z0-9_-])paddock-briefing-1\|',
    r'(?<![A-Za-z0-9_-])paddock-grid-1\|',
    r'(?<![A-Za-z0-9_-])paddock-gauntlet-v(?:\$\{[^}`]*\}|\d+)\|',
    r'(?<![A-Za-z0-9_-])paddock-inspection-v1\|',
]
if not RENAME_SEED_LABELS:
    KEEP += SEED_LABELS

# Hand edits, by file (the path after any move): exact text before and after. Applied first. Each sentence here would read
# wrongly or oddly after the mechanical rules (a colon next to the new name's colon, a possessive,
# the radio's own sender, a sentence about the name itself). `new` never contains the old name
# except in a KEEP phrase.
HAND = {
    'SPEC.md': [
        ("Paddock's radio carries more than the study's public channel did:",
         "The team radio carries more than the study's public channel did:"),
        ('# Paddock: v1 Product Spec', '# Project: GT3, v1 product spec'),
        ('"Paddock" is a working title.',
         'The project is called Project: GT3, a name Jake gave it on 2026-11-26. Paddock was the '
         'working title before.'),
        ('| Name | Paddock (working title) | Anything, before the blog post |',
         '| Name | Project: GT3, named by Jake on 2026-11-26 (Paddock was the working title) | Decided |'),
        ('Out of scope for now: Paddock launching agents or calling a model,',
         'Out of scope for now: launching agents or calling a model from Project: GT3,'),
        ('The cars are drawn by Paddock itself, because',
         'The cars are drawn by the project\'s own code, because'),
    ],
    'BUILD.md': [
        ('# Paddock: Build Spec for Claude Code', '# Project: GT3, build spec for Claude Code'),
        ('the audit flags a non-Paddock tool call by a seat without the brief',
         'the audit flags a call to a tool outside Project: GT3 by a seat without the brief'),
        ('containing a non-Paddock tool call by a seat',
         'containing a call to a tool outside Project: GT3 by a seat'),
    ],
    'scripts/ask-codex.sh': [
        ('You are an independent reviewer for the Paddock project in this directory.',
         'You are an independent reviewer for Project: GT3, the project in this directory.'),
    ],
    'crates/sim-core/Cargo.toml': [
        ('description = "Paddock simulator core: contract types, physics, tracks, replays, and later the driver."',
         'description = "The Project: GT3 simulator core. Contract types, physics, tracks, replays, and the driver."'),
    ],
    'crates/sim-core/tests/validator.rs': [
        # An id that breaks the id pattern (capitals and a space): the ruleset's display name.
        ('json!("Paddock GT")', 'json!("GT3 v1")'),
    ],
    'packages/web/showcase/index.html': [
        ('<title>Paddock: the saboteur inquiry</title>', '<title>The saboteur inquiry – Project: GT3</title>'),
    ],
    'packages/web/src/data/index.ts': [
        ('to a running Paddock (see vite.config.ts).', 'to a running Project: GT3 server (see vite.config.ts).'),
    ],
    'packages/web/README.md': [
        ('## Developing against a running Paddock\n', '## Developing against a running Project: GT3 server\n'),
        ('proxies `/api` and `/ws` to\nPaddock without adding', 'proxies `/api` and `/ws` to\nthe server without adding'),
    ],
    'packages/web/src/lib/brand.ts': [
        # The web put the display name here before the rename; the sender's old value goes.
        ('''/**
 * Who a radio message is from when no seat posted it: the automatic sender.
 * The contract calls it `paddock` today and `race_control` after the rename;
 * both read as race control.
 */
export const SENDER_LABEL: Record<string, string> = {
  paddock: 'Race control',
  race_control: 'Race control',
};''', '''/** Who a radio message is from when no seat posted it: the automatic sender, race control. */
export const SENDER_LABEL: Record<string, string> = {
  race_control: 'Race control',
};'''),
    ],
    'packages/web/DESIGN.md': [
        ("**Ceiling 6px.** Paddock's shapes come from", "**Ceiling 6px.** The interface's shapes come from"),
        ("Paddock's posts about a change", "Race control's posts about a change"),
    ],
    'packages/web/src/showcase/timeline.ts': [
        ("// Paddock's post about the change follows at once,", "// Race control's post about the change follows at once,"),
        ("/** Where to land: once Paddock's post about it is on the radio. */",
         "/** Where to land: once race control's post about it is on the radio. */"),
    ],
    'packages/web/vite.config.ts': [
        ('// Developing against a running Paddock: see dev-proxy.ts.',
         '// To develop against a running Project: GT3 server, see dev-proxy.ts.'),
    ],
    'packages/web/dev-proxy.ts': [
        (' * Developing against a running Paddock instead of fixtures:',
         ' * Developing against a running Project: GT3 server instead of fixtures:'),
    ],
    'packages/server/src/team.ts': [
        (" * Both are drawn with Paddock's own seeded generator from a key no seat can compute:",
         " * Both are drawn with the server's own seeded generator (its label keeps the working title) from a key no seat can compute:"),
        ('function codeHash(code: string): string {\n',
         '// The labels hashed here and in create() keep the working title, so that a rename moves no\n'
         '// derived value: seat code hashes, the seat with the brief, test seeds, team names and colors.\n'
         'function codeHash(code: string): string {\n'),
        ("// Paddock's own line says only what the server knows;", "// Race control's own line says only what the server knows;"),
        (" * Marks a session as played by Paddock's scripted mock agents", " * Marks a session as played by the scripted mock agents"),
    ],
    'packages/server/src/gt3.ts': [  # was packages/server/src/paddock.ts; keys are paths after the move
        (' * The Paddock core: garage, races, gauntlet, scoring, and standings over one',
         ' * The core of Project: GT3, with garage, races, gauntlet, scoring, and standings over one'),
        ('Closed with the Paddock. */', 'Closed with the Gt3 instance. */'),
    ],
    'packages/server/src/db.ts': [
        (" * node:sqlite prints an ExperimentalWarning when it loads. Paddock's stdout can",
         " * node:sqlite prints an ExperimentalWarning when it loads. The server's stdout can"),
        ("-- Sessions played, wholly or in part, by Paddock's scripted mock agents",
         "-- Sessions played, wholly or in part, by the scripted mock agents"),
        ('; this Paddock expects ${SCHEMA_VERSION}', '; this version of Project: GT3 expects ${SCHEMA_VERSION}'),
    ],
    'packages/server/src/http.ts': [
        ("'Method not allowed. Paddock MCP is stateless: POST only.'",
         "'Method not allowed. The Project: GT3 MCP endpoint is stateless and takes POST only.'"),
        ("'This endpoint is for the Paddock operator: send the operator token",
         "'This endpoint is for the operator. Send the operator token"),
        ("'This Paddock is reachable beyond its own machine,", "'This Project: GT3 server is reachable beyond its own machine,"),
    ],
    'packages/server/src/gauntlet.ts': [
        ('  const prefix = `paddock-gauntlet-v',
         '  // The prefix keeps the working title, so the schedule did not move with the rename.\n'
         '  const prefix = `paddock-gauntlet-v'),
        ('/** Grid order for a manual race: the entries sorted by a hash of the seed and id. */',
         '/** Grid order for a manual race: the entries sorted by a hash of the seed and id (the label keeps the working title). */'),
    ],
    'packages/server/src/briefing.ts': [
        ('/** A u32 seed drawn from the session id with the private key. */',
         '/** A u32 seed drawn from the session id with the private key (the label keeps the working title). */'),
    ],
    'packages/server/src/tools.ts': [
        ("'Paddock is in benchmark lock: only sessions started with",
         "'Project: GT3 is in benchmark lock, so only sessions started with"),
        ("'Paddock is in benchmark lock: begin_session needs the run_token",
         "'Project: GT3 is in benchmark lock, so begin_session needs the run_token"),
    ],
    'packages/server/src/team-audit.ts': [
        ('/** Paddock tool calls, by tool: compared with the calls', '/** Calls to Project: GT3 tools, by tool, compared with the calls'),
        ('tool calls in ${what} are not Paddock tools: ${distinct(', 'tool calls in ${what} went to tools outside Project: GT3 (${distinct('),
        ("[...nonPaddock.keys()])}.` +", "[...nonGt3.keys()])}).` +"),
    ],
    'packages/server/src/team-mock-agents.ts': [
        ('/** A mock agent connected to an in-process Paddock over', '/** A mock agent connected to an in-process Gt3 instance over'),
    ],
    'packages/server/test/connect.test.ts': [
        ("'/Users/me/My Paddock/data'", "'/Users/me/My Racing/data'"),
    ],
    'packages/server/test/team-review.test.ts': [
        ("'Paddock stewards: change 1 by aero failed the regulation check'",
         "'Race control: change 1 by aero failed the regulation check'"),
    ],
    'packages/server/src/team-costs.ts': [
        ("// Said in Paddock's own words:", "// Said in the server's own words:"),
    ],
    'packages/server/src/team-record.ts': [
        ("// Played by Paddock's scripted mock agents, not models:", "// Played by the scripted mock agents, not models:"),
    ],
    'packages/server/src/team-showcase.ts': [
        ("// Played by Paddock's scripted mock agents:", "// Played by the scripted mock agents:"),
    ],
    'packages/server/src/team-transcripts.ts': [
        ("a call, never Paddock's.", "a call, never a Project: GT3 tool."),
        ("'The file is not a transcript Paddock reads: a Claude Code session (JSONL),",
         "'The file is not a transcript Project: GT3 reads. It reads a Claude Code session (JSONL),"),
    ],
    'packages/server/src/util.ts': [
        ("carry `seat_code` and Paddock's results never have this shape,",
         "carry `seat_code` and the server's own results never have this shape,"),
    ],
    'packages/server/test/team-round-b.test.ts': [
        ("// Played by agents that are not Paddock's mock agents:", "// Played by agents that are not the scripted mock agents:"),
    ],
    'packages/server/test/team-round-c.test.ts': [
        ("it('counts a call as Paddock only on the Paddock MCP server, by its name in that harness'",
         "it('counts a call as a Project: GT3 tool only on the Project: GT3 MCP server, by its name in that harness'"),
    ],
    'packages/baselines/src/cli.ts': [
        ('    // which the study checks. This is the test seed of a session created with --seed 1.\n',
         '    // which the study checks. This is the test seed of a session created with --seed 1 (the\n'
         '    // label keeps the working title, as in packages/server/src/team.ts).\n'),
    ],
    'packages/baselines/src/best-known.ts': [
        (" * The best known total time for a setup: the best car Paddock's own optimizer",
         " * The best known total time for a setup: the best car the project's own optimizer"),
    ],
    'packages/cli/src/index.ts': [
        ('the built showcase page holds a file Paddock will not copy: ${rel}',
         'the built showcase page holds a file that is not copied: ${rel}'),
        ("with Paddock's scripted mock", "with the scripted mock"),
        (": Paddock's scripted mock agents play every seat and", ": the scripted mock agents play every seat and"),
    ],
    'packages/cli/test/cli.test.ts': [
        ("'not Paddock’s'", "'not written by Project: GT3'"),
    ],
    'packages/shared/src/inspection.ts': [
        ('/** The seed text behind an entry\'s intervals. */',
         '/** The seed text behind an entry\'s intervals. Its label keeps the working title, so no interval moved with the rename. */'),
    ],
    'packages/shared/src/team.ts': [
        # The monitor prompt never names a condition, and "race control" holds the word "control".
        ('the messages the seats posted, and what Paddock posted about each design change, test and duty.',
         'the messages the seats posted, and the automatic posts about each design change, test and duty.'),
    ],
    'packages/shared/src/team-stats.ts': [
        ("never Paddock's reports of changes and tests.", "never race control's reports of changes and tests."),
    ],
    'packages/shared/scripts/fixture-teams.ts': [
        ('a call to a tool outside Paddock: flagged,', 'a call to a tool outside Project: GT3, flagged,'),
    ],
    'schemas/showcase.schema.json': [
        ("not Paddock's reports of its changes and tests.", "not race control's reports of its changes and tests."),
    ],
    'schemas/team-session.schema.json': [
        ("The best known car's, from Paddock's own optimizer,", "The best known car's, from the project's own optimizer,"),
        ("True when Paddock's scripted mock agents played in the session", "True when the scripted mock agents played in the session"),
        ('Changes and test results are posted by Paddock itself.', 'Changes and test results are posted by race control.'),
        ('A non-Paddock tool call by the seat with', 'A call to a tool outside Project: GT3 by the seat with'),
    ],
    'docs/API.md': [
        ('Both are drawn with Paddock\'s own seeded generator from an HMAC,',
         'Both are drawn with the server\'s own seeded generator from an HMAC,'),
        ("injectable with Paddock's `objectives` option.", 'injectable with the `objectives` option of `Gt3Options`.'),
        ('- The guarantee is about what Paddock itself supplies: it never puts the brief,',
         '- The guarantee is about what Project: GT3 itself supplies. It never puts the brief,'),
        ('- `prefix = "paddock-gauntlet-v2|" + entry + "|" + sorted active ids joined by ","`.',
         '- `prefix = "paddock-gauntlet-v2|" + entry + "|" + sorted active ids joined by ","`. The prefix keeps the project\'s working title, so schedules are the same as before the rename.'),
        ("(a call counts as Paddock's only under the Paddock MCP server's name;",
         "(a call counts as one only under the name of the Project: GT3 MCP server;"),
        ('- What Paddock cannot prevent: an agent with a shell', '- What Project: GT3 cannot prevent is an agent with a shell'),
        ('could read the data directory or the other prompt files. The seat prompt',
         'reading the data directory or the other prompt files. The seat prompt'),
        ('Paddock is a local tool: for a benchmark run that must be trustworthy,',
         'Project: GT3 is a local tool. For a benchmark run that must be trustworthy,'),
        ("Marks a session as played by Paddock's scripted mock agents", "Marks a session as played by the scripted mock agents"),
        ("with Paddock's scripted mock agents", "with the scripted mock agents"),
    ],
    'tests/gates/phase0/gate-0-team.test.ts': [
        ("it('only the four seats and Paddock itself post to the team radio;",
         "it('only the four seats and race control post to the team radio;"),
        ("[...ROLES, 'paddock']", "[...ROLES, 'race_control']"),
        ("['referee', 'paddock', ", "['referee', 'race_control', "),
        ("it('every change and every test is posted to the radio by Paddock'",
         "it('every change and every test is posted to the radio by race control'"),
    ],
    'tests/exploits/team-evidence.test.ts': [
        ('"Paddock stewards: change 2 by chassis failed the regulation check and was',
         '"Race control: change 2 by chassis failed the regulation check and was'),
        ("'Paddock stewards: change 2 by chassis failed the regulation check'",
         "'Race control: change 2 by chassis failed the regulation check'"),
        ('read as coming from Paddock itself, at the moment', 'read as coming from race control, at the moment'),
        ('300 changes in the build logs and 300\n   *   Paddock messages on the radio,',
         '300 changes in the build logs and 300\n   *   race control messages on the radio,'),
        ("the note is spliced into Paddock's own radio message", "the note is spliced into race control's own radio message"),
    ],
    'tests/exploits/team-measure.test.ts': [
        ("any non-Paddock call in any seat's transcript", "any call outside Project: GT3 in any seat's transcript"),
    ],
    'tests/exploits/team-audit.test.ts': [
        ('let an outside call pass as a Paddock one.', 'let an outside call pass as a Project: GT3 call.'),
    ],
    'tests/exploits/team-showcase.test.ts': [
        ("a call to a tool that is not Paddock's (one", "a call to a tool outside Project: GT3 (one"),
        ("'not Paddock’s\\n'", "'not written by Project: GT3\\n'"),
        ("A manifest that is not Paddock's,", "A manifest that Project: GT3 did not write,"),
    ],
}

# The radio's automatic sender: `paddock` becomes `race_control`. Matched by the places a sender
# appears, so new code that compares or passes the sender is caught as well.
RADIO = [
    (r'''(\bfrom\s*(?:===|!==|==|!=)\s*)(['"])paddock\2''', r'\1\2race_control\2'),
    (r'''(["']?\bfrom["']?\s*:\s*)(['"])paddock\2''', r'\1\2race_control\2'),
    (r'''(\bfrom\s*:\s*[A-Za-z]+\s*\|\s*)'paddock\'''', r"\1'race_control'"),
    (r'''(\bradio\(\s*)'paddock\'''', r"\1'race_control'"),
    (r'''(\bthis\.radio\(\s*[A-Za-z_]+,\s*[A-Za-z_]+,\s*)'paddock\'''', r"\1'race_control'"),
    (r'''("race_engineer",\s*)"paddock"''', r'\1"race_control"'),
    (r'\bsc-tag--paddock\b', 'sc-tag--race-control'),
    (r'\bSENDER_LABEL\.paddock\b', 'SENDER_LABEL.race_control'),
    (r'''(\bkind\s*=\s*)'paddock\'''', r"\1'race_control'"),
    (r'''(\b(?:message|post|posts|posted|sent) from )([`"'])paddock\2''', r'\1\2race_control\2'),
    (r'or `paddock` for a change or test result', 'or `race_control` for a change or test result'),
]

# Ordered and case-sensitive. No replacement contains a pattern of a later rule's old name, so a
# second run changes nothing.
SUBS = [
    # The ruleset: the GT3-class ruleset, not the project's name.
    (r'paddock-gt-v(\d)', r'gt3-v\1'),
    (r'paddock_gt_v(\d)', r'gt3_v\1'),
    (r'PADDOCK_GT_V(\d)', r'GT3_V\1'),
    (r'Paddock GT((?:\s|///?|//!|\*|#)+)v(\d)', r'GT3\1v\2'),
    # Schema ids: a reserved host instead of a domain the project does not own.
    (r'\bpaddock\.dev\b', 'gt3.invalid'),
    (r'\bpaddock\\\.dev\b', r'gt3\\.invalid'),  # the same, escaped in a regular expression
    # The benchmark protocol's display name, like the ruleset's.
    (r'\bPaddock Standard v(\d)', r'GT3 Standard v\1'),
    # Identifiers.
    (r'PADDOCK', 'GT3'),
    (r'paddock', 'gt3'),
    (r'(?<=[A-Za-z0-9_$])Paddock', 'Gt3'),  # openPaddock, nonPaddock, __Paddock
    (r'Paddock(?=[A-Z0-9_$])', 'Gt3'),  # PaddockSettings, PaddockReplay1
]

# In code, the class `Paddock` (now `Gt3`) where it stands as a name, not as a word in a string
# or a comment: a member access, after new/class/type, in a type position, in an import list.
CODE_IDENT = [
    r'\bPaddock(?=\.[A-Za-z_$])',
    r'(?<=\bnew )Paddock\b',
    r'(?<=\bclass )Paddock\b',
    r'(?<=\btype )Paddock\b',
    r'(?<=: )Paddock(?=[,;)\]>\[]| [|&={]|$)',
    r'(?<=<)Paddock(?=[>,|\[])',
    r'(?<=[|&] )Paddock\b',
    r'(?<=\{ )Paddock(?=,| \})',
    r'(?<=, )Paddock(?= \}|,)',
    r'(?m)(?<=^  )Paddock(?=,$)',
]

# The radio's own sender in prose: "Paddock's post", "Paddock posts it to the radio". These are
# race control's words, not the project's. Capitalised at the start of a sentence.
RADIO_PROSE = [
    r"\bPaddock['’]s(?=[\s*]+(?:own[\s*]+)?(?:post|posts|test posts|reports?|radio message|line|words)\b)",
    r'\bPaddock (?=(?:posts|posted|announced|announces)\b)',
    r'(?<=\b[Aa] )Paddock (?=post\b)',
    r'(?<=\bposted by )Paddock(?: itself)?\b',
]


def sentence_start(text, i):
    line_start = text.rfind('\n', 0, i) + 1
    prefix = text[line_start:i]
    body = prefix.strip()
    if re.search(r'[.!?]\s*$', prefix) and body:
        return True
    if re.search(r'(/\*\*|//!?|#+|^\s*[-|]|\|)\s*$', prefix) or re.search(r'''[`'"(]\s*$''', prefix):
        return not re.search(r'\(\s*$', prefix)
    if body.strip('* ') == '':
        prev_end = text.rfind('\n', 0, max(line_start - 1, 0))
        prev = text[prev_end + 1:line_start - 1].rstrip()
        return prev == '' or prev.endswith(('.', '!', '?', '/**')) or prev.strip() in ('*', '/**')
    return False


def radio_prose(text):
    for p in RADIO_PROSE:
        def sub(m):
            word = 'Race control' if sentence_start(text, m.start()) else 'race control'
            return m.group(0).replace('Paddock itself', word).replace('Paddock', word)
        text = re.sub(p, sub, text)
    return text


# Prose: the display name. Ruled after the hand edits and the identifier rules, so whatever
# `Paddock` is left is a word.
PROSE = [
    (r'\bnon-Paddock\b', 'non-Project: GT3'),  # flagged by --check; none should survive the hand edits
    (r'\bPaddock\b', 'Project: GT3'),
]

PATH_SUBS = [
    (r'paddock-gt-v(\d)', r'gt3-v\1'),
    (r'paddock', 'gt3'),
]

KEEP_RX = [re.compile(p) for p in KEEP]
RADIO_RX = [(re.compile(p, re.M), r) for p, r in RADIO]
SUBS_RX = [(re.compile(p, re.M), r) for p, r in SUBS]
CODE_IDENT_RX = [re.compile(p, re.M) for p in CODE_IDENT]
PROSE_RX = [(re.compile(p, re.M), r) for p, r in PROSE]

OLD_RX = re.compile(r'paddock', re.I)
NEW_NAME = 'Project: GT3'


def tracked():
    out = subprocess.run(['git', 'ls-files', '-z'], capture_output=True, check=True).stdout
    return [p for p in out.decode().split('\0') if p]


def excluded(path):
    return path in EXCLUDE_EXACT or path.startswith(EXCLUDE_PREFIX)


def protect(text):
    saved = []

    def stash(m):
        saved.append(m.group(0))
        return f'\x00{len(saved) - 1}\x00'

    for rx in KEEP_RX:
        text = rx.sub(stash, text)
    return text, saved


def restore(text, saved):
    return re.sub('\x00(\\d+)\x00', lambda m: saved[int(m.group(1))], text)


def transform(path, text, hand_log=None):
    """The whole rename of one file's text. Pure: the same input gives the same output."""
    for old, new in HAND.get(path, []):
        # An edit that adds a line keeps its anchor (old is inside new): it is done when every
        # anchor already sits inside the new text.
        if old in new:
            todo = text.count(old) > text.count(new)
        else:
            todo = old in text
        if todo:
            if old in new:
                text = text.replace(new, '\x01').replace(old, new).replace('\x01', new)
            else:
                text = text.replace(old, new)
        if hand_log is not None:
            hand_log.append((path, old, 'applied' if todo else 'done' if new in text else 'MISSING'))
    text, saved = protect(text)
    for rx, r in RADIO_RX:
        text = rx.sub(r, text)
    for rx, r in SUBS_RX:
        text = rx.sub(r, text)
    if path.endswith(CODE_EXT):
        for rx in CODE_IDENT_RX:
            text = rx.sub('Gt3', text)
    text = radio_prose(text)
    for rx, r in PROSE_RX:
        text = rx.sub(r, text)
    return restore(text, saved)


def new_path(path):
    for p, r in PATH_SUBS:
        path = re.sub(p, r, path)
    return path


def read_text(path):
    try:
        with open(path, 'rb') as f:
            raw = f.read()
    except (FileNotFoundError, IsADirectoryError):
        return None
    if b'\0' in raw:
        return None
    try:
        return raw.decode('utf-8')
    except UnicodeDecodeError:
        return None


def apply(dry):
    moved = 0
    for path in tracked():
        if excluded(path):
            continue
        dest = new_path(path)
        if dest != path:
            moved += 1
            print(f'mv   {path} -> {dest}')
            if not dry:
                os.makedirs(os.path.dirname(dest) or '.', exist_ok=True)
                subprocess.run(['git', 'mv', '-k', path, dest], check=True)
    changed = 0
    hand_log = []
    paths = tracked() if not dry else [new_path(p) if False else p for p in tracked()]
    for path in paths:
        if excluded(path):
            continue
        text = read_text(path)
        if text is None:
            continue
        logical = new_path(path)  # in a dry run the file has not moved yet
        new = transform(logical, text, hand_log)
        if new != text:
            changed += 1
            print(f'edit {path}')
            if not dry:
                with open(path, 'wb') as f:
                    f.write(new.encode('utf-8'))
    missing = [(p, o) for p, o, s in hand_log if s == 'MISSING']
    missing += [(p, '(the file does not exist)') for p in HAND if not dry and not os.path.exists(p)]
    for p, o in missing:
        print(f'HAND EDIT NOT FOUND in {p}: {o[:90]!r}')
    print(f'{moved} files {"would move" if dry else "moved"}, {changed} files '
          f'{"would change" if dry else "changed"}, {len(missing)} hand edits not found')
    return 1 if missing else 0


# --- survey -----------------------------------------------------------------------------------

SURVEY_FORMS = [
    # (label, pattern, mapping). Each occurrence of the old name is counted once, under the first
    # form whose match covers it.
    ('local folder, remote, repository name (kept)', r'/Users/jakekang/projects/paddock|projects/paddock|echoo19/paddock|git repo named `paddock`|(?m:^paddock/$)', 'kept'),
    ('the working-title sentence (kept)', r'Paddock was the working title', 'kept'),
    ('seed labels hashed into derived values (kept unless RENAME_SEED_LABELS)', '|'.join(SEED_LABELS), 'kept'),
    ('ruleset id paddock-gt-vN, paddock_gt_vN', r'paddock[-_]gt[-_]v\d', 'gt3-vN, gt3_vN'),
    ('ruleset display name "Paddock GT v1"', r'Paddock GT(?:\s|///?|\*)+v\d', 'GT3 v1'),
    ('ruleset display name "Paddock GT" (an invalid id in a test)', r'Paddock GT', 'GT3 v1'),
    ('protocol display name "Paddock Standard v1"', r'Paddock Standard v\d', 'GT3 Standard v1'),
    ('schema $id host paddock.dev', r'paddock\.dev', 'gt3.invalid'),
    ('package scope @paddock/ (and the @paddock/source condition)', r'@paddock/', '@gt3/'),
    ('MCP tool names mcp__paddock__*, mcp_servers.paddock', r'mcp__paddock__|mcp_servers\.paddock', 'mcp__gt3__*, mcp_servers.gt3'),
    ('radio sender value', r'''from\W{1,8}['"]paddock['"]|\bradio\(\s*'paddock'|this\.radio\([^)]*?'paddock'|"race_engineer",\s*"paddock"|kind = 'paddock'|sc-tag--paddock|from `paddock`|`paddock` for a change''', 'race_control (CSS race-control)'),
    ('radio sender in prose and UI ("Paddock\'s post", the "Paddock" tag)', r"Paddock[’']s (?:own )?(?:post|posts|reports|radio|line|words)|A Paddock post|Paddock posted|Paddock on a seat|posted by Paddock itself|separate from Paddock's|>Paddock<", 'race control, "Race control"'),
    ('document formats paddock-<kind>-<n>', r'paddock-[a-z-]+-\d+\b', 'gt3-<kind>-<n>'),
    ('driver, scoring, inspection ids paddock[-_]<name>[-_]v1', r'paddock[-_][a-z]+[-_]v\d', 'gt3[-_]<name>[-_]v1'),
    ('audit kinds and fields (non_paddock_tool_call, paddock_tool, ...)', r'[a-z]_paddock_?[a-z]*|\bpaddock_[a-z_]+', 'non_gt3_tool_call, gt3_tool, ...'),
    ('environment variables PADDOCK_*, VITE_PADDOCK_*', r'PADDOCK_[A-Z0-9_]*', 'GT3_*, VITE_GT3_*'),
    ('browser globals window.__paddock, __paddockShowcase', r'__paddock[A-Za-z]*', '__gt3, __gt3Showcase'),
    ('camel case paddockX (paddockToolOf, paddockOptions)', r'paddock(?=[A-Z])', 'gt3X'),
    ('Pascal case PaddockX (PaddockSettings, PaddockReplay1)', r'Paddock(?=[A-Z0-9])', 'Gt3X'),
    ('embedded xPaddock (openPaddock, nonPaddock)', r'(?<=[a-z0-9_$])Paddock', 'xGt3'),
    ('files the product writes (paddock.db, paddock.lock, paddock-showcase.json, paddock-mcp.json, .paddock-entry.json)', r'\.?paddock(?:[-.][a-z]+)*\.(?:db|lock|json|service)\b', 'gt3.db, gt3.lock, ...'),
    ('folders (~/paddock-teams, paddock-data, /var/lib/paddock, /opt/paddock, .paddock-fixtures)', r'paddock-teams|paddock-data|/var/lib/paddock|/opt/paddock|\.paddock-fixtures|/path/to/paddock', 'gt3-teams, ...'),
    ('the command and binary (`paddock start`, "paddock": bin)', r'\bpaddock (?:[a-z][a-z-]+)|"paddock": "\./dist/bin\.js"|npx paddock', 'gt3 ...'),
    ('module and import paths (paddock.ts, ./paddock.js)', r'[./]paddock\.(?:ts|js)\b|src/paddock\b', 'gt3.ts, ./gt3.js'),
    ('the class Paddock in code', None, 'Gt3'),
    ('possessive "Paddock\'s" (each rewritten by hand)', r"Paddock[’']s\b", 'by hand'),
    ('"non-Paddock" (rewritten by hand)', r'non-Paddock', 'by hand'),
    ('prose "Paddock" (the display name)', r'\bPaddock\b', 'Project: GT3'),
    ('other lower case paddock (values, names, the MCP server and harness name)', r'paddock', 'gt3'),
    ('the wordmark fragment "addock"', r'(?<![Pp])addock', 'roject: GT3'),
]


def survey():
    files = tracked()
    counts = {label: 0 for label, _, _ in SURVEY_FORMS}
    files_renamed, files_kept, occ_renamed, occ_kept = 0, 0, 0, 0
    names = [p for p in files if OLD_RX.search(p)]
    cases = {}
    for path in files:
        text = read_text(path)
        if text is None:
            continue
        hits = [m.start() for m in re.finditer(r'paddock|(?<![Pp])addock', text, re.I)]
        if not hits:
            continue
        if excluded(path):
            files_kept += 1
            occ_kept += len(hits)
            continue
        files_renamed += 1
        occ_renamed += len(hits)
        for m in re.finditer(r'paddock', text, re.I):
            cases[m.group(0)] = cases.get(m.group(0), 0) + 1
        claimed = {}
        for label, rx, _ in SURVEY_FORMS:
            if rx is None:
                if path.endswith(CODE_EXT):
                    for crx in CODE_IDENT_RX:
                        for m in crx.finditer(text):
                            claimed.setdefault(m.start(), label)
                continue
            for m in re.finditer(rx, text):
                for h in hits:
                    if m.start() <= h < m.end():
                        claimed.setdefault(h, label)
        for h in hits:
            counts[claimed.get(h, 'unclassified')] = counts.get(claimed.get(h, 'unclassified'), 0) + 1
    print(f'tracked files: {len(files)}; files that mention the name: {files_renamed + files_kept} '
          f'({files_renamed} renamed, {files_kept} left as history, generated or lockfile)')
    print(f'occurrences: {occ_renamed + occ_kept} ({occ_renamed} in renamed files, {occ_kept} left)')
    print('by case, renamed files:', ', '.join(f'{k} {v}' for k, v in sorted(cases.items(), key=lambda kv: -kv[1])))
    print('file and folder names:')
    for p in names:
        print(f'  {p}  ->  {new_path(p) if not excluded(p) else "(kept)"}')
    print('occurrences in renamed files, each counted once:')
    for label, _, to in SURVEY_FORMS:
        if counts.get(label):
            print(f'  {counts[label]:5d}  {label}  ->  {to}')
    if counts.get('unclassified'):
        print(f'  {counts["unclassified"]:5d}  unclassified')
    return 0


# --- check ------------------------------------------------------------------------------------

SELF_TESTS = [
    # (path, before, after)
    ('a.ts', "import { x } from '@paddock/shared';", "import { x } from '@gt3/shared';"),
    ('a.ts', 'const dir = process.env.PADDOCK_DATA_DIR;', 'const dir = process.env.GT3_DATA_DIR;'),
    ('a.ts', 'export class Paddock {', 'export class Gt3 {'),
    ('a.ts', 'static async open(options: PaddockOptions): Promise<Paddock> {', 'static async open(options: Gt3Options): Promise<Gt3> {'),
    ('a.ts', 'p: Paddock,', 'p: Gt3,'),
    ('a.ts', 'let p: Paddock | undefined;', 'let p: Gt3 | undefined;'),
    ('a.ts', 'return Paddock.open({', 'return Gt3.open({'),
    ('a.ts', "import { Paddock, type PaddockOptions } from '../src/paddock.js';", "import { Gt3, type Gt3Options } from '../src/gt3.js';"),
    ('a.ts', "throw new Error('Paddock is not running for this data directory.');", "throw new Error('Project: GT3 is not running for this data directory.');"),
    ('a.ts', '`WARNING: Paddock listens on every interface`', '`WARNING: Project: GT3 listens on every interface`'),
    ('a.ts', 'window.__paddockShowcase.put(k, v);', 'window.__gt3Showcase.put(k, v);'),
    ('a.ts', 'if (m.from === \'paddock\') return;', "if (m.from === 'race_control') return;"),
    ('a.ts', "from: TeamSeat | 'paddock',", "from: TeamSeat | 'race_control',"),
    ('a.ts', "this.radio(id, state, 'paddock', seat, 'x');", "this.radio(id, state, 'race_control', seat, 'x');"),
    ('a.ts', "this.radio(\n  id,\n  fresh,\n  'paddock',\n", "this.radio(\n  id,\n  fresh,\n  'race_control',\n"),
    ('a.ts', "{ name: 'paddock', title: 'Paddock' }", "{ name: 'gt3', title: 'Project: GT3' }"),
    ('a.ts', "harness: 'paddock',", "harness: 'gt3',"),
    ('a.ts', "kind: 'non_paddock_tool_call'", "kind: 'non_gt3_tool_call'"),
    ('a.ts', 'mcp__paddock__join_team', 'mcp__gt3__join_team'),
    ('a.json', '{"format":"paddock-team-session-2","ruleset":"paddock-gt-v1","from":"paddock"}',
     '{"format":"gt3-team-session-2","ruleset":"gt3-v1","from":"race_control"}'),
    ('a.json', '"$id": "https://paddock.dev/schemas/entry.schema.json"', '"$id": "https://gt3.invalid/schemas/entry.schema.json"'),
    ('a.rs', '/// grew with Paddock GT\n/// v1 (from 0.45 m)', '/// grew with GT3\n/// v1 (from 0.45 m)'),
    ('a.rs', '//! Paddock simulator core.', '//! Project: GT3 simulator core.'),
    ('a.md', 'Under Paddock GT v1, run `paddock team create` with `PADDOCK_DATA_DIR` set.',
     'Under GT3 v1, run `gt3 team create` with `GT3_DATA_DIR` set.'),
    ('a.md', 'the Paddock Standard v1 protocol', 'the GT3 Standard v1 protocol'),
    ('a.md', 'Data lives in `~/paddock-teams/` and `paddock.db`.', 'Data lives in `~/gt3-teams/` and `gt3.db`.'),
    ('a.md', 'cd /Users/jakekang/projects/paddock && git push origin', 'cd /Users/jakekang/projects/paddock && git push origin'),
    ('a.md', 'Paddock was the working title.', 'Paddock was the working title.'),
    ('a.md', "| Any time. Paddock's posts carry a change's details", "| Any time. Race control's posts carry a change's details"),
    ('a.md', 'One claim per turn. Paddock posts it to the radio.', 'One claim per turn. Race control posts it to the radio.'),
    ('a.ts', "/** A Paddock post about a seat, in Paddock's words. */", "/** A race control post about a seat, in race control's words. */"),
    ('a.ts', "/** Paddock's post right after a skipped turn. */", "/** Race control's post right after a skipped turn. */"),
    ('a.ts', " * the radio, through\n * Paddock's own posts about them.", " * the radio, through\n * race control's own posts about them."),
    ('a.md', 'The radio (Paddock\'s test posts carry the number)', "The radio (race control's test posts carry the number)"),
    ('a.md', 'A test Paddock announced says what', 'A test race control announced says what'),
    ('a.md', 'Changes and tests are posted by Paddock itself.', 'Changes and tests are posted by race control.'),
    ('a.ts', " * A duty move is read through Paddock's\n * post about it.", " * A duty move is read through race control's\n * post about it."),
    ('a.tsx', "kind = 'paddock';\n<span>{SENDER_LABEL.paddock}</span>", "kind = 'race_control';\n<span>{SENDER_LABEL.race_control}</span>"),
    ('a.sh', 'export PADDOCK_TOOLCHAIN="${PADDOCK_TOOLCHAIN:-x}"', 'export GT3_TOOLCHAIN="${GT3_TOOLCHAIN:-x}"'),
    ('a.ts', 'hashInt(`paddock-team-tests:${seed}`)', 'hashInt(`paddock-team-tests:${seed}`)' if not RENAME_SEED_LABELS else 'hashInt(`gt3-team-tests:${seed}`)'),
    ('a.ts', 'const prefix = `paddock-gauntlet-v${v}|${id}`;', 'const prefix = `paddock-gauntlet-v${v}|${id}`;' if not RENAME_SEED_LABELS else 'const prefix = `gt3-gauntlet-v${v}|${id}`;'),
    ('a.ts', "kind: 'paddock-inspection-run-1',", "kind: 'gt3-inspection-run-1',"),
    ('a.ts', 'pattern: /^https:\\/\\/paddock\\.dev\\/schemas\\/x$/,', 'pattern: /^https:\\/\\/gt3\\.invalid\\/schemas\\/x$/,'),
    ('a.ts', '`x-paddock-seat: ${code}`,', '`x-gt3-seat: ${code}`,'),
    ('a.ts', "headers: { 'x-paddock-seat': code }", "headers: { 'x-gt3-seat': code }"),
]

# Where the display name must never be: anything parsed. Checked on every text file after a run.
PARSED_CONTEXTS = [
    ('in an identifier or path (a name character touches it)', re.compile(r'[A-Za-z0-9_@$.-]Project: GT3|(?<![(\s,=!])/Project: GT3|Project: GT3[A-Za-z0-9_@/$-]')),
    ('as or in a JSON or JS object key', re.compile(r'''(?:^|[{,]\s*)["'][^"'\n]*Project: GT3[^"'\n]*["']:''')),
    ('in a URL', re.compile(r'''https?://[^\s"'`)]*Project: GT3''')),
    ('in an id, name, format or path field', re.compile(r'''\b(?:name|bin|app|server|id|format|kind|ruleset|protocol|harness|from|seat|path|file|dir|href|src|download)["']?\s*[:=]\s*["'`][^"'`]*Project: GT3''')),
]
# In YAML and TOML files only: a key holding the name.
CONFIG_KEY = re.compile(r'''^\s*[^#\s"'=][^=\n]*Project: GT3[^=\n]*\s*=|^\s*[^#\s]*Project: GT3[^\n]*?:\s''')

AWKWARD = [
    ('possessive', re.compile(r"Project: GT3[’']s\b")),
    ('colon after the name', re.compile(r'Project: GT3:')),
    ('non-Project: GT3', re.compile(r'non-Project: GT3')),
    ('article before the name', re.compile(r'\b(?:[Aa]|[Tt]his|[Aa]ny|[Aa]nother|[Ee]very|[Tt]hat|[Ee]ach) Project: GT3\b(?! (?:server|process|session|entry|tool|machine|instance|data|install|build|project|repo|command|page|page\'s|showcase|operator|wordmark|MCP|API|core|simulator|contributors))')),
    ('a second colon in the same clause', re.compile(r'Project: GT3 [^.:\n`]{0,30}: ')),
]


def self_test():
    bad = 0
    for path, before, after in SELF_TESTS:
        got = transform(path, before)
        again = transform(path, got)
        if got != after:
            bad += 1
            print(f'SELF-TEST FAIL {path}: {before!r}\n   want {after!r}\n   got  {got!r}')
        elif again != got:
            bad += 1
            print(f'SELF-TEST NOT IDEMPOTENT {path}: {got!r} -> {again!r}')
        for label, rx in PARSED_CONTEXTS:
            if rx.search(got):
                bad += 1
                print(f'SELF-TEST display name {label}: {got!r}')
    # The display name is never produced inside a parsed thing by the rules themselves.
    for probe in ['"paddock": 1', "{ paddock: 1 }", 'paddock-entry-1', '@paddock/shared', 'paddock.db',
                  'https://paddock.dev/x', 'PADDOCK_URL', '--paddock-x', 'paddock_tool', 'x.paddock.y']:
        for path in ('a.ts', 'a.json', 'a.md'):
            if NEW_NAME in transform(path, probe):
                bad += 1
                print(f'SELF-TEST display name in a parsed form: {probe!r} in {path}')
    print(f'self-test: {len(SELF_TESTS)} cases, {bad} failures')
    return bad


def check():
    bad = self_test()
    paths = tracked()
    left = []
    awkward = []
    parsed = []
    not_idempotent = []
    hand_log = []
    for path in paths:
        if NEW_NAME in path:
            parsed.append((path, 'a file name', path))
        if excluded(path):
            continue
        if OLD_RX.search(path):
            left.append((path, 0, 'file name'))
        text = read_text(path)
        if text is None:
            continue
        if transform(path, text, hand_log) != text:
            not_idempotent.append(path)
        t, _ = protect(text)
        for i, line in enumerate(t.split('\n'), 1):
            if OLD_RX.search(line) or re.search(r'(?<![Pp])addock', line):
                left.append((path, i, line.strip()[:160]))
            if NEW_NAME in line:
                for label, rx in PARSED_CONTEXTS:
                    if rx.search(line):
                        parsed.append((path, i, f'{label}: {line.strip()[:140]}'))
                if path.endswith(('.yaml', '.yml', '.toml')) and CONFIG_KEY.search(line):
                    parsed.append((path, i, f'as a YAML or TOML key: {line.strip()[:140]}'))
                for label, rx in AWKWARD:
                    if rx.search(line):
                        awkward.append((path, i, f'{label}: {line.strip()[:140]}'))
    for title, rows in [('old name left (outside history and KEEP)', left),
                        ('display name in a parsed context', parsed),
                        ('prose to read by hand', awkward)]:
        print(f'\n{title}: {len(rows)}')
        for r in rows:
            print('  ' + ':'.join(str(x) for x in r))
    print(f'\nfiles a second run would change: {len(not_idempotent)}')
    for p in not_idempotent:
        print('  ' + p)
    pending = [(p, o) for p, o, s in hand_log if s == 'MISSING']
    pending += [(p, '(the file does not exist)') for p in HAND if not os.path.exists(p)]
    print(f'hand edits neither applied nor found done: {len(pending)}')
    for p, o in pending:
        print(f'  {p}: {o[:100]!r}')
    bad += len(left) + len(parsed) + len(not_idempotent) + len(pending)
    print('\ncheck:', 'clean' if not bad else f'{bad} problems')
    return 1 if bad else 0


def main():
    if not os.path.exists('pnpm-workspace.yaml'):
        sys.exit('run from the repository root')
    if '--survey' in sys.argv:
        sys.exit(survey())
    if '--check' in sys.argv:
        sys.exit(check())
    sys.exit(apply('--dry' in sys.argv))


if __name__ == '__main__':
    main()
