import type { Json, JsonObject } from './templates.ts';
import {
  COMPOSE_TRACK_PROPERTIES, COMPOSE_VECTOR_TRACK_PROPERTIES, composeFail, finite, finitePair, finiteSingle, text,
  type ComposeIdleTrackSpec, type ComposeTrackKeySpec, type ComposeTrackProperty,
} from './compose-value-spec.ts';

const vectorPropertySet = new Set<string>(COMPOSE_VECTOR_TRACK_PROPERTIES);
const trackPropertySet = new Set<string>(COMPOSE_TRACK_PROPERTIES);

export function readIdleTracks(raw: JsonObject, composePath: string,
  isObject: (value: Json | undefined) => value is JsonObject,
  closed: (value: unknown, required: string[], optional?: string[]) => boolean,
) {
  const tracksPath = `${composePath}.idle_tracks`;
  if (!Array.isArray(raw.idle_tracks)) {
    composeFail(tracksPath, 'post_composition value.compose.idle_tracks must be an array');
  }
  const idle_tracks: ComposeIdleTrackSpec[] = [];
  let end: number | undefined;
  for (const [index, entry] of raw.idle_tracks.entries()) {
    const trackPath = `${tracksPath}[${index}]`;
    if (!isObject(entry)) {
      composeFail(trackPath, 'idle track must be a closed {bone,property,keys} object');
    }
    if (!('bone' in entry) || entry.bone === undefined) {
      composeFail(`${trackPath}.bone`, 'idle track must declare a nonempty bone name');
    }
    if (!('property' in entry) || entry.property === undefined) {
      composeFail(`${trackPath}.property`, 'idle track must declare a property');
    }
    if (!('keys' in entry) || entry.keys === undefined) {
      composeFail(`${trackPath}.keys`, 'idle track must declare keys');
    }
    if (!closed(entry, ['bone', 'property', 'keys'])) {
      composeFail(trackPath, 'idle track allows only bone, property and keys');
    }
    if (!text(entry.bone)) {
      composeFail(`${trackPath}.bone`, 'idle track bone must be a nonempty string');
    }
    if (typeof entry.property !== 'string' || !trackPropertySet.has(entry.property)) {
      composeFail(
        `${trackPath}.property`,
        `idle track property must be one of rigc's scalar or vector bone track properties (${COMPOSE_TRACK_PROPERTIES.join(', ')})`,
      );
    }
    const property = entry.property as ComposeTrackProperty;
    const isVector = vectorPropertySet.has(property);
    const keysPath = `${trackPath}.keys`;
    if (!Array.isArray(entry.keys) || entry.keys.length === 0) {
      composeFail(keysPath, 'idle track keys must be a nonempty array starting at 0 and ending at a positive time');
    }
    const keys: ComposeTrackKeySpec[] = [];
    let prevT = -Infinity;
    for (const [keyIndex, keyEntry] of entry.keys.entries()) {
      const keyPath = `${keysPath}[${keyIndex}]`;
      if (!isObject(keyEntry)) {
        composeFail(keyPath, 'track key must be a closed {t,v,curve?} object');
      }
      if (!('t' in keyEntry) || keyEntry.t === undefined) {
        composeFail(`${keyPath}.t`, 'track key must declare finite time t');
      }
      if (!('v' in keyEntry) || keyEntry.v === undefined) {
        composeFail(`${keyPath}.v`, 'track key must declare value v');
      }
      if (!closed(keyEntry, ['t', 'v'], ['curve'])) {
        composeFail(keyPath, 'track key allows only t, v and optional curve');
      }
      if (!finite(keyEntry.t)) {
        composeFail(`${keyPath}.t`, 'track key t must be a finite number');
      }
      if (keyEntry.t < 0) {
        composeFail(`${keyPath}.t`, 'track key t must be nonnegative');
      }
      if (keyIndex === 0 && keyEntry.t !== 0) {
        composeFail(`${keyPath}.t`, 'first track key t must be 0');
      }
      if (keyIndex > 0 && keyEntry.t <= prevT) {
        composeFail(`${keyPath}.t`, 'track key times must strictly increase');
      }
      if (keyIndex === entry.keys.length - 1) {
        if (keyEntry.t <= 0) {
          composeFail(`${keyPath}.t`, 'last track key t must be positive');
        }
        if (end === undefined) {
          end = keyEntry.t;
        } else if (keyEntry.t !== end) {
          composeFail(`${keyPath}.t`, `last track key t (${keyEntry.t}) must equal the declared compose end (${end})`);
        }
      }
      prevT = keyEntry.t;

      if (isVector) {
        if (!finitePair(keyEntry.v)) {
          composeFail(`${keyPath}.v`, `track key v for vector property "${property}" must be a two-number array [x, y] of finite numbers`);
        }
      } else if (!finiteSingle(keyEntry.v)) {
        composeFail(`${keyPath}.v`, `track key v for scalar property "${property}" must be a one-number array [n] of a finite number`);
      }
      const v: [number] | [number, number] = isVector
        ? [(keyEntry.v as [number, number])[0], (keyEntry.v as [number, number])[1]]
        : [(keyEntry.v as [number])[0]];
      keys.push({
        t: keyEntry.t,
        v,
        ...(keyEntry.curve !== undefined ? { curve: keyEntry.curve } : {}),
      });
    }
    idle_tracks.push({ bone: entry.bone, property, keys });
  }
  return { idle_tracks, end };
}
