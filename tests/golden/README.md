# Golden replays

Replay hashes for fixed requests, recorded from the WASM simulator, checked by `golden-replays.test.ts` (run with `pnpm test:gates`) and, for native agreement, by `tests/sim-gates/tests/golden_native.rs`.

- `phase1-scripted.json`: driverless scripted runs.
- `phase2-time-trials.json`: time trials with the standard driver on public and generated tracks.

A physics or driver change that alters a hash must bump the simulator version, update the hash on purpose (`PADDOCK_UPDATE_GOLDEN=1 pnpm test:gates`, then prettier on the JSON files), and add a `DECISIONS.md` entry.
