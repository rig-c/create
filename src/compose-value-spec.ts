import type { Json, JsonObject } from './templates.ts';

export const COMPOSE_VALUE_INVALID = 'COMPOSE_VALUE_INVALID';

const COMPOSE_VALUE_REMEDY =
  'register a fresh option set with rig-create interview-options post_composition and relay a post_composition choice with rig-create interview-answer post_composition --owner-chat (or complete a historical delegated agent_decision) whose value.compose binds {canvas,plates,order,character,idle_tracks,camera_scene?,idle?,repeats?} with empty idle_tracks or a common positive track end';

/**
 * Vector and scalar bone track properties from `@rig-c/core`:
 * cited from `node_modules/@rig-c/core/docs/AUTHORING.md` §4.4 (the `bone` target
 * rows in the track property table, lines 4923–4926, where vector properties key
 * `[x, y]` and scalar properties key `[value]`, and `BONE_TRACKS` in
 * `node_modules/@rig-c/core/src/compile.ts`, where vector properties have
 * `fields: ['x', 'y']` and scalar properties have `fields: ['value']`). `inherit`
 * keys a stepped mode name rather than a number-channel array and is excluded.
 */
export const COMPOSE_VECTOR_TRACK_PROPERTIES = ['translate', 'scale', 'shear'] as const;
export const COMPOSE_SCALAR_TRACK_PROPERTIES = [
  'translatex',
  'translatey',
  'scalex',
  'scaley',
  'shearx',
  'sheary',
  'rotate',
] as const;
export const COMPOSE_TRACK_PROPERTIES = [
  ...COMPOSE_VECTOR_TRACK_PROPERTIES,
  ...COMPOSE_SCALAR_TRACK_PROPERTIES,
] as const;

export type ComposeVectorTrackProperty = (typeof COMPOSE_VECTOR_TRACK_PROPERTIES)[number];
export type ComposeScalarTrackProperty = (typeof COMPOSE_SCALAR_TRACK_PROPERTIES)[number];
export type ComposeTrackProperty = (typeof COMPOSE_TRACK_PROPERTIES)[number];

export interface ComposeCanvasSpec {
  width: number;
  height: number;
}

export interface ComposePlateSpec {
  name: string;
  image: string;
  at: [number, number];
  opaque_backdrop?: boolean;
}

export interface ComposeCharacterSpec {
  offset: [number, number];
  scale?: number;
  with_idle?: Record<string, number | false>;
  /** Create validates this receipt separately from the Parts scene fields. */
  with_idle_refused?: Json;
  idle_repeats?: number;
}

export interface ComposeTrackKeySpec {
  t: number;
  v: [number] | [number, number];
  curve?: Json;
}

export interface ComposeIdleTrackSpec {
  bone: string;
  property: ComposeTrackProperty;
  keys: ComposeTrackKeySpec[];
}

export interface ComposeValueSpec {
  canvas: ComposeCanvasSpec;
  plates: ComposePlateSpec[];
  order: string[];
  character: ComposeCharacterSpec;
  idle_tracks: ComposeIdleTrackSpec[];
  camera_scene?: JsonObject;
  idle?: { duration: number };
  repeats?: { idle: number };
  end?: number;
}

export function hasComposeIdleDeclaration(value: ComposeValueSpec): boolean {
  return value.character.with_idle !== undefined || value.character.idle_repeats !== undefined
    || value.idle !== undefined || value.repeats !== undefined;
}

export class ComposeValueError extends Error {
  constructor(
    readonly code: string,
    readonly path: string,
    why: string,
    remedy = COMPOSE_VALUE_REMEDY,
  ) {
    super(`${path}: ${why}; ${remedy}`);
  }
}

export function composeFail(path: string, why: string, remedy = COMPOSE_VALUE_REMEDY): never {
  throw new ComposeValueError(COMPOSE_VALUE_INVALID, path, why, remedy);
}

export const text = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0;
export const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
export const finiteInt = (value: unknown): value is number => finite(value) && Number.isInteger(value);
export const positiveInt = (value: unknown): value is number => finiteInt(value) && value > 0;
export const repeatCount = (value: unknown, minimum: number): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= minimum;
export const pathShape = (value: unknown): value is string =>
  text(value) &&
  !value.startsWith('/') &&
  !value.includes('\\') &&
  !/^[A-Za-z]:/.test(value) &&
  value.split('/').every(part => part !== '' && part !== '.' && part !== '..');
export const finiteSingle = (value: unknown): value is [number] =>
  Array.isArray(value) && value.length === 1 && finite(value[0]);
export const finitePair = (value: unknown): value is [number, number] =>
  Array.isArray(value) && value.length === 2 && finite(value[0]) && finite(value[1]);
export const intPair = (value: unknown): value is [number, number] =>
  Array.isArray(value) && value.length === 2 && finiteInt(value[0]) && finiteInt(value[1]);
