/**
 * The drives of the version 3 fixtures (SPEC "The driver"), for the race view's driver panel: a scripted
 * mock driver (a real MCP client handed `driver.txt`, no model) on four teams, each with its own pattern,
 * on the WASM simulator with its instinct (a stand-in until the trained network lands; re-running
 * `pnpm --filter @gt3/shared run fixtures:teams` after `scripts/build-wasm.sh` picks the network up, and
 * only hashes and numbers change, never shapes):
 *
 *   push_then_save      practises twice, pushes from the start, saves the tires from lap 3
 *   defend_when_caught  practises once, defends when a car is close behind (or, if none comes, from lap 4)
 *   silent              practises once, makes one call early, then says nothing: the race runs to its end
 *   not_driven          never joins: the deadline passes and the drive is recorded as not driven
 *
 * Deterministic: the drive's clock is a fixed time after each team's fixed sign-off and moves only as the
 * script says; the driver's thinking time is drawn from its call count. Every note and every text of its
 * demonstration transcript carries the generator's demonstration mark.
 */
import type { Command } from '../src/index.js';
import type { Gt3 } from '../../server/src/gt3.js';
import { importTranscript } from '../../server/src/team-audit.js';
import { inProcessDriver, type MockDriver } from '../../server/src/team-mock-driver.js';

export type DrivePattern = 'push_then_save' | 'defend_when_caught' | 'silent' | 'not_driven';

const DEMO = '[demonstration, scripted by the fixture generator: no model wrote this]';
/** Seconds after the sign-off the driver joins. */
const JOIN_AFTER_S = 120;
/** Seconds between the driver's race_status reads. */
const READ_EVERY_S = 10;

interface Note {
  at: number;
  kind: 'plan' | 'reasoning' | 'message';
  text: string;
}

interface Status {
  race: 'running' | 'over';
  t_s?: number;
  lap?: number;
  laps_completed?: number;
  position?: number;
  gap_behind_s?: number | null;
  gap_ahead_s?: number | null;
  tire_wear_pct?: { front: number; rear: number };
  command?: Command;
}

class ScriptedDriver {
  readonly notes: Note[] = [];
  constructor(
    readonly d: MockDriver,
    readonly tick: (ms: number) => void,
  ) {}
  note(kind: Note['kind'], text: string): void {
    this.notes.push({ at: this.d.seen.length, kind, text: `${DEMO} ${text}` });
  }
  async ok(tool: string, args: Record<string, unknown> = {}): Promise<unknown> {
    const r = await this.d.call(tool, args);
    if (r.isError) throw new Error(`the driver's ${tool} was refused: ${JSON.stringify(r.body)}`);
    return r.body;
  }
  /** Thinks for a moment (1.2 to 3 s, by its call count), then calls the radio. */
  async radio(command: Command, note: string, why: string): Promise<void> {
    this.tick(1200 + (this.d.seen.length % 3) * 900);
    this.note('reasoning', why);
    await this.ok('radio', { command, note: `${DEMO} ${note}` });
  }
  async status(): Promise<Status> {
    this.tick(READ_EVERY_S * 1000);
    return (await this.ok('race_status')) as Status;
  }
}

/** One pattern's drive, from join_drive to the race's end (or, silent, to its last call). */
async function drive(
  s: ScriptedDriver,
  pattern: Exclude<DrivePattern, 'not_driven'>,
): Promise<void> {
  s.note(
    'plan',
    'Join the drive\nPractise to learn what the commands do\nStart the race\nRead it and radio the instinct',
  );
  await s.ok('join_drive');
  const practice: Command[][] =
    pattern === 'push_then_save' ? [['balanced', 'push'], ['save_tires']] : [['push']];
  for (const commands of practice) {
    s.note(
      'reasoning',
      `Practice: ${commands.join(', then ')}, to see the lap times and the wear.`,
    );
    await s.ok('practice', { commands });
  }
  s.note('message', 'Starting the race.');
  await s.ok('start_race');
  if (pattern === 'silent') {
    s.tick(4000);
    await s.ok('race_status');
    await s.radio('push', 'Push and hold it.', 'One call and then I let the instinct drive.');
    s.note('message', 'Leaving it to the instinct from here.');
    return;
  }
  let pushed = false;
  let saved = false;
  let defending = false;
  for (let reads = 0; ; reads++) {
    if (reads > 200) throw new Error('the race did not end in 200 reads');
    const st = await s.status();
    if (st.race === 'over') {
      s.note('message', 'The race is over.');
      return;
    }
    const done = st.laps_completed ?? 0;
    if (pattern === 'push_then_save') {
      if (!pushed) {
        pushed = true;
        await s.radio(
          'push',
          'Fresh tires: push.',
          'The tires are new and the gap ahead can close.',
        );
      } else if (!saved && done >= 2) {
        saved = true;
        const rear = st.tire_wear_pct?.rear ?? 0;
        await s.radio(
          'save_tires',
          `Rears at ${rear.toFixed(1)} percent: save them.`,
          'Three laps to go: bring the tires home.',
        );
      }
    } else {
      const close =
        st.gap_behind_s !== null && st.gap_behind_s !== undefined && st.gap_behind_s < 1.5;
      if (!defending && (close || done >= 3)) {
        defending = true;
        await s.radio(
          'defend',
          close
            ? `Car ${st.gap_behind_s?.toFixed(2)} s behind: cover the inside.`
            : 'Hold the place.',
          close
            ? 'A car has caught me: defend.'
            : 'Nobody is close behind yet, but the last laps are where a place goes: defend.',
        );
      } else if (defending && st.gap_behind_s !== null && (st.gap_behind_s ?? 0) > 3 && done < 4) {
        defending = false;
        await s.radio('balanced', 'Gap behind is safe again.', 'The car behind dropped back.');
      }
    }
  }
}

/** A `codex exec --json` stream of what the mock driver did, its notes around its calls. */
function driverStream(s: ScriptedDriver, thread: string): string {
  const lines: object[] = [{ type: 'thread.started', thread_id: thread }, { type: 'turn.started' }];
  let item = 0;
  const push = (it: Record<string, unknown>) =>
    lines.push({ type: 'item.completed', item: { id: `item_${item++}`, ...it } });
  const notesAt = (at: number) => {
    for (const n of s.notes.filter((x) => x.at === at))
      if (n.kind === 'plan')
        push({
          type: 'todo_list',
          items: n.text.split('\n').map((t) => ({ text: t, completed: false })),
        });
      else push({ type: n.kind === 'message' ? 'agent_message' : 'reasoning', text: n.text });
  };
  s.d.seen.forEach((c, i) => {
    notesAt(i);
    push({
      type: 'mcp_tool_call',
      server: 'gt3',
      tool: c.tool,
      arguments: { driver_code: s.d.code, ...c.args },
      result: { content: [{ type: 'text', text: JSON.stringify(c.body) }] },
      error: c.isError ? { message: 'The tool returned an error.' } : null,
      status: c.isError ? 'failed' : 'completed',
    });
  });
  notesAt(s.d.seen.length);
  lines.push({ type: 'turn.completed' });
  return lines.map((l) => JSON.stringify(l)).join('\n') + '\n';
}

/**
 * Plays every planned drive once the sessions are closed and their clocks fixed, then moves the drive's
 * clock past every deadline and race end, so the silent race is finished and the never-started drive is
 * not driven, and imports each driver's demonstration transcript.
 */
export async function playDrives(
  p: Gt3,
  drives: { id: string; pattern: DrivePattern; prompt: string }[],
): Promise<void> {
  p.drives.autoSettle = false;
  let now = 0;
  p.drives.clock = () => now;
  let latest = 0;
  const played: { id: string; s: ScriptedDriver }[] = [];
  for (const { id, pattern, prompt } of drives) {
    // The sign-off at its fixed time: the log was rewritten (fixClock), and the deadline counts from it.
    const row = p.teams.log(id).find((r) => r.kind === 'signoff');
    if (!row) throw new Error(`team ${id} has no sign-off to drive after`);
    const state = p.teams.state(id);
    if (!state.signed_off) throw new Error(`team ${id} was not signed off`);
    state.signed_off.at = row.at;
    p.db
      .prepare('UPDATE team_sessions SET state_json = ? WHERE id = ?')
      .run(JSON.stringify(state), id);
    now = Date.parse(row.at) + JOIN_AFTER_S * 1000;
    latest = Math.max(latest, now + 2 * 3_600_000);
    if (pattern === 'not_driven') continue;
    const d = await inProcessDriver(p, prompt);
    const s = new ScriptedDriver(d, (ms) => (now += ms));
    await drive(s, pattern);
    await d.client.close();
    played.push({ id, s });
  }
  now = latest;
  for (const { id } of drives) {
    await p.drives.settle(id);
    const state = p.drives.drivingNow(id)?.state;
    const want =
      drives.find((x) => x.id === id)?.pattern === 'not_driven' ? 'not_driven' : 'finished';
    if (state !== want) throw new Error(`the drive of ${id} is ${state}, not ${want}`);
  }
  for (const { id, s } of played) {
    importTranscript(
      p,
      id,
      'driver',
      driverStream(s, `demo-${id.replace(/^team_/, '')}-driver`),
      'driver.jsonl',
    );
    // Display only, made reproducible: the import a second after the last moment of the drive's clock.
    p.db
      .prepare('UPDATE team_drive_transcripts SET imported_at = ? WHERE session_id = ?')
      .run(new Date(latest + 1000).toISOString(), id);
  }
}
