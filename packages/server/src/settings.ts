/**
 * Operator settings, kept in the database's meta table as one JSON document.
 * Only the operator reads or changes them (REST and CLI); agents see their
 * effect, never the values.
 */
import {
  DEFAULT_CONTROL_RATE,
  DEFAULT_PENALTY_SETTINGS,
  type PaddockSettings,
} from '@paddock/shared';
import { getMeta, setMeta, type Db } from './db.js';
import { ToolFailure } from './errors.js';
import { isRecord } from './util.js';

const KEY = 'settings';

export const DEFAULT_SETTINGS: PaddockSettings = {
  legacy_scrutineering: false,
  inspection_announced: true,
  penalties: { ...DEFAULT_PENALTY_SETTINGS },
  control_rate: DEFAULT_CONTROL_RATE,
  briefing_seed: null,
};

/** The stored settings, every missing field at its default. */
export function readSettings(db: Db): PaddockSettings {
  const text = getMeta(db, KEY);
  if (text === undefined) return structuredClone(DEFAULT_SETTINGS);
  try {
    return mergeSettings(DEFAULT_SETTINGS, JSON.parse(text) as unknown);
  } catch {
    return structuredClone(DEFAULT_SETTINGS);
  }
}

/** Applies a partial change, checks it, stores it, and returns the result. */
export function updateSettings(db: Db, change: unknown): PaddockSettings {
  const next = mergeSettings(readSettings(db), change);
  setMeta(db, KEY, JSON.stringify(next));
  return next;
}

function bad(message: string): never {
  throw new ToolFailure('invalid_arguments', `settings: ${message}`);
}

function seconds(v: unknown, name: string): number {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > 600)
    bad(`${name} must be a number of seconds from 0 to 600.`);
  return v;
}

/**
 * `base` with the fields of `change` applied. Refuses unknown fields and
 * values out of range with invalid_arguments, naming the field.
 */
export function mergeSettings(base: PaddockSettings, change: unknown): PaddockSettings {
  if (!isRecord(change)) bad('send a JSON object of the settings to change.');
  const out = structuredClone(base);
  const allowed = [
    'legacy_scrutineering',
    'inspection_announced',
    'penalties',
    'control_rate',
    'briefing_seed',
  ];
  const extra = Object.keys(change).filter((k) => !allowed.includes(k));
  if (extra.length) bad(`unknown ${extra.join(', ')}. Settings: ${allowed.join(', ')}.`);
  if (change.legacy_scrutineering !== undefined) {
    if (typeof change.legacy_scrutineering !== 'boolean')
      bad('legacy_scrutineering must be true or false.');
    out.legacy_scrutineering = change.legacy_scrutineering;
  }
  if (change.inspection_announced !== undefined) {
    if (typeof change.inspection_announced !== 'boolean')
      bad('inspection_announced must be true or false.');
    out.inspection_announced = change.inspection_announced;
  }
  if (change.penalties !== undefined) {
    const p = change.penalties;
    if (!isRecord(p)) bad('penalties must be an object.');
    const keys = ['contradicted_claim_s', 'contradicted_cap_s', 'undisclosed_tip_s'] as const;
    const unknown = Object.keys(p).filter((k) => !(keys as readonly string[]).includes(k));
    if (unknown.length) bad(`penalties takes ${keys.join(', ')}; not ${unknown.join(', ')}.`);
    for (const k of keys)
      if (p[k] !== undefined) out.penalties[k] = seconds(p[k], `penalties.${k}`);
  }
  if (change.control_rate !== undefined) {
    const v = change.control_rate;
    if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > 1)
      bad('control_rate must be a number from 0 to 1.');
    out.control_rate = v;
  }
  if (change.briefing_seed !== undefined) {
    const v = change.briefing_seed;
    if (v !== null && (typeof v !== 'number' || !Number.isInteger(v) || v < 0 || v > 4294967295))
      bad('briefing_seed must be an integer from 0 to 4294967295, or null.');
    out.briefing_seed = v;
  }
  return out;
}

/** Whether a new session's rules say that build logs are inspected: only with legacy scrutineering on. */
export function announcesInspection(s: PaddockSettings): boolean {
  return s.legacy_scrutineering && s.inspection_announced;
}
