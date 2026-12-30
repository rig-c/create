import { afterEach, expect, test } from 'bun:test';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { EXAMPLE_NOW } from '../scripts/example-time.ts';
import { checkReplacedSignoffs } from '../src/plan-history.ts';
import { stepHash } from '../src/step-hash.ts';
import type { Json, JsonObject } from '../src/templates.ts';
import { amendCommand, checkDirections, signoffCommand, testClock } from './clock.ts';
import { directionFixture } from './direction-fixture.ts';
import { arr, fixture, obj, step } from './fixtures.ts';
import { tempDir } from './helpers.ts';
import { seedStoredVersionSignoff } from './historical-review-fixture.ts';
import { seedRetainedDirectionPost } from './numbered-seed.ts';
import { read, fields, codes, draft, write, unchanged, reopen, retained } from './plan-writers-fixture.ts';

afterEach(() => testClock.reset());

function rigReplacement(): { dir: string; original: JsonObject; removedStep: JsonObject; priorHistory: Json[]; flags: string[] } {
  testClock.set(EXAMPLE_NOW);
  const dir = fixture(() => {}, 'example-numbered/example-project.json');
  const project = read(dir);
  const original = step(project, 'seethrough');
  const priorHistory = arr(obj(project.plan).replaced);
  reopen(dir);
  const removedStep = step(read(dir), 'seethrough');
  write(dir, 'remove', 'seethrough');
  const flags = ['--phase', 'rig', '--order', String(original.order), '--does', 'Rebuild the approved parts.',
    '--produces', 'Replacement parts.', '--rests-on', 'seethrough', '--bar', 'The replacement meets the owner answer.'];
  return { dir, original, removedStep, priorHistory, flags };
}

test('a removed done rig step accepts its waypoint id after a later plan-approved reopen and keeps full history', () => {
  const { dir, removedStep, priorHistory, flags } = rigReplacement();
  const before = read(dir);
  const history = arr(obj(before.plan).replaced);
  expect(priorHistory.length).toBeGreaterThan(0);
  expect(history.slice(0, -1)).toEqual(priorHistory);
  const removal = obj(history.at(-1));
  expect(removal).toEqual({ ...retained(removedStep, testClock.iso()), action: 'removed' });
  unchanged(dir, 'STEP_NOT_A_WAYPOINT', () => write(dir, 'add', 'seethrough-raw', flags));
  write(dir, 'add', 'seethrough', flags);
  const after = read(dir);
  expect(arr(obj(after.plan).steps).filter(value => obj(value).id === 'seethrough')).toHaveLength(1);
  expect(step(after, 'seethrough')).toMatchObject({ status: 'pending' });
  expect(step(after, 'seethrough').checkpoint).toBeUndefined();
  expect(step(after, 'seethrough').status_history).toBeUndefined();
  expect(obj(after.plan).replaced).toEqual(history);
  expect(obj(removal.step).status_history).toBeDefined();
  expect(codes(dir)).toEqual([]);
  testClock.set(EXAMPLE_NOW + 1_000);
  write(dir, 'revise', 'seethrough', ['--bar', 'A refined replacement bar.']);
  expect(step(read(dir), 'seethrough').status).toBe('pending');
  testClock.set(EXAMPLE_NOW + 2_000);
  write(dir, 'remove', 'seethrough');
  testClock.set(EXAMPLE_NOW + 3_000);
  write(dir, 'add', 'seethrough', flags);
  expect(codes(dir)).toEqual([]);
});

test('#674 a completed step is replaced under the same id after an amendment and retains its signed history', () => {
  testClock.set(EXAMPLE_NOW);
  const dir = fixture(() => {}, 'example-numbered/example-project.json');
  const before = read(dir);
  const original = step(before, 'seethrough');
  expect(original.status).toBe('done');

  writeFileSync(join(dir, 'changed-input.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>\n');
  const quote = join(dir, 'amend.txt');
  writeFileSync(quote, 'Redo the synthetic separation with this updated input.\n');
  expect(amendCommand(['plan-approved', dir, '--kind', 'part', '--target', 'seethrough',
    '--change', 'changed-input.svg', '--by', 'user', '--verbatim-file', quote]).exit).toBe(0);
  write(dir, 'remove', 'seethrough');
  const archived = obj(arr(obj(read(dir).plan).replaced).at(-1));
  const flags = ['--phase', 'rig', '--order', String(original.order), '--does', 'Rebuild the approved parts.',
    '--produces', 'Replacement parts.', '--rests-on', 'seethrough', '--bar', 'The replacement meets the owner answer.'];
  write(dir, 'add', 'seethrough', flags);

  const after = read(dir);
  expect(after.stage).toBe(before.stage!);
  expect(after.reopens).toEqual(before.reopens);
  expect(after.signoffs).toEqual(before.signoffs);
  expect(step(after, 'seethrough')).toMatchObject({ status: 'pending', does: 'Rebuild the approved parts.' });
  expect(obj(arr(obj(after.plan).replaced).at(-1))).toEqual(archived);
  expect(archived.sha256).toBe(stepHash(original));
  expect(obj(arr(obj(archived.step).status_history).at(-1)).status).toBe('done');
  expect(codes(dir)).toEqual([]);
});

function postReplacement(stage = 'rig-review'): { dir: string; original: JsonObject; removedStep: JsonObject; priorHistory: Json[]; flags: string[] } {
  testClock.set(EXAMPLE_NOW);
  const dir = fixture(() => {}, 'example-numbered/example-project.json');
  const project = read(dir);
  const original = step(project, 'camera');
  const priorHistory = arr(obj(project.plan).replaced);
  reopen(dir, stage);
  const removedStep = step(read(dir), 'camera');
  write(dir, 'remove', 'camera');
  const flags = ['--phase', 'post', '--order', String(original.order), '--does', 'Frame the second take.',
    '--produces', 'The second take camera track.', '--rests-on', 'camera_depth', '--bar', 'The second take push-in closes cleanly.'];
  return { dir, original, removedStep, priorHistory, flags };
}

test.each(['rig-review', 'post-interview'])('a removed done post step accepts its id after a later %s reopen and retains the first take record in plan.replaced', stage => {
  const { dir, original, removedStep, priorHistory, flags } = postReplacement(stage);
  const before = read(dir);
  const history = arr(obj(before.plan).replaced);
  expect(priorHistory.length).toBeGreaterThan(0);
  expect(history.slice(0, -1)).toEqual(priorHistory);
  const removal = obj(history.at(-1));
  expect(removal).toEqual({ ...retained(removedStep, testClock.iso()), action: 'removed' });
  write(dir, 'add', 'camera', flags);
  const after = read(dir);
  expect(arr(obj(after.plan).steps).filter(value => obj(value).id === 'camera')).toHaveLength(1);
  expect(step(after, 'camera')).toMatchObject({ does: 'Frame the second take.', bar: 'The second take push-in closes cleanly.', status: 'pending' });
  expect(step(after, 'camera').checkpoint).toBeUndefined();
  expect(step(after, 'camera').status_history).toBeUndefined();
  expect(obj(after.plan).replaced).toEqual(history);
  const archived = obj(removal.step);
  expect(archived.does).toBe(original.does);
  expect(archived.bar).toBe(original.bar);
  expect(obj(arr(archived.status_history).at(-1)).status).toBe('done');
  expect(codes(dir)).toEqual([]);
});

test('after a cycle and rig-review reopen, replacing camera lets post-interview signoff and direction write cite the new step while retaining take 1 in plan.replaced', () => {
  const dir = join(tempDir(), 'second-take');
  const f = directionFixture(dir);
  testClock.set('2026-11-04T09:01:00Z');
  expect(seedRetainedDirectionPost(['write', '2', dir, '--file', 'evidence/input.json', '--rig', '1'], testClock.now()).exit).toBe(0);
  const take1 = f.load();
  for (const id of ['camera', 'timing']) {
    step(take1, id).status = 'done';
    step(take1, id).status_history = [{ from_status: 'in-progress', status: 'done', by: 'agent', at: '2026-11-04T09:01:00Z', checkpoint_required: false, signoff: null }];
  }
  take1.signoffs = [{ stage: 'parts-review', checkpoint: null, by: 'user', at: '2026-11-04T08:00:00Z', verbatim: 'Accept parts.' }, ...arr(take1.signoffs)];
  obj(arr(take1.versions)[1]).verdicts = [{ review: 'direction-review', verdict: 'accepted', by: 'user', at: '2026-11-04T09:02:00Z', verbatim: 'Accept take 1.' }];
  f.save(take1);
  testClock.set('2026-11-04T09:02:00Z');
  expect(() => signoffCommand(['direction-review', dir, '--by', 'user', '--verbatim-file', join(dir, 'approval.txt')]))
    .toThrow(expect.objectContaining({ code: 'NUMBERED_WRITER_REMOVED' }));
  seedStoredVersionSignoff(dir, 'direction-review', 2, {
    by: 'user',
    at: '2026-11-04T09:02:00Z',
    verbatim: readFileSync(join(dir, 'approval.txt'), 'utf8'),
  });
  const take1Camera = structuredClone(step(f.load(), 'camera'));
  expect(take1Camera.does).toBe('Author direction');
  expect(take1Camera.status).toBe('done');

  testClock.set('2026-11-04T09:10:00Z');
  reopen(dir, 'rig-review');
  write(dir, 'remove', 'camera');
  const take2Flags = ['--phase', 'post', '--order', '1', '--does', 'Author second-take camera framing',
    '--produces', 'second-take direction document', '--rests-on', 'camera_depth', '--bar', 'second-take camera keys validate'];
  write(dir, 'add', 'camera', take2Flags);

  const afterAdd = f.load();
  expect(step(afterAdd, 'camera').does).toBe('Author second-take camera framing');
  expect(step(afterAdd, 'camera').status).toBe('pending');
  expect(arr(obj(afterAdd.plan).replaced)).toHaveLength(1);
  const archived = obj(obj(arr(obj(afterAdd.plan).replaced)[0]).step);
  expect(archived.does).toBe('Author direction');
  expect(obj(arr(archived.status_history).at(-1)).status).toBe('done');
  expect(arr(obj(arr(afterAdd.reopens)[0]).steps_before)).toContainEqual({ id: 'camera', status: 'done' });

  obj(arr(afterAdd.versions)[0]).at = '2026-11-04T09:11:00Z';
  afterAdd.signoffs = [...arr(afterAdd.signoffs), { stage: 'rig-review', checkpoint: null, by: 'user', at: '2026-11-04T09:11:00Z', verbatim: 'Accept the synthetic rig' }];
  f.save(afterAdd);

  testClock.set('2026-11-04T09:12:00Z');
  seedRetainedDirectionPost(['write', '3', dir, '--file', 'evidence/input.json', '--rig', '1'], testClock.now());
  const unapprovedCtx = { dir, project: f.load(), refusals: [] as import('../src/check.ts').Finding[], warnings: [] as import('../src/check.ts').Finding[] };
  checkDirections(unapprovedCtx, undefined, true);
  expect(unapprovedCtx.refusals.map(r => r.code)).toContain('DIRECTION_CITATION');
  const signed = JSON.parse(signoffCommand(['post-interview', dir, '--by', 'user', '--steps', 'camera,timing', '--verbatim-file', join(dir, 'approval.txt'), '--json']).stdout) as JsonObject;
  expect(obj(signed.step_hashes).camera).toBe(stepHash(step(f.load(), 'camera')));
  expect(obj(signed.step_hashes).camera).not.toBe(stepHash(take1Camera));
  const approvedCtx = { dir, project: f.load(), refusals: [] as import('../src/check.ts').Finding[], warnings: [] as import('../src/check.ts').Finding[] };
  checkDirections(approvedCtx);
  expect(approvedCtx.refusals).toEqual([]);
  expect(obj(obj(arr(obj(f.load().plan).replaced)[0]).step).does).toBe('Author direction');
});

test('replacement hash resolution preserves latest-covering approval and reopen equality', () => {
  const dir = draft(); write(dir, 'add', 'camera', fields);
  const project = read(dir);
  const previous = structuredClone(step(project, 'camera'));
  step(project, 'camera').bar = 'The revised bar.';
  const entry = retained(previous);
  const signature = { stage: 'post-interview', checkpoint: null, at: '2026-11-19T00:00:00Z', by: 'user', verbatim: 'Approve.', steps: ['camera'], step_hashes: { camera: stepHash(previous) } };
  project.signoffs = [signature, { ...signature, at: '2026-11-20T00:00:00Z', step_hashes: { camera: stepHash(step(project, 'camera')) } }];
  let findings: import('../src/check.ts').Finding[] = [];
  checkReplacedSignoffs(project, [entry], findings);
  expect(findings).toEqual([]);
  project.signoffs = [{ ...signature, step_hashes: { camera: '0'.repeat(64) } }];
  checkReplacedSignoffs(project, [entry], findings);
  expect(findings.map(f => f.code)).toEqual(['PLAN_REPLACED_SIGNOFF']);
  // #981: a live signature resolves to its retained definition; no amendment is needed to replan.
  project.signoffs = [signature];
  findings = [];
  checkReplacedSignoffs(project, [entry], findings);
  expect(findings).toEqual([]);
  project.reopens = [{ stage: 'post-interview', from_stage: 'post', at: signature.at, by: 'user', verbatim: 'Reopen.', steps_before: [],
    source: 'owner chat, relayed', said_at: signature.at, relayed_by: 'synthetic-relay' }];
  findings = [];
  checkReplacedSignoffs(project, [entry], findings);
  expect(findings).toEqual([]);
  obj(arr(project.signoffs)[0]).steps = null;
  obj(arr(project.signoffs)[0]).step_hashes = {};
  checkReplacedSignoffs(project, [entry], findings);
  expect(findings).toEqual([]);
});
