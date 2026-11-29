import { expect, test } from 'bun:test';
import { chmodSync, cpSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { interviewAnswerCommand, interviewOptionsCommand } from '../src/choice-writers.ts';
import { optionContext } from '../src/choices.ts';
import { sha256 } from '../src/current.ts';
import { directionCommand } from '../src/direction-writers.ts';
import { nextProject } from '../src/next.ts';
import { planCommand } from '../src/plan-writers.ts';
import { advanceCommand } from '../src/progress-writers.ts';
import { recordCommand } from '../src/record.ts';
import { sceneCommand } from '../src/scene-writers.ts';
import type { JsonObject } from '../src/templates.ts';
import { arr, obj, step } from './fixtures.ts';
import { clockedCli, gitEnv, ownerChatArgs, run, tempDir, treeDigest } from './helpers.ts';
import { testClock } from './clock.ts';

test('#1131 next restores the post plan after a direct advance and direction write explains the same recovery', () => {
  const dir = join(tempDir(), 'project');
  cpSync(join(import.meta.dir, '../templates/example-current'), dir, { recursive: true });
  const recordPath = join(dir, 'project.json');
  const read = (): JsonObject => JSON.parse(readFileSync(recordPath, 'utf8')) as JsonObject;
  const project = read();
  const questions = arr(obj(obj(project.interview).post).items).map(obj);
  const picks = questions.map(item => ({ id: String(item.id), words: String(obj(item.guide).verbatim) }));
  for (const item of questions) item.guide = null;
  project.stage = 'post-interview';
  project.advances = arr(project.advances).slice(0, 7);
  project.signoffs = arr(project.signoffs).slice(0, 5);
  delete obj(project.current).motion;
  delete obj(project.current).direction;
  const plan = obj(project.plan);
  plan.steps = arr(plan.steps).filter(step => obj(step).phase === 'rig');
  writeFileSync(recordPath, JSON.stringify(project));
  unlinkSync(join(dir, 'specs/direction/scene.json'));
  unlinkSync(join(dir, 'specs/direction/direction.json'));

  let now = Date.parse(String(obj(arr(project.advances).at(-1)).at)) + 120_000;
  writeFileSync(join(dir, 'plans/direction.md'), 'Keep the camera fixed and loop for four seconds.\n');
  expect(planCommand(['propose', 'direction', dir, '--file', 'plans/direction.md', '--by', 'agent'], now++).exit).toBe(0);
  for (const { id, words } of picks) {
    const path = `evidence/interview/${id}.json`;
    const set = JSON.parse(readFileSync(join(dir, path), 'utf8')) as JsonObject;
    set.drafted_at = new Date(now).toISOString();
    set.context = optionContext(read(), 'post-interview', now, dir);
    const bytes = JSON.stringify(set);
    writeFileSync(join(dir, path), bytes);
    interviewOptionsCommand([id, dir, '--file', path], now++);
    const wordsFile = join(dir, 'words.txt');
    writeFileSync(wordsFile, words);
    interviewAnswerCommand([id, dir, '--set', path, '--sha256', sha256(bytes), '--pick', `${id}=keep`,
      '--by', 'owner', ...ownerChatArgs(wordsFile, new Date(now).toISOString())], now++);
  }

  const commands = () => nextProject(dir, now).moves.flatMap(move => move.command ? [move.command] : []);
  const addedRows = () => commands().filter(command => command.startsWith('rig-create plan add '));
  expect(addedRows()).toHaveLength(3);
  expect(advanceCommand(['post', dir], now++).exit).toBe(0);
  expect(nextProject(dir, now)).toMatchObject({ effective_stage: 'post', refusals: [] });
  const postRows = addedRows();

  // Reuse the example's producer bytes to exercise the real motion and scene writers.
  renameSync(join(dir, 'outputs/motion'), join(dir, 'outputs/motion.next'));
  expect(recordCommand(['motion', dir, '--from', 'outputs/motion.next'], now++).exit).toBe(0);
  expect(sceneCommand(['write', dir, '--compose-scene', 'specs/direction/compose-scene.json'], now++).exit).toBe(0);
  const directionArgs = ['write', dir, '--file', 'specs/direction/intent.json'];
  const before = readFileSync(recordPath);
  const blockedCommands = commands();
  expect(() => directionCommand(directionArgs, now)).toThrow(expect.objectContaining({
    code: 'DIRECTION_CITATION',
    message: expect.stringContaining('plan.steps[camera]'),
  }));
  expect(readFileSync(recordPath)).toEqual(before);

  const rows = [['camera', 'camera_depth'], ['timing', 'post_timing'], ['composition', 'post_composition']];
  expect(postRows).toHaveLength(rows.length);
  expect(blockedCommands.some(command => command.startsWith('rig-create direction write '))).toBe(false);
  expect(() => directionCommand(directionArgs, now)).toThrow(expect.objectContaining({
    code: 'DIRECTION_CITATION',
    message: expect.stringContaining('missing post plan steps camera, timing, composition'),
  }));
  expect(() => directionCommand(directionArgs, now)).toThrow(expect.objectContaining({
    code: 'DIRECTION_CITATION',
    message: expect.stringContaining('run rig-create next in the project'),
  }));

  const planArgs = (id: string, guide: string, order: number): string[] =>
    ['add', id, dir, '--by', 'agent', '--phase', 'post', '--order', String(order),
      '--does', 'Prepare the synthetic take.', '--produces', 'A looping take.',
      '--rests-on', guide, '--bar', 'Match the selected choice.', '--checkpoint-proposed', 'false'];
  expect(planCommand(planArgs('camera-alias', 'camera_depth', 7), now++).exit).toBe(0);
  for (const [index, [id, guide]] of rows.entries()) {
    const command = addedRows().find(row => row.startsWith(`rig-create plan add ${id} `));
    expect(command).toContain(`--phase post --order ${index + 8} `);
    expect(command).toContain(`--rests-on ${guide} `);
    expect(planCommand(planArgs(id!, guide!, index + 8), now++).exit).toBe(0);
  }

  expect(addedRows()).toEqual([]);
  expect(commands().some(command => command.startsWith('rig-create direction write '))).toBe(true);
  expect(directionCommand(directionArgs, now++).exit).toBe(0);
});

test('an optional post approval retains its signed answer and plan after a repick and replacement', () => {
  const dir = join(tempDir(), 'project');
  cpSync(join(import.meta.dir, '../templates/example-current'), dir, { recursive: true });
  const read = (path: string): JsonObject => JSON.parse(readFileSync(join(dir, path), 'utf8')) as JsonObject;
  const project = read('project.json');
  let now = Date.parse(String(obj(arr(project.advances).at(-1)).at)) + 120_000;
  const options = read('evidence/interview/camera_depth.json');
  options.id = 'revised-camera-depth';
  options.drafted_at = new Date(now).toISOString();
  options.context = optionContext(project, 'post-interview', now, dir);
  const path = 'evidence/interview/revised-camera-depth.json';
  const bytes = JSON.stringify(options);
  writeFileSync(join(dir, path), bytes);
  interviewOptionsCommand(['camera_depth', dir, '--file', path], now++);
  const words = join(dir, 'words.txt');
  writeFileSync(words, 'Use the alternative camera depth.\n');
  const answer = JSON.parse(interviewAnswerCommand(['camera_depth', dir, '--set', path, '--sha256', sha256(bytes),
    '--pick', 'camera_depth=alternative', '--by', 'owner', ...ownerChatArgs(words, new Date(now).toISOString())], now++));
  expect(sceneCommand(['write', dir, '--compose-scene', 'specs/direction/compose-scene.json'], now++).exit).toBe(0);
  const intent = read('specs/direction/intent.json');
  obj(obj(intent.citations).camera).quote = answer.verbatim;
  writeFileSync(join(dir, 'specs/direction/intent-revised.json'), JSON.stringify(intent));
  const direction = () => directionCommand(['write', dir, '--file', 'specs/direction/intent-revised.json'], now++);
  expect(direction).toThrow(expect.objectContaining({ code: 'DIRECTION_PLAN_ANSWER_SUPERSEDED' }));
  const camera = step(project, 'camera');
  expect(planCommand(['replace', 'camera', dir, '--by', 'agent', '--phase', 'post', '--order', String(camera.order),
    '--does', 'Prepare the alternative camera depth.', '--produces', String(camera.produces),
    '--rests-on', 'camera_depth,reference', '--bar', String(camera.bar), '--checkpoint-proposed', 'false'], now++).exit).toBe(0);
  expect(direction().exit).toBe(0);
  const repaired = read('project.json');
  expect(arr(obj(repaired.plan).replaced)).toContainEqual(expect.objectContaining({ step: camera, action: 'removed' }));
  expect(repaired.signoffs).toEqual(project.signoffs!);
  expect(nextProject(dir, now).refusals).toEqual([]);
});

test('#1189 repicking post_composition omits superseded row text and refuses an unedited shell paste', () => {
  const dir = join(tempDir(), 'project');
  cpSync(join(import.meta.dir, '../templates/example-current'), dir, { recursive: true });
  const read = (path: string): JsonObject => JSON.parse(readFileSync(join(dir, path), 'utf8')) as JsonObject;
  const project = read('project.json');
  project.stage = 'post';
  project.advances = arr(project.advances).slice(0, 8);
  project.signoffs = arr(project.signoffs).filter(raw => obj(raw).stage !== 'direction-review');
  delete obj(project.current).direction;
  writeFileSync(join(dir, 'project.json'), `${JSON.stringify(project, null, 2)}\n`);
  unlinkSync(join(dir, 'specs/direction/scene.json'));

  const superseded = step(read('project.json'), 'composition');
  let now = Date.parse(String(obj(arr(project.advances).at(-1)).at)) + 120_000;
  const options = read('evidence/interview/post_composition.json');
  options.id = 'revised-composition';
  options.drafted_at = new Date(now).toISOString();
  options.context = optionContext(read('project.json'), 'post-interview', now, dir);
  const optionPath = 'evidence/interview/revised-composition.json';
  const bytes = JSON.stringify(options);
  writeFileSync(join(dir, optionPath), bytes);
  interviewOptionsCommand(['post_composition', dir, '--file', optionPath], now++);
  const words = join(dir, 'words.txt');
  writeFileSync(words, 'Use the wider zoomed synthetic composition.\n');
  interviewAnswerCommand(['post_composition', dir, '--set', optionPath, '--sha256', sha256(bytes),
    '--pick', 'post_composition=alternative', '--by', 'owner', ...ownerChatArgs(words, new Date(now).toISOString())], now++);

  const report = nextProject(dir, now);
  const move = report.moves.find(entry => entry.field === 'plan.steps[composition]');
  expect(move?.command).toBeDefined();
  const offered = move!.command!;
  expect(offered).toContain('--rests-on post_composition');
  expect(offered).not.toContain(String(superseded.does));
  expect(offered).not.toContain(String(superseded.produces));
  expect(offered).not.toContain(String(superseded.bar));

  // Pasting the offered command directly in a shell refuses before touching project.json.
  testClock.set(now + 1_000);
  const bin = tempDir();
  const shim = join(bin, 'rig-create');
  writeFileSync(shim, '#!/bin/sh\nexec "$RIG_TEST_BUN" "$RIG_TEST_CLI" "$RIG_TEST_NOW" "$@"\n');
  chmodSync(shim, 0o700);
  const [cliPath, cliNow] = clockedCli();
  const before = treeDigest(dir);
  const pasted = run(['/bin/sh', '-c', offered], dir, {
    ...gitEnv(),
    PATH: `${bin}:${process.env.PATH ?? ''}`,
    RIG_TEST_BUN: process.execPath,
    RIG_TEST_CLI: cliPath!,
    RIG_TEST_NOW: cliNow!,
  });
  expect(pasted.code).toBe(2);
  expect(pasted.stderr).toContain('PLAN_OPTION_INVALID:');
  expect(treeDigest(dir)).toEqual(before);
  expect(step(read('project.json'), 'composition')).toEqual(superseded);
});
