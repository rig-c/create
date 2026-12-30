import { expect } from 'bun:test';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Refusal } from '../src/refusal.ts';
import { HISTORICAL_STAGE_VALUES, STAGE_ORDER_SPEC } from '../src/stages.ts';
import { signoffIdentity } from '../src/stage-progress.ts';
import type { JsonObject } from '../src/templates.ts';
import { arr, fixture, obj, retimeFixture, step } from './fixtures.ts';
import { tempDir } from './helpers.ts';
import { copyWithRunningPins } from './copied-create-pin.ts';
import { seedStoredVerdict, seedStoredVersionSignoff } from './historical-review-fixture.ts';
import { checkProject, advanceCommand, derivedCommand, stepStatusCommand, testClock } from './clock.ts';

export const read = (dir: string): JsonObject => JSON.parse(readFileSync(join(dir, 'project.json'), 'utf8'));
export const save = (dir: string, project: JsonObject): void => writeFileSync(join(dir, 'project.json'), JSON.stringify(project, null, 2) + '\n');
export const codes = (dir: string): string[] => checkProject(dir).refusals.map(f => f.code);
export function words(dir: string): string { const path = join(dir, 'words.txt'); writeFileSync(path, '\uFEFFMove the synthetic project.\r\n'); return path; }
export function advance(dir: string, stage = 'parts'): void { advanceCommand([stage, dir, '--source', 'synthetic approval']); }
export function status(dir: string, id: string, value: string): void { stepStatusCommand([id, value, dir, '--by', 'agent']); }
export function seedLegacyCheckpointCompletion(dir: string, id: string, required: boolean): void {
  const project = read(dir);
  const row = step(project, id);
  const at = testClock.iso();
  const signature = { stage: 'parts', checkpoint: id, by: 'owner', at, verbatim: 'Legacy inspection completed.' };
  if (required) arr(project.signoffs).push(signature);
  row.status = 'done';
  row.status_history = [
    { ...entry('pending', 'in-progress', at), checkpoint_required: required },
    { ...entry('in-progress', 'at-checkpoint', at), checkpoint_required: required },
    { ...entry('at-checkpoint', 'done', at), checkpoint_required: required, signoff: required ? signoffIdentity(signature) : null },
  ];
  save(dir, project);
}
export function refused(dir: string, code: string, action: () => unknown): string {
  const before = readFileSync(join(dir, 'project.json'));
  let message = '';
  try { action(); throw new Error('expected planted refusal'); } catch (error) {
    expect(error).toBeInstanceOf(Refusal); expect((error as Refusal).code).toBe(code);
    message = (error as Refusal).message;
  }
  expect(readFileSync(join(dir, 'project.json'))).toEqual(before);
  return message;
}
export function partsProject(stage = 'plan-approved', split = false): string {
  return fixture(p => {
    p.stage = stage; p.versions = [];
    p.signoffs = arr(p.signoffs).slice(0, 2);
    retimeFixture(p, Date.parse('2026-11-16T00:00:00Z'));
    for (const raw of arr(obj(p.plan).steps)) obj(raw).status = 'pending';
    if (split) {
      obj(p.interview).order = { spec: STAGE_ORDER_SPEC, adopted_at: '2026-11-07T00:00:00Z' };
      p.stage_values = [...HISTORICAL_STAGE_VALUES];
    }
  });
}

/**
 * A current-example Parts project whose See-through and Assemble rows are pending
 * and whose See-through Layers are bound through `derived add`, so the real
 * step-status writer can record See-through done.
 */
export function currentPartsProject(): string {
  testClock.reset();
  const dir = fixture(project => {
    // The explicit cohort predates the compact plan's creation marker.
    delete project.created_at;
    project.stage = 'parts';
    delete project.current;
    project.advances = []; project.signoffs = []; project.derived = [];
    // No rig exists yet, so no option set bound to a rig record is offered.
    const interview = obj(project.interview);
    for (const raw of arr(obj(interview.post).items)) if (obj(raw).id === 'post_composition') obj(raw).guide = null;
    interview.step_plans = arr(interview.step_plans).filter(entry => obj(entry).step !== 'direction');
    obj(project.plan).steps = arr(obj(project.plan).steps)
      .filter(raw => ['seethrough', 'assemble'].includes(String(obj(raw).id)))
      .map(raw => { const { status_history: _history, ...row } = obj(raw); return { ...row, status: 'pending' }; });
  }, 'example-current/project.json');
  expect(derivedCommand(['add', dir, '--source', 'inputs/painting.png', '--file', 'derived/layers']).exit).toBe(0);
  return dir;
}

export function interviewArrival(stage: string): string {
  const dir = join(tempDir(), 'project');
  const checkpoint = stage === 'rigging-interview' ? '2-rigging-answers' : '3-rig-review';
  copyWithRunningPins(join(import.meta.dir, '../templates/example-chain/checkpoints', checkpoint), dir);
  if (stage === 'rigging-interview') {
    const project = read(dir);
    project.stage = 'parts-review';
    project.advances = arr(project.advances ?? []).filter(raw => obj(raw).stage !== stage);
    save(dir, project);
  } else {
    seedStoredVerdict(dir, 1, { review: 'rig-review', verdict: 'accepted', by: 'user', at: testClock.now(), verbatim: readFileSync(words(dir), 'utf8'), source: 'synthetic approval' });
    seedStoredVersionSignoff(dir, 'rig-review', 1, { by: 'user', at: testClock.now(), verbatim: readFileSync(words(dir), 'utf8') });
    const project = read(dir);
    const complete = JSON.parse(readFileSync(join(import.meta.dir, '../templates/example-chain/project.json'), 'utf8')) as JsonObject;
    obj(project.plan).steps = [...arr(obj(project.plan).steps), ...arr(obj(complete.plan).steps)
      .filter(raw => obj(raw).phase === 'post').map(raw => ({ ...obj(raw), status: 'pending' }))];
    save(dir, project);
  }
  return dir;
}

export function arrive(dir: string, stage: string): 'rigging' | 'direction' {
  if (stage === 'rigging-interview') {
    const boundary = obj(arr(read(dir).advances).find(raw => obj(raw).stage === 'parts-review'));
    const receipt = obj(boundary.parts_check);
    advanceCommand(['rigging', dir, '--parts-check', String(receipt.path), '--parts', String(receipt.parts)]);
    return 'rigging';
  }
  advance(dir, 'direction');
  return 'direction';
}

export const entry = (from: string, to: string, at: string): JsonObject => ({ from_status: from, status: to, by: 'agent', at, checkpoint_required: false, signoff: null });
