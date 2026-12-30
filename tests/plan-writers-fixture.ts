import { expect } from 'bun:test';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isObject } from '../src/check.ts';
import { Refusal } from '../src/refusal.ts';
import { stepHash } from '../src/step-hash.ts';
import type { Json, JsonObject } from '../src/templates.ts';
import { checkProject, planCommand, testClock } from './clock.ts';
import { plantLegacyReopen, fixture, waypoint } from './fixtures.ts';

export const read = (dir: string): JsonObject => JSON.parse(readFileSync(join(dir, 'project.json'), 'utf8'));
export const save = (dir: string, project: JsonObject): void => writeFileSync(join(dir, 'project.json'), `${JSON.stringify(project, null, 2)}\n`);
export const fields = ['--phase', 'post', '--order', '1', '--does', 'Frame the approved rig.', '--produces', 'A camera track.',
  '--rests-on', 'bones', '--bar', 'The frame retains every approved part.'];
export const codes = (dir: string): string[] => checkProject(dir).refusals.map(finding => finding.code);
export function draft(): string {
  testClock.set('2026-11-20T00:00:00Z');
  return fixture(project => {
    waypoint(project, 'bones').guide = { delegated: false, by: 'user', at: '2026-11-10T00:00:00Z', verbatim: 'Use the approved rig.', value: 'Use the approved rig.' };
  }, 'project.json');
}
export function write(dir: string, action: string, id = 'camera', flags: string[] = []): void {
  expect(planCommand([action, id, dir, '--by', 'agent', ...flags]).exit).toBe(0);
}
export function unchanged(dir: string, code: string, action: () => unknown): void {
  const before = readFileSync(join(dir, 'project.json'));
  let error: unknown;
  try { action(); } catch (caught) { error = caught; }
  expect(error).toBeInstanceOf(Refusal);
  expect((error as Refusal).code).toBe(code);
  expect(readFileSync(join(dir, 'project.json'))).toEqual(before);
}
export function reopen(dir: string, stage = 'plan-approved'): void {
  const words = join(dir, 'words.txt');
  writeFileSync(words, 'Reopen the plan for a new draft.');
  plantLegacyReopen(dir, stage, { by: 'user', wordsFile: words });
}
export function retained(record: JsonObject, at = '2026-11-20T00:00:00Z'): JsonObject {
  return { step: structuredClone(record), sha256: stepHash(record), action: 'revised', at, by: 'agent' };
}
export function isHashFor(value: Json, id: string): boolean {
  return isObject(value) && isObject(value.step_hashes) && typeof value.step_hashes[id] === 'string';
}
