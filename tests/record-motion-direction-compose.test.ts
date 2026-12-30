import { afterEach, expect, test } from 'bun:test';
import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { EXAMPLE_ANCHOR } from '../scripts/example-time.ts';
import { COMPOSE_CHECK_PATH, COMPOSE_RUN_PATH, CURRENT_DIRECTION_PATH } from '../src/current-direction.ts';
import { CURRENT_MOTION_FRAMES, outputSetHash, sha256, treeFiles } from '../src/current.ts';
import { directionCommand } from '../src/direction-writers.ts';
import { LOOP_SEAM_REPORT_SINCE } from '../src/motion-loop-seam.ts';
import { nextProject } from '../src/next.ts';
import { CURRENT_SCENE_PATH } from '../src/scene.ts';
import { sceneCommand } from '../src/scene-writers.ts';
import type { JsonObject } from '../src/templates.ts';
import { testClock } from './clock.ts';
import { composeFixture } from './direction-compose-fixture.ts';
import { fixture } from './fixtures.ts';
import {
  motionRoot, motionPng, directionFrom, partsScene, intentPath, write,
  raw, json, binding, recordMotion, recordDirection, check,
  currentRig, render, historicalComposeFixture, stagedDirection, seamSpec, seamBudget,
} from './record-motion-direction-fixture.ts';

afterEach(() => testClock.reset());

test('direction write seals current scene and record direction binds the historical compose receipts', () => {
  const f = historicalComposeFixture();
  currentRig(f);
  render(f.dir, false);
  recordMotion(f.dir);
  stagedDirection(f);
  const before = f.load();
  const baseline = check(f.dir).refusals;
  write(f.dir, '.gitignore', '/outputs/\n');
  const result = recordDirection(f.dir);
  expect(result.stderr?.split('\n')[0]).toBe('gitignore: /outputs/ -> /outputs/* !/outputs/parts/');
  expect(raw(f.dir, '.gitignore').toString()).toBe('/outputs/*\n!/outputs/parts/\n');
  const node = JSON.parse(result.stdout) as JsonObject;
  expect(node.built_with).toEqual({});
  expect(node.motion_seams_required).toBeUndefined();
  expect(node.run).toEqual(binding(f.dir, `outputs/direction/${COMPOSE_RUN_PATH}`));
  expect(node.report).toEqual(binding(f.dir, `outputs/direction/${COMPOSE_CHECK_PATH}`));
  expect(node.built_from).toContainEqual(binding(f.dir, CURRENT_SCENE_PATH));
  expect(node.built_from).toContainEqual(binding(f.dir, CURRENT_DIRECTION_PATH));
  expect(node.built_from).toContainEqual(binding(f.dir, CURRENT_MOTION_FRAMES));
  expect(node.built_from).toContainEqual({ path: motionRoot, sha256: outputSetHash(treeFiles(f.dir, motionRoot)) });
  expect(node.built_from).toContainEqual(binding(f.dir, 'outputs/rig/rig.json'));
  expect(f.load().versions).toEqual(before.versions);
  expect(check(f.dir).refusals).toEqual(baseline);
  const warnings = check(f.dir).warnings.map(f => f.code);
  expect(warnings).toContain('DIRECTION_MOTION_SEAMS_MISSING');
  expect(warnings).not.toContain('OUTPUT_STALE');
});

test('record direction attributes the Parts version from the compose receipt', () => {
  const f = historicalComposeFixture();
  currentRig(f);
  render(f.dir, false);
  recordMotion(f.dir);
  stagedDirection(f, '7.4.2');
  const runPath = `${directionFrom}/${COMPOSE_RUN_PATH}`;
  const run = raw(f.dir, runPath);
  const result = recordDirection(f.dir);
  expect(result.exit).toBe(0);
  const node = (f.load().current as JsonObject).direction as JsonObject;
  expect(node.built_with).toEqual({ '@rig-c/parts': '7.4.2' });
  expect(node.motion_seams_required).toBeUndefined();
  expect(node.run).toEqual({ path: `outputs/direction/${COMPOSE_RUN_PATH}`, sha256: sha256(run) });
  expect(raw(f.dir, `outputs/direction/${COMPOSE_RUN_PATH}`)).toEqual(run);
});

test('current direction records a 12-second wind take from the 4-second timing choice', () => {
  const f = historicalComposeFixture(undefined, false, true);
  currentRig({ ...f, model: { ...f.model, animations: [{ name: 'idle', duration: 4 }] } });
  render(f.dir, false);
  recordMotion(f.dir);
  stagedDirection(f);
  const projectBefore = raw(f.dir, 'project.json');
  const reportPath = `${directionFrom}/scene.json`;
  const reportBefore = raw(f.dir, reportPath);
  const report = json(f.dir, reportPath);
  delete report.repeats;
  write(f.dir, reportPath, report);
  expect(() => recordDirection(f.dir)).toThrow(expect.objectContaining({
    code: 'DIRECTION_COMPOSE_CHOICE_MISMATCH',
    message: expect.stringContaining('repeats'),
  }));
  expect(raw(f.dir, 'project.json')).toEqual(projectBefore);
  writeFileSync(join(f.dir, reportPath), reportBefore);
  expect(recordDirection(f.dir).exit).toBe(0);
  expect(json(f.dir, CURRENT_DIRECTION_PATH).take).toEqual({ duration: 12, loop: true });
});

test('#1073 direction refuses missing staged evidence and dates the check of a recorded take', () => {
  const f = historicalComposeFixture();
  currentRig(f);
  render(f.dir, false);
  recordMotion(f.dir);
  stagedDirection(f);
  const original = raw(f.dir, 'project.json');
  write(f.dir, seamSpec, seamBudget);
  expect(() => recordDirection(f.dir)).toThrow(expect.objectContaining({ code: 'DIRECTION_LOOP_SEAM_MISSING' }));
  expect(raw(f.dir, 'project.json')).toEqual(original);
  expect(existsSync(join(f.dir, directionFrom))).toBe(true);

  rmSync(join(f.dir, seamSpec));
  expect(recordDirection(f.dir).exit).toBe(0);
  write(f.dir, seamSpec, seamBudget);
  const project = f.load();
  const direction = (project.current as JsonObject).direction as JsonObject;
  const since = Date.parse(LOOP_SEAM_REPORT_SINCE);
  direction.at = new Date(since - 1).toISOString();
  f.save(project);
  expect(check(f.dir).warnings.map(f => f.code)).toContain('DIRECTION_LOOP_SEAM_MISSING');
  direction.at = new Date(since).toISOString();
  f.save(project);
  expect(check(f.dir).refusals.map(f => f.code)).toContain('DIRECTION_LOOP_SEAM_MISSING');
});

test('a changed motion PNG with identical frames.json refuses new authoring and stales recorded direction', () => {
  const f = historicalComposeFixture();
  currentRig(f);
  render(f.dir, false);
  recordMotion(f.dir);
  stagedDirection(f);
  const frames = raw(f.dir, CURRENT_MOTION_FRAMES);
  const project = raw(f.dir, 'project.json');
  const scene = raw(f.dir, CURRENT_SCENE_PATH);
  const original = raw(f.dir, motionPng);
  const changed = Buffer.from(original);
  changed[0] = changed[0]! ^ 1;
  writeFileSync(join(f.dir, motionPng), changed);
  expect(() => sceneCommand(['write', f.dir, '--compose-scene', partsScene], testClock.now()))
    .toThrow(expect.objectContaining({ code: 'SCENE_CURRENT_MOTION_REQUIRED' }));
  expect(() => recordDirection(f.dir)).toThrow(expect.objectContaining({ code: 'SCENE_CURRENT_MOTION_REQUIRED' }));
  expect(raw(f.dir, CURRENT_SCENE_PATH)).toEqual(scene);
  expect(raw(f.dir, 'project.json')).toEqual(project);
  expect(existsSync(join(f.dir, directionFrom))).toBe(true);
  writeFileSync(join(f.dir, motionPng), original);
  expect(recordDirection(f.dir).exit).toBe(0);
  writeFileSync(join(f.dir, motionPng), changed);
  expect(raw(f.dir, CURRENT_MOTION_FRAMES)).toEqual(frames);
  expect(check(f.dir).warnings).toContainEqual(expect.objectContaining({ code: 'OUTPUT_STALE', path: 'current.direction' }));
});

test('direction record refuses a staged rig copy even if its producer receipt agrees with the copy', () => {
  const f = historicalComposeFixture();
  currentRig(f);
  render(f.dir, false);
  recordMotion(f.dir);
  stagedDirection(f);
  const path = `${directionFrom}/${COMPOSE_RUN_PATH}`;
  const run = json(f.dir, path);
  const character = (run.characters as JsonObject[])[0]!;
  const rig = (character.files as JsonObject[]).find(file => file.path === 'rig/rig.json')!;
  write(f.dir, 'derived/compose-input/rig/rig.json', '{}');
  rig.sha256 = binding(f.dir, 'derived/compose-input/rig/rig.json').sha256;
  write(f.dir, path, run);
  const original = raw(f.dir, 'project.json');
  expect(() => recordDirection(f.dir)).toThrow(expect.objectContaining({ code: 'DIRECTION_COMPOSE_RUN_RIG' }));
  expect(raw(f.dir, 'project.json')).toEqual(original);
  expect(existsSync(join(f.dir, directionFrom))).toBe(true);
  expect(existsSync(join(f.dir, 'outputs/direction'))).toBe(false);
});

test('next offers scene preparation for missing current direction before compose and without a numbered post', () => {
  const dir = fixture(project => {
    project.stage = 'post';
    project.advances = (project.advances as JsonObject[]).filter(move => !['direction-review', 'accepted'].includes(String(move.stage)));
    project.signoffs = (project.signoffs as JsonObject[]).filter(signoff => signoff.stage !== 'direction-review');
  }, 'example-numbered/example-project.json');
  const f = { dir, model: { stage: { x: -64, y: 0, width: 128, height: 128 }, animations: [{ name: 'idle' }] },
    load: () => json(dir, 'project.json'), save: (value: JsonObject) => write(dir, 'project.json', value) };
  currentRig(f);
  render(dir, false);
  const now = EXAMPLE_ANCHOR + 60 * 60_000;
  expect(nextProject(dir, now).moves).toContainEqual(expect.objectContaining({ field: 'current.motion' }));
  recordMotion(dir);
  const directionMove = expect.objectContaining({ field: CURRENT_SCENE_PATH, awaits: CURRENT_SCENE_PATH,
    command: `rig-create scene write ${dir} --compose-scene specs/direction/compose-scene.json` });
  expect(nextProject(dir, now).moves).toContainEqual(directionMove);
  write(dir, CURRENT_DIRECTION_PATH, {});
  write(dir, `${directionFrom}/${COMPOSE_RUN_PATH}`, {});
  write(dir, `${directionFrom}/${COMPOSE_CHECK_PATH}`, {});
  const withPost = f.load();
  const versions = (withPost.versions as JsonObject[]).filter(version => version.kind !== 'post');
  f.save({ ...withPost, versions });
  const danglingPost = nextProject(dir, now);
  expect(danglingPost.refusals.map(({ code, field }) => ({ code, field }))).toEqual([
    { code: 'DIRECTION_CONTRACT_INVALID', field: 'direction_contract.grandfathered_posts' },
  ]);
  expect(danglingPost.moves).toEqual([]);

  f.save({ ...withPost, versions, direction_contract: { ...withPost.direction_contract as JsonObject, grandfathered_posts: [] } });
  const withoutPost = nextProject(dir, now);
  expect(withoutPost.refusals).toEqual([]);
  expect(withoutPost.moves).toContainEqual(directionMove);
  expect(withoutPost.moves.some(move => move.command?.startsWith('rig-create advance direction-review '))).toBe(false);
  f.save(withPost);
  const next = nextProject(dir, now);
  expect(next.moves).toContainEqual(directionMove);
  expect(next.moves.some(move => move.command?.includes('record motion'))).toBe(false);
});

test('#1062 direction@4 accepts unsigned post steps, still requires unique camera and timing steps, and binds live post-interview signoffs when present', () => {
  const f = composeFixture();
  currentRig(f);
  render(f.dir, false);
  recordMotion(f.dir);
  const files = ['check/check.json', 'rig/rig.json', 'rig/motion.json', 'rig/images/body.png'];
  const stage = 'derived/compose-input';
  for (const path of files) {
    const current = `outputs/rig/${path.replace(/^rig\//, '')}`;
    mkdirSync(dirname(join(f.dir, stage, path)), { recursive: true });
    cpSync(join(f.dir, current), join(f.dir, stage, path));
  }
  write(f.dir, `${stage}/parts.json`, '{}');
  const scene = structuredClone(f.scene);
  (scene.characters as JsonObject[])[0]!.build = '../../derived/compose-input';
  for (const plate of scene.plates as JsonObject[]) plate.image = `../../${String(plate.image)}`;
  write(f.dir, partsScene, scene);
  sceneCommand(['write', f.dir, '--compose-scene', partsScene], testClock.now());
  write(f.dir, intentPath, { take: f.doc.take!, citations: f.doc.citations! });

  const withSignoffs = f.load();
  const unsigned = structuredClone(withSignoffs);
  unsigned.signoffs = (unsigned.signoffs as JsonObject[]).filter(s => s.stage !== 'post-interview');
  f.save(unsigned);
  expect(directionCommand(['write', f.dir, '--file', intentPath], testClock.now()).exit).toBe(0);

  const missingCamera = structuredClone(unsigned);
  (missingCamera.plan as JsonObject).steps = ((missingCamera.plan as JsonObject).steps as JsonObject[])
    .filter(step => step.id !== 'camera');
  f.save(missingCamera);
  expect(() => directionCommand(['write', f.dir, '--file', intentPath], testClock.now()))
    .toThrow(expect.objectContaining({ code: 'DIRECTION_CITATION', message: expect.stringContaining('plan.steps[camera]') }));

  const staleSigned = structuredClone(withSignoffs);
  (((staleSigned.plan as JsonObject).steps as JsonObject[]).find(step => step.id === 'camera')!).does = 'Changed after post-interview signoff';
  f.save(staleSigned);
  expect(() => directionCommand(['write', f.dir, '--file', intentPath], testClock.now()))
    .toThrow(expect.objectContaining({ code: 'DIRECTION_CITATION', message: expect.stringContaining('plan.steps[camera]') }));
});
