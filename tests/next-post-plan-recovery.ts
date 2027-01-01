import { expect } from 'bun:test';
import { chmodSync, cpSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { interviewAnswerCommand, interviewOptionsCommand } from '../src/choice-writers.ts';
import { optionContext } from '../src/choices.ts';
import { CURRENT_DIRECTION_PATH } from '../src/current-direction.ts';
import { sha256 } from '../src/current.ts';
import { directionCommand } from '../src/direction-writers.ts';
import { inputCommand } from '../src/inputs.ts';
import { nextProject } from '../src/next.ts';
import { planCommand } from '../src/plan-writers.ts';
import { advanceCommand, stepStatusCommand } from '../src/progress-writers.ts';
import { recordCommand } from '../src/record.ts';
import { sceneCommand } from '../src/scene-writers.ts';
import { signoffCommand } from '../src/signoff.ts';
import { stepStatusEntry } from '../src/stage-progress.ts';
import type { JsonObject } from '../src/templates.ts';
import { arr, obj, step } from './fixtures.ts';
import { gitEnv, ownerChatArgs, run, tempDir, treeDigest } from './helpers.ts';
import { copyPostProject, rewindExample } from './next-post-plan-fixture.ts';

export function restoreCompositionPlan() {
  const dir = copyPostProject();
  const recordPath = join(dir, 'project.json');
  const read = (): JsonObject => JSON.parse(readFileSync(recordPath, 'utf8')) as JsonObject;
  const project = read();
  const questions = arr(obj(obj(project.interview).post).items).map(obj);
  expect(questions.map(question => question.id)).toEqual(['post_composition']);
  const composition = questions[0]!;
  const words = String(obj(composition.guide).owner_words);
  composition.guide = null;
  let now = rewindExample(project, 'motion');
  const interview = obj(project.interview);
  interview.step_plans = arr(interview.step_plans).filter(row => obj(row).step !== 'direction');
  const background = 'inputs/background.png';
  project.inputs = arr(project.inputs).filter(input => obj(input).path !== background);
  delete obj(project.current).motion;
  delete obj(project.current).direction;
  const plan = obj(project.plan);
  plan.steps = arr(plan.steps).filter(step => obj(step).phase === 'rig');
  const motion = step(project, 'motion');
  if (motion.status_history !== undefined) {
    const start = obj(arr(motion.status_history)[0]);
    expect(start).toMatchObject({ from_status: 'pending', status: 'in-progress' });
    motion.status_history = [start];
  }
  if (motion.status_history === undefined) {
    // Exercise the retained explicit completion gate on the otherwise compact fixture.
    Object.assign(motion, { does: 'Render the motion.', produces: 'Verified motion frames.', status: 'pending' });
    motion.status_history = [stepStatusEntry(motion, 'in-progress', 'agent', now - 1)];
  }
  motion.status = 'in-progress';
  writeFileSync(recordPath, JSON.stringify(project));
  unlinkSync(join(dir, 'specs/direction/scene.json'));
  unlinkSync(join(dir, 'specs/direction/direction.json'));

  // Exercise the general publication gate on an independent project with no planned Motion row.
  const publicationDir = join(tempDir(), 'project');
  cpSync(dir, publicationDir, { recursive: true });
  const publicationPath = join(publicationDir, 'project.json');
  const publication = structuredClone(project);
  const publicationPlan = obj(publication.plan);
  publicationPlan.steps = arr(publicationPlan.steps).filter(row => obj(row).id !== 'motion');
  writeFileSync(publicationPath, JSON.stringify(publication));
  const beforeMotion = readFileSync(publicationPath);
  expect(() => advanceCommand(['direction', publicationDir], now)).toThrow(expect.objectContaining({
    code: 'JOB_PUBLICATION_INVALID', message: expect.stringContaining('current.motion'),
  }));
  expect(readFileSync(publicationPath)).toEqual(beforeMotion);

  // Record real motion evidence before completing the planned row, then exercise its durable gate.
  renameSync(join(dir, 'outputs/motion'), join(dir, 'outputs/motion.next'));
  expect(recordCommand(['motion', dir, '--from', 'outputs/motion.next'], now++).exit).toBe(0);
  expect(stepStatusCommand(['motion', 'done', dir, '--by', 'agent'], now++).exit).toBe(0);
  const contactPath = join(dir, 'outputs/motion/idle@1fps/contact.png');
  const contact = readFileSync(contactPath);
  writeFileSync(contactPath, Buffer.concat([contact, Buffer.from('\n')]));
  const beforePlannedAdvance = readFileSync(recordPath);
  expect(() => advanceCommand(['direction', dir], now)).toThrow(expect.objectContaining({
    code: 'PLANNED_MOTION_RENDER_MISSING', message: expect.stringContaining('plan.steps[motion]'),
  }));
  expect(readFileSync(recordPath)).toEqual(beforePlannedAdvance);
  writeFileSync(contactPath, contact);

  expect(advanceCommand(['direction', dir], now++).exit).toBe(0);
  writeFileSync(join(dir, 'plans/recovered-direction.md'), 'Keep the camera fixed and loop for four seconds.\n');
  expect(planCommand(['propose', 'direction', dir, '--file', 'plans/recovered-direction.md', '--by', 'agent'], now++).exit).toBe(0);
  expect(inputCommand(['add', background, dir, '--origin', 'Synthetic backdrop from Parts assemble.'], now++).exit).toBe(0);

  const path = 'evidence/interview/post_composition.json';
  const set = JSON.parse(readFileSync(join(dir, path), 'utf8')) as JsonObject;
  set.drafted_at = new Date(now).toISOString();
  set.context = optionContext(read(), 'post-interview', now, dir);
  const bytes = JSON.stringify(set);
  writeFileSync(join(dir, path), bytes);
  interviewOptionsCommand(['post_composition', dir, '--file', path], now++);
  const wordsFile = join(dir, 'words.txt');
  writeFileSync(wordsFile, words);
  interviewAnswerCommand(['post_composition', dir, '--set', path, '--sha256', sha256(bytes), '--pick', 'post_composition=keep',
    '--by', 'owner', ...ownerChatArgs(wordsFile, new Date(now).toISOString())], now++);

  const commands = () => nextProject(dir, now).moves.flatMap(move => move.command ? [move.command] : []);
  const addedRows = () => commands().filter(command => command.startsWith('rig-create plan add '));
  const addComposition = ['add', 'composition', dir, '--by', 'agent'];
  expect(addedRows()).toEqual([`rig-create plan ${addComposition.join(' ')}`]);
  expect(nextProject(dir, now)).toMatchObject({ effective_stage: 'direction', refusals: [] });

  expect(sceneCommand(['write', dir, '--compose-scene', 'specs/direction/compose-scene.json'], now++).exit).toBe(0);
  const directionArgs = ['write', dir, '--file', 'specs/direction/intent.json'];
  const before = readFileSync(recordPath);
  const blockedCommands = commands();
  expect(() => directionCommand(directionArgs, now)).toThrow(expect.objectContaining({
    code: 'DIRECTION_CITATION',
    message: expect.stringMatching(/plan\.steps\[composition\]: missing post plan step composition; run rig-create next in the project/),
  }));
  expect(readFileSync(recordPath)).toEqual(before);
  expect(blockedCommands.some(command => command.startsWith('rig-create direction write '))).toBe(false);

  const planArgs = (id: string, order: number): string[] =>
    ['add', id, dir, '--by', 'agent', '--phase', 'post', '--order', String(order),
      '--does', 'Prepare the synthetic take.', '--produces', 'A looping take.',
      '--rests-on', 'post_composition', '--bar', 'Match the selected choice.'];
  expect(planCommand(planArgs('composition-alias', 7), now++).exit).toBe(0);
  expect(addedRows()).toEqual([`rig-create plan ${addComposition.join(' ')}`]);
  expect(() => directionCommand(directionArgs, now)).toThrow(expect.objectContaining({
    code: 'DIRECTION_CITATION', message: expect.stringContaining('plan.steps[composition]'),
  }));
  expect(planCommand(addComposition, now++).exit).toBe(0);

  expect(addedRows()).toEqual([]);
  expect(commands().some(command => command.startsWith('rig-create direction write '))).toBe(true);
  expect(directionCommand(directionArgs, now++).exit).toBe(0);
  const direction = JSON.parse(readFileSync(join(dir, CURRENT_DIRECTION_PATH), 'utf8')) as JsonObject;
  expect(Object.keys(obj(direction.citations))).toEqual(['composition']);
  expect(direction.take).toEqual({ duration: 4, loop: true });
}

export function retainSignedPostApproval() {
  const dir = copyPostProject();
  const read = (path: string): JsonObject => JSON.parse(readFileSync(join(dir, path), 'utf8')) as JsonObject;
  let now = Date.parse(String(obj(arr(read('project.json').advances).at(-1)).at)) + 120_000;
  const words = join(dir, 'words.txt');
  writeFileSync(words, 'Use the selected direction choices.\n');
  expect(signoffCommand(['post-interview', dir, '--by', 'owner', ...ownerChatArgs(words, new Date(now).toISOString())], now++).exit).toBe(0);
  const project = read('project.json');
  expect(arr(project.signoffs).at(-1)).toMatchObject({ stage: 'post-interview', steps: ['composition'],
    answer_hashes: expect.objectContaining({ post_composition: expect.any(String) }) });
  const options = read('evidence/interview/post_composition.json');
  options.id = 'revised-composition-wording';
  options.drafted_at = new Date(now).toISOString();
  options.context = optionContext(project, 'post-interview', now, dir);
  const keep = arr(obj(arr(options.asks)[0]).options).map(obj).find(option => option.id === 'keep')!;
  keep.label = 'Keep the fixed four-second take';
  const path = 'evidence/interview/revised-composition-wording.json';
  const bytes = JSON.stringify(options);
  writeFileSync(join(dir, path), bytes);
  interviewOptionsCommand(['post_composition', dir, '--file', path], now++);
  writeFileSync(words, 'Keep the fixed four-second take.\n');
  const answer = JSON.parse(interviewAnswerCommand(['post_composition', dir, '--set', path, '--sha256', sha256(bytes),
    '--pick', 'post_composition=keep', '--by', 'owner', ...ownerChatArgs(words, new Date(now).toISOString())], now++));
  expect(sceneCommand(['write', dir, '--compose-scene', 'specs/direction/compose-scene.json'], now++).exit).toBe(0);
  const intent = read('specs/direction/intent.json');
  obj(obj(intent.citations).composition).quote = answer.verbatim;
  writeFileSync(join(dir, 'specs/direction/intent-revised.json'), JSON.stringify(intent));
  const direction = () => directionCommand(['write', dir, '--file', 'specs/direction/intent-revised.json'], now++);
  expect(direction).toThrow(expect.objectContaining({ code: 'DIRECTION_PLAN_ANSWER_SUPERSEDED' }));
  const compositionStep = step(project, 'composition');
  expect(planCommand(['replace', 'composition', dir, '--by', 'agent', '--phase', 'post', '--order', String(compositionStep.order),
    '--does', 'Prepare the reconfirmed four-second take.', '--produces', String(compositionStep.produces),
    '--rests-on', 'post_composition,reference', '--bar', String(compositionStep.bar)], now++).exit).toBe(0);
  expect(direction().exit).toBe(0);
  const repaired = read('project.json');
  expect(arr(obj(repaired.plan).replaced)).toContainEqual(expect.objectContaining({ step: compositionStep, action: 'removed' }));
  expect(repaired.signoffs).toEqual(project.signoffs!);
  expect(nextProject(dir, now).refusals).toEqual([]);
}

export function refuseUneditedRevision() {
  const dir = copyPostProject();
  const read = (path: string): JsonObject => JSON.parse(readFileSync(join(dir, path), 'utf8')) as JsonObject;
  const project = read('project.json');
  rewindExample(project);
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
  expect(offered).toBe(`rig-create plan revise composition ${dir} --by agent --reason '<why this step fits the recorded answer>'`);

  // Pasting the offered command directly in a shell refuses before touching project.json.
  const bin = tempDir();
  const shim = join(bin, 'rig-create');
  writeFileSync(shim, '#!/bin/sh\nexec "$RIG_TEST_BUN" "$RIG_TEST_CLI" "$RIG_TEST_NOW" "$@"\n');
  chmodSync(shim, 0o700);
  const before = treeDigest(dir);
  const pasted = run(['/bin/sh', '-c', offered], dir, {
    ...gitEnv(),
    PATH: `${bin}:${process.env.PATH ?? ''}`,
    RIG_TEST_BUN: process.execPath,
    RIG_TEST_CLI: join(import.meta.dir, 'cli-at.ts'),
    RIG_TEST_NOW: new Date(now + 1_000).toISOString(),
  });
  expect(pasted.code).toBe(2);
  expect(pasted.stderr).toContain('PLAN_OPTION_INVALID:');
  expect(treeDigest(dir)).toEqual(before);
  expect(step(read('project.json'), 'composition')).toEqual(superseded);
}
