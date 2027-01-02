import { join } from 'node:path';
import type { CheckReport } from '../src/check.ts';
import type { Json, JsonObject } from '../src/templates.ts';
import { materializeFixture } from './fixtures.ts';
import { tempDir, type TempDirScope } from './helpers.ts';

export type Mutate = (project: JsonObject) => void;

/** A project folder in the OS temp dir holding the filled example, mutated in place. Nothing is copied into the repo. */
export function fixture(mutate: Mutate = () => {}, template = 'legacy-example-project.json', options?: { scope?: TempDirScope }): string {
  return materializeFixture(join(tempDir('rig-create-test-', options), 'project'), project => {
    if (template === 'project.json') obj(project.interview).order = { spec: 'rig-create/stage-order@1', adopted_at: '2026-11-05T00:00:00Z' };
    mutate(project);
  }, template);
}

// Typed access into the record, so a mutation names the object it changes.
export function obj(v: Json | undefined): JsonObject {
  if (v === null || v === undefined || typeof v !== 'object' || Array.isArray(v)) throw new Error('expected an object');
  return v;
}
export function arr(v: Json | undefined): Json[] {
  if (!Array.isArray(v)) throw new Error('expected an array');
  return v;
}
export function byId(list: Json[], id: string): JsonObject {
  const found = list.find((x) => obj(x).id === id);
  if (found === undefined) throw new Error(`no item ${id}`);
  return obj(found);
}
export const waypoint = (p: JsonObject, id: string): JsonObject => byId(arr(obj(p.interview).waypoints), id);
export const framing = (p: JsonObject, id: string): JsonObject => byId(arr(obj(p.interview).framing), id);
export const step = (p: JsonObject, id: string): JsonObject => byId(arr(obj(p.plan).steps), id);
export const signoffs = (p: JsonObject): JsonObject[] => arr(p.signoffs).map(obj);
export function dropSignoffs(p: JsonObject, keep: (s: JsonObject) => boolean): void {
  p.signoffs = signoffs(p).filter(keep);
}

export const codes = (r: CheckReport): string[] => r.refusals.map((f) => f.code);
export const withCode = (r: CheckReport, code: string) => r.refusals.filter((f) => f.code === code);
