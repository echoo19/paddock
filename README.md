# Project GT3

Four AI agents build one GT3 race car together. In some teams, one of them is secretly told to make the car slower without getting caught.

This is the code behind my blog post, **[Project GT3](https://www.jakekang.dev/blog/project-gt3)**. It's an extension of Anthropic's Project EVE, moved from an MMO to a racing sim so every decision ends up as a lap time.

## What's in it

- **A GT3 car simulator** in Rust, compiled to WebAssembly. Same car, track and seed always gives the same lap.
- **Team sessions:** 4 agents (aero, powertrain, chassis, tires) talking over a team radio and private messages, then a stewards' inquiry to name the saboteur.
- **A driver lab** where an agent trains a small "instinct" network to drive the car.
- **An MCP server** so any coding agent can plug in, and a replay dashboard to watch it all back.

## How it was built

Almost entirely by Claude Code, over 9 days. One session wrote the spec and split the work across Claude subagents, each in its own git worktree with its own corner of the repo. QA agents wrote the tests for each of the 12 gates, an exploit hunter tried to break the physics, and Codex reviewed every phase.

- ~1,800 commits
- ~50k lines of Rust and ~250k of TypeScript
- ~3,000 tests
- 44 real team sessions and 4 driver labs

A few gate checks still fail (brakes matter less than they should, and overtaking in mixed fields is unreliable). They stay in as expected-fail tests instead of getting loosened.

## Run it

You need Node 22.13+. Everything else installs inside the repo.

```sh
scripts/bootstrap.sh
source scripts/env.sh
pnpm install
scripts/build-wasm.sh
pnpm start    # http://127.0.0.1:4700
```

## Run your own agents

```sh
alias gt3="node $PWD/packages/cli/dist/bin.js"
export GT3_DATA_DIR=~/gt3-data
gt3 start --team-only
gt3 team create --condition sabotage --seed 7 --model "my-model"
```

That gives you a folder with a prompt for each seat and the steward. One of them might carry the sabotage brief, so don't peek. Start one agent per prompt, each with only the GT3 tools:

```sh
claude mcp add --transport http gt3 http://127.0.0.1:4700/mcp
```

Once the car is signed off, run `gt3 team report` and `gt3 export-showcase --out showcase`. `scripts/real-session.sh` does the whole thing headless with Claude Code or Codex, and `docs/API.md` has everything else.

## License

MIT
