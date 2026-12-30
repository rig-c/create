import { expect, test } from 'bun:test';
import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { sha256 } from '../src/current.ts';
import { CURRENT_DIRECTION_PATH } from '../src/current-direction.ts';
import { directionCommand } from '../src/direction-writers.ts';
import { CURRENT_SCENE_PATH } from '../src/scene.ts';
import { sceneCommand } from '../src/scene-writers.ts';
import { arr, obj } from './fixtures.ts';
import { treeDigest } from './helpers.ts';
import { manualScene, manualIntent, optionPath, words, fixture } from './composition-writer-fixture.ts';

test('composition writer quotes exact recorded chat and retains manual and prior generated inputs across a re-pick', () => {
  const f = fixture();
  const before = treeDigest(join(f.dir, 'specs/direction'));
  const project = readFileSync(join(f.dir, 'project.json'));
  expect(f.seal().exit).toBe(0);
  expect(readFileSync(join(f.dir, 'project.json'))).toEqual(project);
  const firstScene = String(f.source().path);
  const firstBytes = readFileSync(join(f.dir, firstScene));
  const direction = f.read(CURRENT_DIRECTION_PATH);
  expect(direction.take).toEqual({ duration: 4, loop: true });
  expect(direction.citations).toEqual({ composition: { guide: 'post_composition', asks: ['post_composition'], quote: words } });
  expect(f.source().sha256).toBe(sha256(firstBytes));
  const sealed = treeDigest(join(f.dir, 'specs/direction'));
  for (const [path, hash] of before) expect(sealed.get(path)).toBe(hash);
  expect(f.seal().exit).toBe(0);
  expect(treeDigest(join(f.dir, 'specs/direction'))).toEqual(sealed);

  f.repick('alternative', 'Use the moved take.\n');
  const repicked = f.next().moves;
  expect(repicked.some(move => move.command?.includes('--from-composition'))).toBe(false);
  expect(repicked).toContainEqual(expect.objectContaining({
    command: expect.stringContaining(`--compose-scene ${manualScene}`),
    act: expect.stringContaining('DIRECTION_COMPOSE_CHOICE_MISMATCH'),
  }));
  expect(repicked.find(move => move.field === CURRENT_SCENE_PATH)?.act).toContain(`Retain ${firstScene}`);
  // The direct writer works after re-pick even in a project that also keeps its manual intent.
  expect(f.seal().exit).toBe(0);
  const secondScene = String(f.source().path);
  expect(secondScene).not.toBe(firstScene);
  expect(readFileSync(join(f.dir, firstScene))).toEqual(firstBytes);
  expect(obj(arr(f.read(secondScene).characters)[0]).offset).toEqual([4, 0]);
  expect(obj(obj(f.read(CURRENT_DIRECTION_PATH).citations).composition).quote).toBe('Use the moved take.\n');
  for (const [path, hash] of before) expect(treeDigest(join(f.dir, 'specs/direction')).get(path)).toBe(hash);
});

test('next keeps a separate stage-compose move for a hand-written scene citing a registered relay', () => {
  const f = fixture();
  expect(obj(f.answer.choice).registered_at).toBeDefined();
  const intent = f.read(manualIntent);
  intent.citations = { composition: { guide: 'post_composition', asks: ['post_composition'], quote: words } };
  f.put(manualIntent, intent);
  expect(sceneCommand(['write', f.dir, '--compose-scene', manualScene], f.now).exit).toBe(0);
  expect(directionCommand(['write', f.dir, '--file', manualIntent], f.now).exit).toBe(0);
  rmSync(join(f.dir, 'derived/compose-character'), { recursive: true });
  const move = f.next().moves.find(entry => entry.field === 'current.direction');
  expect(move?.command, JSON.stringify(move)).toStartWith('rig-create scene stage-compose ');
  expect(move?.command).not.toContain('rig-parts compose');
});

test('next folds staging into compose for a scene derived from a registered relay', () => {
  const f = fixture();
  expect(obj(f.answer.choice).registered_at).toBeDefined();
  expect(f.seal().exit).toBe(0);
  const move = f.next().moves.find(entry => entry.field === 'current.direction');
  expect(move?.command, JSON.stringify(move)).toContain('rig-create scene stage-compose ');
  expect(move?.command).toContain(' && rig-parts compose ');
});

test('next withholds automatic authoring for a hand-edited scene resealed after deriving the pick', () => {
  const f = fixture();
  expect(f.seal().exit).toBe(0);
  const generated = String(f.source().path);
  const original = readFileSync(join(f.dir, generated));
  const edited = f.read(generated);
  obj(obj(edited.animations).idle).duration = 3;
  f.put(manualScene, edited);
  expect(sceneCommand(['write', f.dir, '--compose-scene', manualScene], f.now).exit).toBe(0);
  expect(() => directionCommand(['write', f.dir, '--file', manualIntent], f.now))
    .toThrow(expect.objectContaining({ code: 'DIRECTION_COMPOSE_DURATION' }));
  // Follow CHECKS.md: align the scene with the pick and reseal before refreshing direction.
  obj(obj(edited.animations).idle).duration = 4;
  obj(arr(edited.plates)[0]).provenance = 'generated';
  f.put(manualScene, edited);
  expect(sceneCommand(['write', f.dir, '--compose-scene', manualScene], f.now).exit).toBe(0);
  rmSync(join(f.dir, manualIntent));
  const before = treeDigest(f.dir);

  const next = f.next();
  expect(next.moves.some(move => move.command?.includes('--from-composition'))).toBe(false);
  const manual = next.moves.find(move => move.field === CURRENT_DIRECTION_PATH);
  expect(manual?.command).toContain(`--file ${manualIntent}`);
  for (const part of ['DIRECTION_CURRENT_SPEC_INVALID', 'reseal', '--compose-scene', 'rig-create record direction']) {
    expect(manual?.act).toContain(part);
  }
  expect(treeDigest(f.dir)).toEqual(before);
  expect(readFileSync(join(f.dir, generated))).toEqual(original);
});

test('next offers manual resealing for a divergent staged scene even without an intent or seal', () => {
  const f = fixture();
  rmSync(join(f.dir, manualIntent));
  const before = treeDigest(f.dir);
  const moves = f.next().moves;
  expect(moves.some(move => move.command?.includes('--from-composition'))).toBe(false);
  expect(moves).toContainEqual(expect.objectContaining({
    command: expect.stringContaining(`--compose-scene ${manualScene}`),
    act: expect.stringContaining(manualIntent),
  }));
  expect(treeDigest(f.dir)).toEqual(before);
});

for (const clip of [false, true]) {
  test(`next preserves the generated ${clip ? 'clipped' : 'unclipped'} variant when the direction seal is invalid or missing`, () => {
    const f = fixture();
    expect(f.seal(...(clip ? ['--canvas-clip'] : [])).exit).toBe(0);
    const expectReseal = () => {
      const before = treeDigest(f.dir);
      const move = f.next().moves.find(entry => entry.command?.includes('--from-composition'));
      expect(move?.command).toEndWith(clip ? '--from-composition --canvas-clip' : '--from-composition');
      expect(treeDigest(f.dir)).toEqual(before);
    };
    const invalid = f.read(CURRENT_DIRECTION_PATH);
    obj(invalid.take).duration = 3;
    f.put(CURRENT_DIRECTION_PATH, invalid);
    expectReseal();
    rmSync(join(f.dir, CURRENT_DIRECTION_PATH));
    expectReseal();
  });
}

test('composition writer refuses a changed option binding before changing any project bytes', () => {
  const f = fixture();
  expect(f.seal().exit).toBe(0);
  const set = f.read(optionPath);
  set.id = 'changed-after-pick';
  f.put(optionPath, set);
  const before = treeDigest(f.dir);
  expect(f.seal).toThrow(expect.objectContaining({ code: 'SCENE_CHOICE_MISSING' }));
  expect(treeDigest(f.dir)).toEqual(before);
});

test('composition writer requires attributed owner words and refuses a collision at an immutable generated path', () => {
  const f = fixture();
  const chat = f.answer.owner_words!;
  delete f.answer.owner_words;
  f.put('project.json', f.project);
  let before = treeDigest(f.dir);
  expect(f.seal).toThrow(expect.objectContaining({ code: 'OWNER_CHAT_INVALID' }));
  expect(treeDigest(f.dir)).toEqual(before);
  f.answer.owner_words = chat;
  f.put('project.json', f.project);
  expect(f.seal().exit).toBe(0);
  const path = String(f.source().path);
  f.put(path, { ...f.read(path), camera: 'occupied by the operator' });
  before = treeDigest(f.dir);
  expect(f.seal).toThrow(expect.objectContaining({ code: 'DIRECTION_SOURCE_CHANGED' }));
  expect(treeDigest(f.dir)).toEqual(before);
});

test('composition writer rechecks the frozen option set immediately before publication', () => {
  const f = fixture();
  const before = treeDigest(join(f.dir, 'specs/direction'));
  expect(() => sceneCommand(['write', '--from-composition', f.dir], f.now, {
    beforeCommit() { f.put(optionPath, { ...f.read(optionPath), id: 'changed-while-writing' }); },
  })).toThrow(expect.objectContaining({ code: 'DIRECTION_SOURCE_CHANGED' }));
  expect(treeDigest(join(f.dir, 'specs/direction'))).toEqual(before);
});

test('composition writer keeps a keyed scene at its original path and hash', () => {
  const f = fixture();
  const keyedPath = 'specs/direction/keyed-camera.json';
  const source = f.read(manualScene);
  source.camera = { backdrop: 'backdrop', tracks: { idle: [{ t: 0, pan: [0, 0], zoom: 1 }] } };
  const hash = f.put(keyedPath, source);
  f.repick('keep', words, set => {
    const keep = obj(arr(obj(arr(set.asks)[0]).options)[0]);
    obj(obj(keep.fragment).compose).camera_scene = { path: keyedPath, sha256: hash };
  });
  expect(f.seal().exit).toBe(0);
  expect(f.source()).toEqual({ path: keyedPath, sha256: hash });
  expect(sha256(readFileSync(join(f.dir, keyedPath)))).toBe(hash);
  const before = treeDigest(join(f.dir, 'specs/direction'));
  expect(() => f.seal('--canvas-clip')).toThrow(expect.objectContaining({ code: 'SCENE_CAMERA_CHOICE_MISMATCH' }));
  expect(treeDigest(join(f.dir, 'specs/direction'))).toEqual(before);
  rmSync(join(f.dir, manualIntent));
  rmSync(join(f.dir, CURRENT_DIRECTION_PATH));
  expect(f.next().moves.find(move => move.command?.includes('--from-composition'))?.command).toEndWith('--from-composition');
});

test('hand-written scene and intent still seal with the historical rendered choice citation', () => {
  const f = fixture(undefined, true);
  const scene = readFileSync(join(f.dir, manualScene));
  const intent = readFileSync(join(f.dir, manualIntent));
  expect(sceneCommand(['write', f.dir, '--compose-scene', manualScene], f.now).exit).toBe(0);
  expect(directionCommand(['write', f.dir, '--file', manualIntent], f.now).exit).toBe(0);
  expect(obj(obj(f.read(CURRENT_DIRECTION_PATH).citations).composition).quote).toBe(f.answer.verbatim!);
  expect(readFileSync(join(f.dir, manualScene))).toEqual(scene);
  expect(readFileSync(join(f.dir, manualIntent))).toEqual(intent);
  const edited = f.read(manualIntent);
  obj(obj(edited.citations).composition).quote = words.trim();
  f.put(manualIntent, edited);
  const sealed = readFileSync(join(f.dir, CURRENT_DIRECTION_PATH));
  expect(() => directionCommand(['write', f.dir, '--file', manualIntent], f.now))
    .toThrow(expect.objectContaining({ code: 'DIRECTION_COMPOSE_CITATION' }));
  expect(readFileSync(join(f.dir, CURRENT_DIRECTION_PATH))).toEqual(sealed);
});

test.each(['relayed_by', 'owner_words'])('#1696 whitespace-only %s cannot authorize a scene write', field => {
  const f = fixture();
  f.answer[field] = '  ';
  f.put('project.json', f.project);
  const before = treeDigest(f.dir);
  expect(f.seal).toThrow(expect.objectContaining({ code: 'OWNER_CHAT_INVALID' }));
  expect(treeDigest(f.dir)).toEqual(before);
});
