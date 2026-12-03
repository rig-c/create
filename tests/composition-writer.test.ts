import { expect, test } from 'bun:test';
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { checkProject } from '../src/check.ts';
import { interviewAnswerCommand, interviewOptionsCommand } from '../src/choice-writers.ts';
import { optionContext } from '../src/choices.ts';
import { sha256 } from '../src/current.ts';
import { CURRENT_DIRECTION_PATH } from '../src/current-direction.ts';
import { directionCommand } from '../src/direction-writers.ts';
import { planCommand } from '../src/plan-writers.ts';
import { CURRENT_SCENE_PATH } from '../src/scene.ts';
import { sceneCommand } from '../src/scene-writers.ts';
import type { JsonObject } from '../src/templates.ts';
import { arr, obj, step } from './fixtures.ts';
import { ownerChatArgs, run, tempDir, treeDigest } from './helpers.ts';

const manualScene = 'specs/direction/compose-scene.json';
const manualIntent = 'specs/direction/intent.json';
const optionPath = 'evidence/interview/post_composition.json';
const words = '  이번에는 중앙으로 해 주세요.\nUse the centered take.\n';
const example = resolve(import.meta.dir, '../templates/example-current');
const atCli = join(import.meta.dir, 'cli-at.ts');

function fixture() {
  const dir = join(tempDir(), 'project with spaces');
  cpSync(example, dir, { recursive: true });
  const read = (path: string): JsonObject => JSON.parse(readFileSync(join(dir, path), 'utf8'));
  const put = (path: string, doc: JsonObject) => {
    const bytes = `${JSON.stringify(doc, null, 2)}\n`;
    writeFileSync(join(dir, path), bytes);
    return sha256(bytes);
  };
  const project = read('project.json');
  project.stage = 'direction';
  project.advances = arr(project.advances).slice(0, -1);
  project.signoffs = arr(project.signoffs).filter(signoff => obj(signoff).stage !== 'direction-review');
  delete obj(project.current).direction;
  const comp = step(project, 'composition');
  comp.status = 'in-progress';
  comp.status_history = arr(comp.status_history).slice(0, 1);
  const item = obj(arr(obj(obj(project.interview).post).items)[0]);
  const answer = obj(item.guide);
  answer.owner_words = words;
  expect(answer.verbatim).not.toBe(words);
  put('project.json', project);
  for (const path of [CURRENT_SCENE_PATH, CURRENT_DIRECTION_PATH, 'outputs/direction']) rmSync(join(dir, path), { recursive: true });

  const now = Date.parse(String(comp.at ?? answer.at)) + 300_000;
  const cli = (...args: string[]) => run([process.execPath, atCli, new Date(now).toISOString(), ...args], dir, {});
  const seal = (...args: string[]) => sceneCommand(['write', dir, '--from-composition', ...args], now);
  const source = () => obj(read(CURRENT_SCENE_PATH).compose);
  function repick(pick: string, chat: string, edit?: (set: JsonObject) => void) {
    const set = read(optionPath);
    set.id = 'direction-repick';
    set.drafted_at = new Date(now - 60_000).toISOString();
    set.context = optionContext(read('project.json'), 'post-interview', now - 60_000, dir);
    edit?.(set);
    const path = 'evidence/interview/repick.json';
    const hash = put(path, set);
    interviewOptionsCommand(['post_composition', dir, '--file', path], now - 50_000);
    const chatFile = join(dir, 'scratch/pick.txt');
    mkdirSync(join(dir, 'scratch'), { recursive: true });
    writeFileSync(chatFile, chat);
    interviewAnswerCommand(['post_composition', dir, '--set', path, '--sha256', hash,
      '--pick', `post_composition=${pick}`, '--by', 'owner', ...ownerChatArgs(chatFile, new Date(now - 40_000).toISOString())], now - 40_000);
    const prior = step(read('project.json'), 'composition');
    planCommand(['replace', 'composition', dir, '--by', 'agent', '--phase', 'post', '--order', String(prior.order),
      '--does', 'Compose the selected take.', '--produces', 'A looping take.', '--rests-on', 'post_composition',
      '--bar', 'Match the recorded composition.'], now - 30_000);
    return path;
  }
  return { dir, read, put, project, answer, item, now, cli, seal, source, repick };
}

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
  // The direct writer works after re-pick even in a project that also keeps its manual intent.
  expect(f.seal().exit).toBe(0);
  const secondScene = String(f.source().path);
  expect(secondScene).not.toBe(firstScene);
  expect(readFileSync(join(f.dir, firstScene))).toEqual(firstBytes);
  expect(obj(arr(f.read(secondScene).characters)[0]).offset).toEqual([4, 0]);
  expect(obj(obj(f.read(CURRENT_DIRECTION_PATH).citations).composition).quote).toBe('Use the moved take.\n');
  for (const [path, hash] of before) expect(treeDigest(join(f.dir, 'specs/direction')).get(path)).toBe(hash);
});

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
});

test('hand-written scene and intent still seal with the historical rendered choice citation', () => {
  const f = fixture();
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

test('public next commands seal the pick, stage and compose with Parts, then record direction', () => {
  const f = fixture();
  for (const path of [manualScene, manualIntent]) rmSync(join(f.dir, path));
  const bin = join(f.dir, 'scratch/bin');
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, 'rig-create'), '#!/bin/sh\nexec "$CREATE_TEST_BUN" "$CREATE_TEST_CLI" "$CREATE_TEST_AT" "$@"\n', { mode: 0o700 });
  const env = {
    CREATE_TEST_BUN: process.execPath, CREATE_TEST_CLI: atCli, CREATE_TEST_AT: new Date(f.now).toISOString(),
    TMPDIR: tmpdir(), PATH: `${bin}:${resolve(import.meta.dir, '../node_modules/.bin')}:${process.env.PATH ?? ''}`,
  };
  const next = () => {
    const result = f.cli('next', f.dir, '--json');
    expect({ exit: result.code, stderr: result.stderr }).toEqual({ exit: 0, stderr: '' });
    return (JSON.parse(result.stdout) as { moves: { command: string | null; runnable_command?: string }[] }).moves;
  };
  const execute = (fragment: string) => {
    const move = next().find(entry => entry.command?.includes(fragment));
    expect(move).toBeDefined();
    const result = run(['sh', '-c', move!.runnable_command ?? move!.command!], f.dir, env);
    expect({ exit: result.code, diagnostic: result.code === 0 ? '' : result.stdout + result.stderr }).toEqual({ exit: 0, diagnostic: '' });
  };
  execute('--from-composition');
  expect(next().some(move => move.command?.includes('scene stage-compose') && move.command.includes(' && rig-parts compose '))).toBe(true);
  // An occupied staging slot from an older pick is never the current record move.
  const staged = join(f.dir, 'outputs/direction.next');
  cpSync(join(example, 'outputs/direction'), staged, { recursive: true });
  const stale = treeDigest(staged);
  expect(next().some(move => move.command?.includes('rig-create record direction '))).toBe(false);
  expect(treeDigest(staged)).toEqual(stale);
  rmSync(staged, { recursive: true });
  execute('rig-parts compose ');
  execute('rig-create record direction ');
  const project = f.read('project.json');
  expect(obj(project.current).direction).toBeDefined();
  expect(checkProject(f.dir, project, { now: f.now }).refusals).toEqual([]);
}, 60_000);
