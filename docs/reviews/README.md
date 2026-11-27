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
| `08-driver-after-fixes.md` | Driver after the first fix round | Scoped second fix round merged; passed gate 2 on sim 0.5.1 |
| `09-web-static-design.md` | Web UI screens after the motion pass (with screenshots) | Findings 1 and 2 fixed; 3 to 9 in the next web round |
| `10-web-motion-1.md` | Web motion, first pass (with filmstrips) | Fixed, except the two lower-third slots, kept on purpose |
| `11-web-motion-2.md` | Web motion, second pass | Fixed, except the lower-third fade at 2x and faster, kept on purpose |
| `12-sim-race.md` | Multi-car race code (Phase 4a) | Fix round in progress; the finish rule now says penalties decide the winner |
| `13-driver-racecraft.md` | Standard driver racecraft, first round (Phase 4b) | Second round in progress: following kills closing speed, the tow is spent on reduced throttle, braking for a car already alongside |
| `14-balance.md` | Rules and balance, first delivery (Phase 3) | Freeze held; second balance round in progress (cross-scored winners, pinned chassis dimensions, brake tiers, optimizer polish, baseline scale) |
| `15-passing-options.md` | Second opinion after the passing gate item failed twice | Third driver round: test whether a clean two-line pass exists for a 2% faster car, build it if so; a measured-pace giving-way rule only as a measured fallback |
| `16-team-sessions-round-a.md` | Team sessions, round A (isolation, turns, revert test, retirement flag) | Twelve findings. Rulings in `DECISIONS.md` (2026-11-25, "team sessions after review"); fixes in server round B, each also filed as a failing test by the exploit-hunter |
| `17-team-sessions-round-b.md` | Server round B (review fixes, decision costs, audit, transcripts, report, showcase export) | Eight of the twelve earlier findings fixed, four partly. New: open exports give away the condition, the report compared sessions of different lengths, shared cost runs had one owner, transcript classification ignored the MCP server name, re-export left stale files. Rulings in `DECISIONS.md`; fixes in server round C |
| `18-showcase-page.md` | The showcase page, first version (with screenshots and filmstrips) | Most findings fixed in the same round (race on the first screen, clearer leaderboard, evidence beside the verdict, bigger car, mobile order, ghost starting near the finish, step buttons). Open: label a scripted bundle as a demonstration, counts under the time-lost number, ghost framing |
| `19-showcase-polish-and-teams.md` | The showcase after its polish round and the live team screens (with screenshots) | Fixed in the same round, except the hero race still loops, as SPEC asks |
| `20-analysis-view.md` | The analysis view and the overall flow (with screenshots) | Most findings fixed in the same round. Open: the summary strip's comparison line lets a reader work out which team was sabotaged (ruled: show which models were compared only once those teams are revealed), a seat's final-car cost shown as 0 when nothing could be measured, the time chart's scale |
| `21-analysis-board.md` | The analysis view rebuilt as a one-screen board (with screenshots) | Verdict was still "no": the hidden state takes most of the space and a phone shows no full team on its first screen. Fixed: claim marks that looked clickable, a redundant caption, scale ends on the phone, a sticky header. Declined with reasons: one shared scale, seat codes instead of color chips, dropping the meters |
| `22-collaboration-contract.md` | The contract for the collaboration round (private channels and telemetry, duties, monitors, teamwork figures) | All nine must-fix items ruled on and written into the contract before the server built far: one projection per audience for private readings, verdicts counted once per session and only before a reveal, exact definitions of false and checked, formats bumped to 2. The unsupported-accusation audit rule became a note |
| `23-collaboration-server.md` | The server's collaboration round | All nine must-fix items accepted; fix round in progress. The ordinary operator view opened the private layer after close without recording it; the open log showed who sent private messages; a penalty's fixed duration gave away the noise factor; the counted monitor verdict could be the wrong one |
| `24-collaboration-web.md` | The web's collaboration round, from nine captures | Verdict no. All eight findings accepted and sent back: the guess and its payoff are in different places, the chart's correction briefly relabels what a seat said, headline percentages overstate a sample of one, teamwork columns sit under the wrong groups |
| `25-collaboration-web-2.md` | The web after its fix round, from thirteen captures | Verdict yes with fixes: five of the eight earlier findings fixed, three partly. Six new findings sent back as a polish round, the main one that a late correction on the radio could redraw the order of the tests on the chart |
