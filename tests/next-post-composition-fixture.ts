import { expect } from 'bun:test';
import { cpSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PROJECT_STAGE_ORDER } from '../src/stages.ts';
import { stepStatusEntry } from '../src/stage-progress.ts';
import type { JsonObject } from '../src/templates.ts';
import { arr, obj } from './fixtures.ts';
import { tempDir } from './helpers.ts';

export const COMPOSITION_ANSWER = 'interview.post.items[post_composition].guide';
export const PICK_CHRONOLOGY = 'POST_COMPOSITION_PICK_CHRONOLOGY';
export const iso = (at: number): string => new Date(at).toISOString();

export function compositionItem(project: JsonObject): JsonObject {
  return arr(obj(obj(project.interview).post).items).map(obj).find(item => item.id === 'post_composition')!;
}

export function motionProject() {
  const dir = join(tempDir(), 'project');
  cpSync(join(import.meta.dir, '../templates/example-current'), dir, { recursive: true });
  const recordPath = join(dir, 'project.json');
  const read = (): JsonObject => JSON.parse(readFileSync(recordPath, 'utf8')) as JsonObject;
  const project = read();
  const advances = arr(project.advances).map(obj);
  const now = Date.parse(String(advances.at(-1)!.at)) + 120_000;
  const motionArrival = advances.findIndex(move => move.order === PROJECT_STAGE_ORDER && move.stage === 'motion');
  expect(motionArrival).toBeGreaterThanOrEqual(0);
  project.stage = 'motion';
  project.advances = advances.slice(0, motionArrival + 1);
  project.signoffs = arr(project.signoffs).filter(signature =>
    !['rig-review', 'post-interview', 'direction-review'].includes(String(obj(signature).stage)));
  delete obj(project.current).motion;
  delete obj(project.current).direction;
  const interview = obj(project.interview);
  interview.step_plans = arr(interview.step_plans).filter(plan => obj(plan).step !== 'direction');
  const post = obj(interview.post);
  const composition = arr(post.items).map(obj).find(item => item.id === 'post_composition')!;
  const retired = ['camera_depth', 'post_timing'].map(id => ({ id, guide: null }));
  post.items = [{ ...composition, guide: null }, ...retired];
  const rigSteps = arr(obj(project.plan).steps).map(obj).filter(step => step.phase === 'rig');
  obj(project.plan).steps = rigSteps;
  // Rewind to the in-progress motion step before its render was recorded.
  const motion = rigSteps.find(step => step.id === 'motion')!;
  if (motion.status_history !== undefined) {
    const history = arr(motion.status_history);
    expect(history.at(-1)).toMatchObject({ from_status: 'in-progress', status: 'done' });
    motion.status_history = history.slice(0, -1);
  }
  if (motion.status_history === undefined) {
    // Exercise the retained explicit completion gate on the otherwise compact fixture.
    Object.assign(motion, { does: 'Render the motion.', produces: 'Verified motion frames.', status: 'pending' });
    motion.status_history = [stepStatusEntry(motion, 'in-progress', 'agent', now - 1)];
  }
  motion.status = 'in-progress';
  writeFileSync(recordPath, JSON.stringify(project));
  return { dir, now, read };
}
