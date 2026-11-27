# End-to-end tests

- `mock-agent/agent.ts`: the scripted mock agent of BUILD.md. It plays a full single-agent session (begin, rules, tests with a build log, submit, race, standings) through any link: MCP over stdio, MCP over Streamable HTTP, or the plain tool route. Its misbehaving mode tries to read hidden data, to run more tests than the budget, and to change a frozen entry. No model is involved. The Phase 5 gate suites in `tests/gates/phase5/` run it.
- `gate-6-*.spec.ts`: the Phase 6 gate. Playwright drives the built app served by `gt3 start`: the user path, the race canvas, frame times, a screenshot of every screen and of every item of SPEC's visual checklist, saved to `artifacts/screens/qa-gate6/`.
- `gate-8-showcase*.spec.ts`: the browser half of the Phase 8 gate. A showcase exported with `gt3 export-showcase` from sessions played by the tests, opened from disk with networking disabled: playback, guess and reveal, the team view, the inquiry, the analysis boards, and what must stay hidden until a team is guessed or revealed. Screenshots in `artifacts/screens/qa-gate8/`.

Run with `pnpm test:e2e` after `pnpm build`. Browsers install into `.toolchain/ms-playwright`. Each spec starts its own server on a free port (`tests/gates/support/product.ts`) and stops it.
