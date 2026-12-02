import { expect, test } from 'bun:test';
import { cpSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { COMPOSE_RUN_PATH, CURRENT_DIRECTION_PATH, prepareCurrentDirection, readDirectionOutput } from '../src/current-direction.ts';
import { outputSetHash, sha256, treeFiles } from '../src/current.ts';
import { objects } from '../src/direction.ts';
import { CURRENT_SCENE_PATH } from '../src/scene.ts';
import type { JsonObject } from '../src/templates.ts';
import { tempDir } from './helpers.ts';

const at = Date.parse('2026-12-01T00:00:00Z');
const output = 'outputs/direction';
const composition = { guide: 'post_composition', asks: ['post_composition'], quote: 'Place the backdrop behind the actor.' };

function fixture() {
  const dir = join(tempDir(), 'project');
  cpSync(join(import.meta.dir, 'fixtures/correction-current-direction'), dir, { recursive: true });
  const read = (path: string): JsonObject => JSON.parse(readFileSync(join(dir, path), 'utf8')) as JsonObject;
  const put = (path: string, value: JsonObject) => {
    const bytes = `${JSON.stringify(value, null, 2)}\n`;
    writeFileSync(join(dir, path), bytes);
    return sha256(bytes);
  };
  const project = read('project.json');
  const validateOutput = () => readDirectionOutput(dir, project, output, CURRENT_DIRECTION_PATH,
    new Map(treeFiles(dir, output).map(({ path, sha256 }) => [path, sha256])), new Map(), at);
  return { dir, read, put, project, validateOutput };
}

function compositionOnly({ declaredDuration, keyed = false, modelDuration = 4, sceneDuration = 4, trackEnd }: {
  declaredDuration?: number; keyed?: boolean; modelDuration?: number; sceneDuration?: number; trackEnd?: number;
} = {}) {
  const f = fixture();
  const post = (f.project.interview as JsonObject).post as JsonObject;
  const item = objects(post.items).find(item => item.id === 'post_composition')!;
  post.items = [item];
  f.project.plan = { steps: [{ id: 'composition', phase: 'post', rests_on: ['post_composition'] }] };
  const answer = item.guide as JsonObject;
  const value = (answer.value as JsonObject).compose as JsonObject;
  if (declaredDuration !== undefined) value.idle = { duration: declaredDuration };
  if (trackEnd !== undefined) value.idle_tracks = [{ bone: 'backdrop', property: 'translate', keys: [{ t: 0, v: [0, 0] }, { t: trackEnd, v: [0, 0] }] }];

  const scene = f.read(CURRENT_SCENE_PATH);
  const source = scene.compose as JsonObject;
  const scenePath = String(source.path);
  const partsScene = f.read(scenePath);
  const idle = (partsScene.animations as JsonObject).idle as JsonObject;
  idle.duration = sceneDuration;
  idle.tracks = value.idle_tracks!;
  if (keyed) partsScene.camera = { backdrop: 'backdrop', tracks: { idle: [{ t: 0, pan: [0, 0], zoom: 1 }] } };
  source.sha256 = f.put(scenePath, partsScene);
  if (keyed) value.camera_scene = { ...source };
  const model = (scene.rig as JsonObject).model as JsonObject;
  const modelPath = String(model.path);
  const modelDoc = f.read(modelPath);
  objects(modelDoc.animations)[0]!.duration = modelDuration;
  model.sha256 = f.put(modelPath, modelDoc);
  f.put(CURRENT_SCENE_PATH, scene);

  const bound = (answer.choice as JsonObject).set as JsonObject;
  const path = String(bound.path);
  const set = f.read(path);
  const option = objects(objects(set.asks)[0]!.options).find(option => option.id === 'keep')!;
  option.fragment = { compose: value };
  bound.sha256 = f.put(path, set);

  const motion = { spec: 'rigc-motion/1', animations: { idle: { duration: 4, loop: true, tracks: [] } } };
  const motionPath = 'outputs/rig/motion.json';
  const motionSha = f.put(motionPath, motion);
  f.put('derived/compose-input/rig/motion.json', motion);
  const current = f.project.current as JsonObject;
  const rig = current.rig as JsonObject;
  const rigFiles = treeFiles(f.dir, 'outputs/rig');
  rig.files = rigFiles;
  rig.files_sha256 = outputSetHash(rigFiles);
  const currentMotion = current.motion as JsonObject;
  objects(currentMotion.built_from).find(binding => binding.path === model.path)!.sha256 = model.sha256!;
  const runPath = `${output}/${COMPOSE_RUN_PATH}`;
  const run = f.read(runPath);
  run.scene = source;
  objects(objects(run.characters)[0]!.files).find(file => file.path === 'rig/motion.json')!.sha256 = motionSha;
  f.put(runPath, run);

  const reportPath = `${output}/scene.json`;
  const report = f.read(reportPath);
  report.idle_duration = 4;
  objects(report.characters)[0]!.idle_duration = 4;
  f.put(reportPath, report);
  return { ...f, reportPath, report };
}

const intent = { take: { duration: 4, loop: true }, citations: { composition } };

test('current direction seals and validates compose output with only the composition choice and work row', () => {
  const f = compositionOnly();
  const sealed = prepareCurrentDirection(f.dir, f.project, intent, new Map(), at);
  expect(sealed.citations).toEqual({ composition });
  f.put(CURRENT_DIRECTION_PATH, sealed);
  expect(f.validateOutput().takeDuration).toBe(4);

  objects(f.report.characters)[0]!.idle_duration = 2;
  f.put(f.reportPath, f.report);
  expect(f.validateOutput).toThrow(expect.objectContaining({ code: 'DIRECTION_COMPOSE_DURATION' }));
});

test('current direction names the missing composition citation before reading scene inputs', () => {
  expect(() => prepareCurrentDirection('', {}, { ...intent, citations: {} }, new Map(), at)).toThrow(expect.objectContaining({
    code: 'DIRECTION_COMPOSE_CITATION', path: 'direction.citations.composition',
  }));
});

test('current direction refuses a citation when no composition pick has been recorded', () => {
  const f = compositionOnly();
  const post = (f.project.interview as JsonObject).post as JsonObject;
  objects(post.items).find(item => item.id === 'post_composition')!.guide = null;
  expect(() => prepareCurrentDirection(f.dir, f.project, intent, new Map(), at)).toThrow(expect.objectContaining({
    code: 'DIRECTION_COMPOSE_CITATION', path: 'direction.citations.post_composition',
  }));
});

test('current direction requires the exact composition post plan row', () => {
  const f = compositionOnly();
  (f.project.plan as JsonObject).steps = [{ id: 'composition-alias', phase: 'post', rests_on: ['post_composition'] }];
  expect(() => prepareCurrentDirection(f.dir, f.project, intent, new Map(), at)).toThrow(expect.objectContaining({
    code: 'DIRECTION_CITATION', path: 'plan.steps[composition]', message: expect.stringContaining('run rig-create next'),
  }));
});

test('a fixed composition without a declared duration binds the recorded model clock', () => {
  const f = compositionOnly({ sceneDuration: 8 });
  expect(() => prepareCurrentDirection(f.dir, f.project, { ...intent, take: { duration: 8, loop: true } }, new Map(), at))
    .toThrow(expect.objectContaining({ code: 'DIRECTION_COMPOSE_DURATION', path: 'direction.take.duration' }));
});

test('a keyed composition uses the exact bound scene clock', () => {
  const f = compositionOnly({ keyed: true, modelDuration: 2 });
  expect(prepareCurrentDirection(f.dir, f.project, intent, new Map(), at).take).toEqual(intent.take);
});

test.each([{ declaredDuration: 4 }, { trackEnd: 4 }])('a fixed composition prefers its declared duration %j', duration => {
  const f = compositionOnly({ ...duration, modelDuration: 2 });
  expect(prepareCurrentDirection(f.dir, f.project, intent, new Map(), at).take).toEqual(intent.take);
});

test('retained current direction with three citations still reads the historical timing answer and producer output', () => {
  const f = fixture();
  expect(f.validateOutput().takeDuration).toBe(4);
  const post = (f.project.interview as JsonObject).post as JsonObject;
  const timing = objects(post.items).find(item => item.id === 'post_timing')!.guide as JsonObject;
  timing.value = { seconds: 2, loop: true };
  expect(f.validateOutput).toThrow(expect.objectContaining({ code: 'DIRECTION_COMPOSE_DURATION' }));
});
