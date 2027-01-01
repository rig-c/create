import { expect } from 'bun:test';
import { cpSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { EXAMPLE_ANCHOR } from '../scripts/example-time.ts';
import { amendCommand } from '../src/amend-writer.ts';
import { sha256 } from '../src/current.ts';
import type { JsonObject } from '../src/templates.ts';
import oldReplay from './fixtures/amendment-replay-before-1279.json';
import { arr, copyLegacyCurrentExample, fixture, obj, step } from './fixtures.ts';
import { tempDir } from './helpers.ts';

const { decodePng, encodePng } = createRequire(import.meta.url)('@rig-c/core/plate') as {
  decodePng: (bytes: Uint8Array) => { width: number; height: number; data: Uint8Array };
  encodePng: (width: number, height: number, rgba: Uint8Array) => Uint8Array;
};

export const START = EXAMPLE_ANCHOR + 5 * 60_000;
export const CONFIG = 'specs/rig/config.json';
export const ASSEMBLE_CONFIG = 'specs/rig/assemble.json';
export const PARTS = 'outputs/parts';
export const PARTS_STAGE = 'outputs/parts.next';
export const LAYERS = 'derived/layers';
export const readProject = (dir: string): JsonObject => JSON.parse(readFileSync(join(dir, 'project.json'), 'utf8'));
export const publicExample = () => fixture(undefined, 'example-current/project.json');
export const current = (project: JsonObject, kind: string) => obj(obj(project.current)[kind]);
export const replayCases = {
  part: { stage: 'parts', target: 'lantern', change: 'derived/layers/lantern.png',
    outputs: ['parts', 'rig', 'motion', 'direction'] },
  'config-field': { stage: 'rigging', target: '/bones', change: CONFIG, outputs: ['rig', 'motion', 'direction'] },
  'motion-track': { stage: 'rigging', target: 'idle', change: 'specs/motion/loop-seam.json', outputs: ['motion', 'direction'] },
  'interview-answer': { stage: 'rigging', target: 'bones', change: CONFIG, outputs: ['rig', 'motion', 'direction'] },
} as const;
export type Kind = keyof typeof replayCases;

export function amend(dir: string, kind: Kind, now: number) {
  const { stage, target, change } = replayCases[kind];
  const words = join(dir, 'amendment-owner-words.txt');
  writeFileSync(words, 'Revisit the proposed synthetic work.\n');
  expect(amendCommand([stage, dir, '--kind', kind, '--target', target, '--change', change,
    '--by', 'owner', '--owner-chat', words, '--said-at', new Date(now - 500).toISOString(), '--relayed-by', 'agent'], now).exit)
    .toBe(0);
}

export function editLanternPixel(dir: string) {
  const file = join(dir, replayCases.part.change);
  const before = decodePng(readFileSync(file));
  const edited = Uint8Array.from(before.data);
  const alpha = edited.findIndex((value, index) => index % 4 === 3 && value === 255);
  expect(alpha).toBeGreaterThanOrEqual(3);
  edited[alpha - 3] = edited[alpha - 3]! ^ 1;
  writeFileSync(file, encodePng(before.width, before.height, edited));
  const bytes = readFileSync(file);
  const after = decodePng(bytes);
  expect([after.width, after.height]).toEqual([before.width, before.height]);
  expect(Uint8Array.from(after.data)).toEqual(edited);
  expect(after.data.filter((value, index) => value !== before.data[index]).length).toBe(1);
  return sha256(bytes);
}

export function copyPartsRun(dir: string) {
  cpSync(join(dir, PARTS), join(dir, PARTS_STAGE), { recursive: true });
  const path = join(dir, PARTS_STAGE, 'run.json');
  const run = JSON.parse(readFileSync(path, 'utf8')) as JsonObject;
  return { path, run };
}

export function historicalReplay(completed: boolean) {
  // This delta was emitted by the pre-#1279 writers against the retained
  // three-answer example. The first advance describes the old accepted -> post-interview jump.
  const dir = join(tempDir(), 'project');
  copyLegacyCurrentExample(dir);
  const project = readProject(dir);
  project.amendments = structuredClone(oldReplay.amendments);
  project.advances = [...arr(project.advances), ...structuredClone(oldReplay.advances.slice(0, completed ? 4 : 2))];
  project.stage = completed ? 'accepted' : 'post';
  for (const [id, history] of Object.entries(oldReplay.postStatusHistory)) {
    const row = step(project, id);
    row.status = completed ? 'done' : 'in-progress';
    row.status_history = [...arr(row.status_history), ...structuredClone(history.slice(0, completed ? 2 : 1))];
  }
  if (completed) current(project, 'direction').at = oldReplay.directionAt;
  writeFileSync(join(dir, 'project.json'), `${JSON.stringify(project, null, 2)}\n`);
  return dir;
}
