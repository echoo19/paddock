/**
 * Loaders for recorded replays and track geometry. Everything the browser draws
 * is schema-checked first, so a bad file fails loudly with the field at fault.
 */
import { parse, type Replay, type TrackGeometry } from '@paddock/shared';

export function parseReplay(json: unknown): Replay {
  return parse('replay', json);
}

export function parseTrackGeometry(json: unknown): TrackGeometry {
  return parse('trackGeometry', json);
}
