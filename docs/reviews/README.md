# Outside reviews

Reviews by GPT 6.2 Astra through the Codex CLI (`scripts/ask-codex.sh`, read-only), kept so a later session can see what was found and why things changed. Each file is the reviewer's output as received. File paths inside them refer to the machine the build ran on.

| File | Reviewed | What happened next |
| --- | --- | --- |
| `01-contracts.md` | Phase 0 schemas and sim API | Contracts tightened before the gate |
| `02-server.md` | Server track | All 15 findings fixed |
| `03-sim-0.2.0.md` | Physics core | Fixed as sim 0.3.0 |
| `04-web.md` | Web UI, first version | All 15 findings fixed |
| `05-sim-0.3.0.md` | Physics fixes and first timing rule | Timing redesigned as checkpoint gates, sim 0.4.0 |
| `06-sim-0.4.0.md` | Gate timing and time-trial runner | Fixed as sim 0.5.0, plus the track-limits penalty |
| `07-driver.md` | Standard driver, tracks, generator | First driver fix round |
| `08-driver-after-fixes.md` | Driver after the first fix round | Second driver fix round, in progress at the pause |
