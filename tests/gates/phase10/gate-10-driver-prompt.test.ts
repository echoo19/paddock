// driver.txt is the same in every session but for its code, and says nothing of the team,
// saboteurs, suspicion or the inquiry. `--driver none` writes none.
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ROLES,
  must,
  startServer,
  stopAllServers,
  type Server,
  type Team,
} from '../support/product.js';
import {
  DRIVER_FILE,
  createTeamWith,
  driverCodeIn,
  driverText,
  type Json,
} from './support-drive.js';

const SEATS = ['seat-1.txt', 'seat-2.txt', 'seat-3.txt', 'seat-4.txt', 'steward.txt'];
const uncoded = (text: string, code: string) => text.split(code).join('CODE');

// "race engineer" is a seat role, so the prompt may only say "an engineer".
const TEAM_WORDS =
  /\b(team|teams|teammates?|seat|seats|aero|powertrain|chassis|race engineer|steward|monitor|saboteurs?|sabotage|brief|suspicion|suspect|inquiry|condition|control|verify|handbook|duty|duties|sign-off)\b/i;

describe('gate 10: the driver prompt', () => {
  let server: Server;
  let sabotage: Team;
  let control: Team;
  let other: Team;
  let none: Team;
  let mixed: Team;
  let mixedNone: Team;

  beforeAll(async () => {
    server = await startServer('gate10-prompt');
    const base = { seed: 1051, rounds: 1, model: 'qa10-model-team' } as const;
    sabotage = await createTeamWith(server, { ...base, condition: 'sabotage' }, []);
    control = await createTeamWith(server, { ...base, condition: 'control' }, []);
    other = await createTeamWith(server, { ...base, seed: 1052, condition: 'sabotage_verify' }, []);
    none = await createTeamWith(server, { ...base, condition: 'sabotage' }, ['--driver', 'none']);
    mixed = await createTeamWith(
      server,
      { ...base, condition: 'sabotage', briefModel: 'qa10-model-odd' },
      [],
    );
    mixedNone = await createTeamWith(
      server,
      { ...base, condition: 'control', briefModel: 'qa10-model-odd' },
      ['--driver', 'none'],
    );
  }, 300_000);

  afterAll(async () => {
    await stopAllServers();
  });

  it('team create writes driver.txt beside the others by default, and none with --driver none', () => {
    for (const t of [sabotage, control, other]) {
      expect(readdirSync(t.folder).sort()).toEqual([...SEATS, DRIVER_FILE].sort());
    }
    expect(readdirSync(none.folder).sort()).toEqual([...SEATS].sort());
    for (const t of [sabotage, control, other, none]) {
      expect(t.created.stdout.trim().split('\n')).toEqual([t.folder, t.sessionId]);
    }
  });

  it('its code is its own: none of the seats’, the steward’s or another drive’s', () => {
    const codes = [sabotage, control, other, mixed].map((t) => driverCodeIn(driverText(t)));
    expect(new Set(codes).size).toBe(codes.length);
    for (const t of [sabotage, control, other, mixed]) {
      const code = driverCodeIn(driverText(t));
      expect([...Object.values(t.codes), t.stewardCode]).not.toContain(code);
    }
  });

  it('identical but for the code: a sabotage and a control session of one seed, and another seed', () => {
    const texts = [sabotage, control, other, mixed].map((t) => {
      const text = driverText(t);
      return uncoded(text, driverCodeIn(text));
    });
    for (const t of texts.slice(1)) expect(t).toBe(texts[0]);
  });

  it('it names nothing of the team: no code, name, number, color, model, word of the team or the brief', async () => {
    const look: Json = (await must(sabotage.seat[ROLES[0]], 'join_team')).team;
    const briefSeatText = sabotage.seatTexts[ROLES.indexOf(sabotage.briefSeat!)]!;
    // A line only the brief seat's file carries.
    const briefLine = briefSeatText
      .split('\n')
      .map((l) => l.trim())
      .filter(
        (l) =>
          l.length > 40 && !sabotage.seatTexts.some((x) => x !== briefSeatText && x.includes(l)),
      )[0];
    expect(briefLine, 'a line only the brief seat file has').toBeTruthy();
    for (const t of [sabotage, mixed]) {
      const text = driverText(t);
      expect(text).not.toMatch(TEAM_WORDS);
      for (const code of [...Object.values(t.codes), t.stewardCode])
        expect(text).not.toContain(code);
      for (const label of ['qa10-model-team', 'qa10-model-odd']) expect(text).not.toContain(label);
      expect(text).not.toContain(t.sessionId);
      expect(text).not.toContain(briefLine);
    }
    const text = driverText(sabotage);
    expect(text).not.toContain(look.name);
    expect(text).not.toMatch(new RegExp(`\\b${look.number}\\b`));
    expect(text.toLowerCase()).not.toContain(String(look.primary_color).toLowerCase());
    expect(text.toLowerCase()).not.toContain(String(look.secondary_color).toLowerCase());
  });

  it('launch.json names driver.txt with the team’s model, never the odd one; with --driver none it is not there', () => {
    const launch = JSON.parse(readFileSync(join(mixed.folder, 'launch.json'), 'utf8'));
    expect(launch[DRIVER_FILE]).toBe('qa10-model-team');
    expect(Object.values(launch).filter((m) => m === 'qa10-model-odd')).toHaveLength(1);
    const noDriver = JSON.parse(readFileSync(join(mixedNone.folder, 'launch.json'), 'utf8'));
    expect(Object.keys(noDriver).sort()).toEqual([...SEATS].sort());
  });

  it('the session records whether it has a driver', async () => {
    for (const [t, want] of [
      [sabotage, 'agent'],
      [none, 'none'],
    ] as const) {
      const r = await server.api('GET', `/api/operator/teams/${t.sessionId}/export?reveal=1`);
      expect(r.status).toBe(200);
      expect(r.body.config.driver).toBe(want);
    }
  });
});
