import { expect, test } from 'bun:test';
import { asArray, isObject } from '../src/check.ts';
import { stageIndex } from '../src/stages.ts';
import { type JsonObject } from '../src/templates.ts';
import { advanceCommand } from './clock.ts';
import { retainSignoffs } from './fixtures.ts';
import { CONFIG, PARTS, put, binding, staleFixture, readProject, next, motionReplayCommand, freshPost, rebuildTargets } from './next-stale-fixture.ts';

test('post-interview hides stale option authoring, Review groups and answer refresh while preserving independent plan work', () => {
  const dir = staleFixture(project => {
    project.stage = 'post-interview';
    delete project.scenes;
    project.versions = asArray(project.versions).filter(v => isObject(v) && v.kind === 'rig');
    (project.direction_contract as JsonObject).grandfathered_posts = [];
    retainSignoffs(project, row => stageIndex(String(row.stage)) < stageIndex('post-interview'));
    project.advances = asArray(project.advances).filter(row => isObject(row) && stageIndex(String(row.stage)) <= stageIndex('post-interview'));
    const post = (project.interview as JsonObject).post as JsonObject;
    for (const item of asArray(post.items).filter(isObject)) {
      if (item.id !== 'post_composition') continue;
      item.pending_options = ((item.guide as JsonObject).choice as JsonObject).set!;
      item.guide = null;
    }
    const plan = project.plan as JsonObject;
    plan.steps = asArray(plan.steps).filter(step => isObject(step) && step.phase !== 'post');
  });
  const staleRecord = readProject(dir);
  const project = structuredClone(staleRecord);
  (project.current as { rig: JsonObject }).rig.built_from = [binding(dir, PARTS), binding(dir, CONFIG)];
  put(dir, 'project.json', project);
  const fresh = next(dir);
  expect(fresh.effective_stage).toBe('motion');
  expect(fresh.refusals.map(finding => finding.code)).toEqual(['INTERVIEW_INCOMPLETE']);
  expect(fresh.moves.some(move => move.command?.startsWith('rig-create interview-answer post_composition '))).toBe(true);
  expect(fresh.moves.some(move => move.command?.startsWith('rig-create job open ') && move.command.includes('--question post_composition'))).toBe(true);
  const plan = fresh.moves.find(move => move.command?.startsWith('rig-create plan propose direction '));
  expect(plan).toBeDefined();
  const offersChoice = (report: ReturnType<typeof next>) => report.moves.some(move =>
    move.command?.startsWith('rig-create interview-options ') || move.command?.startsWith('rig-create interview-answer ')
      || move.command?.startsWith('rig-create candidate open ') || move.command?.includes('--question post_composition'));

  put(dir, 'project.json', staleRecord);
  const stale = next(dir);
  expect(stale.moves.filter(move => !move.field.startsWith('current.'))).toEqual([plan!]);
  expect(stale.awaits).not.toContain('interview.post.items[post_composition].guide');
  expect(offersChoice(stale)).toBe(false);

  // Without a registered set, drafting the composition also depends on live motion.
  for (const record of [project, staleRecord]) {
    const post = (record.interview as JsonObject).post as JsonObject;
    delete asArray(post.items).filter(isObject).find(item => item.id === 'post_composition')!.pending_options;
  }
  put(dir, 'project.json', project);
  const single = next(dir);
  expect(single.moves.some(move => move.command?.startsWith('rig-create interview-options post_composition '))).toBe(true);
  put(dir, 'project.json', staleRecord);
  expect(next(dir).moves.filter(move => !move.field.startsWith('current.'))).toEqual([plan!]);
  expect(offersChoice(next(dir))).toBe(false);
});

function postFixture(stepStatus: 'pending' | 'done'): string {
  return staleFixture(project => {
    project.stage = 'post';
    project.versions = asArray(project.versions).filter(v => isObject(v) && v.kind === 'rig');
    retainSignoffs(project, row => stageIndex(String(row.stage)) < stageIndex('direction-review'));
    project.advances = asArray(project.advances).filter(row => isObject(row) && stageIndex(String(row.stage)) <= stageIndex('post'));
    (project.direction_contract as JsonObject).grandfathered_posts = [];
    if (stepStatus === 'pending') {
      for (const step of asArray((project.plan as JsonObject).steps).filter(isObject)) {
        if (step.phase !== 'post') continue;
        step.status = 'pending';
        delete step.status_history;
      }
    }
  });
}

test('stale rig leads with rebuilds while independent post step statuses stay runnable', () => {
  const dir = postFixture('pending');
  put(dir, 'outputs/motion.next/frames.json', { frames: 2 });
  const staleRecord = readProject(dir);
  put(dir, 'project.json', freshPost(dir, staleRecord));
  const fresh = next(dir);
  const plan = ['camera', 'timing', 'composition'].map(id => ({
    role: 'agent' as const, field: `plan.steps[${id}].status`, awaits: `plan.steps[${id}].status`,
    command: `rig-create step-status ${id} in-progress ${dir} --by agent`,
    act: `advance plan.steps[${id}].status from pending to in-progress`,
  }));
  expect(fresh).toMatchObject({ effective_stage: 'motion', refusals: [] });
  // A recorded current.motion is replaced only through its rebuild move; staged bytes alone offer no record (#1030).
  expect(fresh.moves).toEqual(plan);
  expect(fresh.awaits).toEqual(plan.map(move => move.awaits));

  put(dir, 'project.json', staleRecord);
  const stale = next(dir);
  expect(stale).toMatchObject({ effective_stage: 'motion', refusals: [] });
  expect(stale.moves.slice(0, 3).map(({ field, awaits, command }) => ({ field, awaits, command })))
    .toEqual(rebuildTargets.map(field => ({ field, awaits: field, command: field === 'current.motion' ? motionReplayCommand(dir) : null })));
  expect(stale.moves.slice(3)).toEqual(plan);
  expect(stale.awaits).toEqual([...rebuildTargets, ...plan.map(move => move.awaits)]);
});

test('stale rig and motion suppress the advance to direction and its stage await', () => {
  const dir = postFixture('done');
  const staleRecord = readProject(dir);
  const freshRecord = freshPost(dir, staleRecord);
  put(dir, 'project.json', freshRecord);
  const fresh = next(dir);
  expect(fresh).toMatchObject({ effective_stage: 'motion', refusals: [] });
  expect(fresh.moves.filter(move => move.field === 'stage')).toEqual([{
    role: 'agent', field: 'stage', awaits: 'project.stage',
    command: `rig-create advance direction ${dir}`, act: 'advance stage from motion to direction',
  }]);
  expect(fresh.awaits).toContain('project.stage');
  expect(fresh.moves.some(move => move.command?.startsWith('rig-create direction write '))).toBe(false);

  put(dir, 'project.json', staleRecord);
  const stale = next(dir);
  expect(stale).toMatchObject({ effective_stage: 'motion', refusals: [] });
  expect(stale.moves.map(move => move.field)).toEqual(rebuildTargets);
  expect(stale.awaits).not.toContain('project.stage');

  put(dir, 'project.json', freshRecord);
  expect(advanceCommand(['direction', dir])).toMatchObject({ exit: 0 });
  expect(readProject(dir).stage).toBe('direction');
});
