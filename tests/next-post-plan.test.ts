import { expect, test } from 'bun:test';
import { chmodSync, cpSync, mkdirSync, readFileSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { resolveCandidateSet } from '../src/candidate.ts';
import { interviewAnswerCommand, interviewOptionsCommand } from '../src/choice-writers.ts';
import { optionContext } from '../src/choices.ts';
import { sha256 } from '../src/current.ts';
import { directionCommand } from '../src/direction-writers.ts';
import { inputCommand } from '../src/inputs.ts';
import { formatNext, nextCommand, nextProject, type NextMove } from '../src/next.ts';
import { planCommand } from '../src/plan-writers.ts';
import { advanceCommand, stepStatusCommand } from '../src/progress-writers.ts';
import { recordCommand } from '../src/record.ts';
import { sceneCommand } from '../src/scene-writers.ts';
import { CURRENT_SCENE_PATH } from '../src/scene.ts';
import { CURRENT_DIRECTION_PATH } from '../src/current-direction.ts';
import type { JsonObject } from '../src/templates.ts';
import { arr, copyLegacyCurrentExample, obj, step } from './fixtures.ts';
import { gitEnv, ownerChatArgs, run, tempDir, treeDigest } from './helpers.ts';
import { signoffCommand } from '../src/signoff.ts';
import { PROJECT_STAGE_ORDER } from '../src/stages.ts';
import { stepStatusEntry } from '../src/stage-progress.ts';

function expectedCompose(dir: string, scene: string): string {
  const from = 'outputs/direction.next';
  const request = `${from}.motion-seams-request.json`;
  const json = '{"spec":"rig-parts-motion-seams-request/1","animation":"idle","fps":1}';
  return `(cd ${dir} && printf '%s\\n' '${json}' > ${request} && rig-parts compose --scene ${scene} --out ${from} --loop-seam-bar 8,0 --loop-seam-cap 12 --motion-seams ${request}`
    + ` && (status=0; receipt=$(rig-parts compose --verify-motion-seams ${from} --motion-seams ${request} || { status=$?; printf .; exit "$status"; }; printf .) || status=$?; `
    + `receipt=\${receipt%.}; printf '%s' "$receipt"; `
    + `if [ "$status" -eq 1 ] && [ -n "$receipt" ] && [ "$receipt." = "$(printf '%s' "$receipt" | LC_ALL=C grep -E '^bound motion seams: SKIP — (NO_DECLARED_PAIRS|INCOMPLETE), [0-9]+ verified frame[(]s[)]; binding SHA-256 [a-f0-9]{64}$'; printf .)" ]; then exit 0; fi; exit "$status"))`;
}

function rewindExample(project: JsonObject, stage: 'motion' | 'direction' = 'direction'): number {
  const advances = arr(project.advances).map(obj);
  const arrival = advances.findIndex(move => move.order === PROJECT_STAGE_ORDER && move.stage === stage);
  if (arrival < 0) throw new Error(`worked example has no canonical ${stage} arrival`);
  project.stage = stage;
  project.advances = advances.slice(0, arrival + 1);
  project.signoffs = arr(project.signoffs).filter(raw => obj(raw).stage !== 'direction-review');
  return Date.parse(String(advances[arrival]!.at)) + 120_000;
}

test('#1131 next restores the composition plan after advancing to direction and direction write explains the same recovery', () => {
  const dir = join(tempDir(), 'project');
  cpSync(join(import.meta.dir, '../templates/example-current'), dir, { recursive: true });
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
});

test('an optional post approval retains its signed answer and plan after a repick and replacement', () => {
  const dir = join(tempDir(), 'project');
  cpSync(join(import.meta.dir, '../templates/example-current'), dir, { recursive: true });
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
});

test('#1189 repicking post_composition omits superseded row text and refuses an unedited shell paste', () => {
  const dir = join(tempDir(), 'project');
  cpSync(join(import.meta.dir, '../templates/example-current'), dir, { recursive: true });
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
});

test.each([['unrecorded', false], ['recorded', true]] as const)('#1229 next repairs a tiled take with %s direction and #1233 derives length from composition', (_label, recorded) => {
  const dir = join(tempDir(), 'project');
  cpSync(join(import.meta.dir, '../templates/example-current'), dir, { recursive: true });
  const read = (path: string): JsonObject => JSON.parse(readFileSync(join(dir, path), 'utf8')) as JsonObject;
  const put = (path: string, value: JsonObject) => writeFileSync(join(dir, path), JSON.stringify(value));
  const project = read('project.json');
  rewindExample(project);
  if (!recorded) delete obj(project.current).direction;
  put('project.json', project);
  let now = Date.parse(String(obj(arr(project.advances).at(-1)).at)) + 120_000;

  const options = read('evidence/interview/post_composition.json');
  options.id = 'tiled-composition';
  options.drafted_at = new Date(now).toISOString();
  options.context = optionContext(project, 'post-interview', now, dir);
  const keep = arr(obj(arr(options.asks)[0]).options).map(obj).find(option => option.id === 'keep')!;
  keep.label = 'Use the 12-second tiled take';
  keep.reason = 'The tiled take lasts 12 seconds.';
  const compose = obj(obj(keep.fragment).compose);
  obj(compose.character).idle_repeats = 3;
  compose.repeats = { idle: 3 };
  compose.idle = { duration: 12 };
  const path = 'evidence/interview/tiled-composition.json';
  const bytes = JSON.stringify(options);
  writeFileSync(join(dir, path), bytes);
  expect(JSON.parse(interviewOptionsCommand(['post_composition', dir, '--file', path], now++)).path).toBe(path);
  const words = join(dir, 'words.txt');
  writeFileSync(words, 'Use the 12-second tiled take.');
  const picked = JSON.parse(interviewAnswerCommand(['post_composition', dir, '--set', path, '--sha256', sha256(bytes),
    '--pick', 'post_composition=keep', '--by', 'owner', ...ownerChatArgs(words, new Date(now).toISOString())], now++));

  const intentPath = 'specs/direction/intent.json';
  const intent = read(intentPath);
  const citation = obj(obj(intent.citations).composition);
  const rewrite = `rig-create direction write ${dir} --file ${intentPath}`;
  const durationHint = `${intentPath} has take.duration 4 s. The current post_composition choice has tiled idle.duration 12 s.`;
  const quoteHint = `Update citations.composition.quote from ${JSON.stringify(citation.quote)} to ${JSON.stringify(picked.verbatim)}.`;
  const immediate = JSON.parse(nextCommand([dir, '--json'], now).stdout);
  const repair = `rig-create plan revise composition ${dir} --by agent --reason '<why this step fits the recorded answer>'`;
  expect(immediate.moves[0]).toMatchObject({ field: 'plan.steps[composition]', command: repair });
  expect(immediate.moves.some((move: { command: string | null }) => move.command === rewrite)).toBe(false);
  expect(immediate.direction_intent_follow_up).toEqual({ command: rewrite, act: expect.stringContaining(durationHint) });
  expect(immediate.direction_intent_follow_up.act).toContain(quoteHint);
  const afterPick = nextCommand([dir], now).stdout;
  expect(afterPick.indexOf(repair)).toBeLessThan(afterPick.indexOf(durationHint));
  expect(afterPick.indexOf(durationHint)).toBeLessThan(afterPick.indexOf(rewrite));

  expect(planCommand(['revise', 'composition', dir, '--by', 'agent', '--reason', 'The step now uses the chosen 12-second take.'], now++).exit).toBe(0);

  const sourcePath = 'specs/direction/compose-scene.json';
  const beforeScene = nextProject(dir, now);
  expect(beforeScene.moves[0]).toMatchObject({ command: `rig-create scene write ${dir} --compose-scene ${sourcePath}` });
  expect(beforeScene.direction_intent_follow_up).toMatchObject({ command: rewrite });
  const scene = read(sourcePath);
  obj(arr(scene.characters)[0]).idle_repeats = 3;
  scene.repeats = { idle: 3 };
  obj(obj(scene.animations).idle).duration = 12;
  put(sourcePath, scene);
  expect(sceneCommand(['write', dir, '--compose-scene', sourcePath], now++).exit).toBe(0);

  const { stdout, exit } = nextCommand([dir], now);
  expect(exit).toBe(0);
  expect(stdout).toContain(`Set take.duration to 12 s in ${intentPath}.`);
  expect(stdout).not.toContain('post_timing');
  expect(stdout).toContain(durationHint);
  expect(stdout).toContain(quoteHint);
  expect(stdout.split(rewrite)).toHaveLength(2);
  expect(nextProject(dir, now).direction_intent_follow_up).toBeUndefined();

  obj(intent.take).duration = 12;
  citation.quote = picked.verbatim;
  put(intentPath, intent);
  const edited = nextProject(dir, now);
  expect(edited.direction_intent_follow_up).toBeUndefined();
  const reseal = edited.moves.find(move => move.command === rewrite);
  expect(reseal?.act).toContain('specs/direction/direction.json has take.duration 4 s. The current post_composition choice has tiled idle.duration 12 s.');
  expect(reseal?.act).toContain(`${intentPath} already matches the chosen duration and composition citation. Reseal`);
  expect(reseal?.act).not.toContain('Set take.duration');
  expect(reseal?.act).not.toContain('Update citations.composition.quote');
  expect(directionCommand(['write', dir, '--file', intentPath], now++).exit).toBe(0);
  const sealedDirection = read(CURRENT_DIRECTION_PATH);
  expect(sealedDirection.take).toEqual({ duration: 12, loop: true });
  expect(sealedDirection.citations).toEqual({ composition: citation });
  const sealed = nextProject(dir, now);
  expect(sealed.direction_intent_follow_up).toBeUndefined();
  expect(sealed.moves.some(move => move.command === rewrite || move.act.includes('tiled idle.duration'))).toBe(false);
  expect(sealed.moves).toContainEqual(expect.objectContaining({
    command: expectedCompose(dir, sourcePath),
  }));
});

test('#1228 DIRECTION_COMPOSE_CHOICE_MISMATCH and next name the accepted post_composition set path and option id', () => {
  const dir = join(tempDir(), 'project');
  cpSync(join(import.meta.dir, '../templates/example-current'), dir, { recursive: true });
  const read = (path: string): JsonObject => JSON.parse(readFileSync(join(dir, path), 'utf8')) as JsonObject;
  const put = (path: string, value: JsonObject) => writeFileSync(join(dir, path), JSON.stringify(value));
  const project = read('project.json');
  rewindExample(project);
  delete obj(project.current).direction;
  put('project.json', project);
  let now = Date.parse(String(obj(arr(project.advances).at(-1)).at)) + 120_000;

  const options = read('evidence/interview/post_composition.json');
  options.id = 're-registered-composition';
  options.drafted_at = new Date(now).toISOString();
  options.context = optionContext(project, 'post-interview', now, dir);
  const alt = arr(obj(arr(options.asks)[0]).options).map(obj).find(option => option.id === 'alternative')!;
  alt.id = 'accepted-shift';
  const compose = obj(obj(alt.fragment).compose);
  compose.idle_tracks = [{ bone: 'backdrop', property: 'translate', keys: [{ t: 0, v: [0, 0] }, { t: 4, v: [0, 0] }] }];
  const setPath = 'evidence/interview/re-registered-composition.json';
  const bytes = JSON.stringify(options);
  writeFileSync(join(dir, setPath), bytes);
  interviewOptionsCommand(['post_composition', dir, '--file', setPath], now++);
  const words = join(dir, 'words.txt');
  writeFileSync(words, 'Use the shifted composition option.');
  const picked = JSON.parse(interviewAnswerCommand(['post_composition', dir, '--set', setPath, '--sha256', sha256(bytes),
    '--pick', 'post_composition=accepted-shift', '--by', 'owner', ...ownerChatArgs(words, new Date(now).toISOString())], now++));

  const previous = step(project, 'composition');
  expect(planCommand(['replace', 'composition', dir, '--by', 'agent', '--phase', 'post', '--order', String(previous.order),
    '--does', 'Use the shifted composition.', '--produces', 'A shifted take.', '--rests-on', 'post_composition',
    '--bar', 'Match the cited composition.'], now++).exit).toBe(0);

  const sourcePath = 'specs/direction/compose-scene.json';
  const intentPath = 'specs/direction/intent.json';
  const intent = read(intentPath);
  obj(obj(intent.citations).composition).quote = picked.verbatim;
  put(intentPath, intent);

  expect(() => directionCommand(['write', dir, '--file', intentPath], now)).toThrow(expect.objectContaining({
    code: 'DIRECTION_COMPOSE_CHOICE_MISMATCH',
    message: expect.stringContaining('accepted-shift'),
  }));
  expect(() => directionCommand(['write', dir, '--file', intentPath], now)).toThrow(expect.objectContaining({
    code: 'DIRECTION_COMPOSE_CHOICE_MISMATCH',
    message: expect.stringContaining(setPath),
  }));

  const mismatchNext = nextProject(dir, now);
  const sceneMove = mismatchNext.moves.find(move => move.command === `rig-create scene write ${dir} --compose-scene ${sourcePath}`);
  expect(sceneMove).toBeDefined();
  expect(sceneMove?.act).toContain('DIRECTION_COMPOSE_CHOICE_MISMATCH');
  expect(sceneMove?.act).toContain('accepted-shift');
  expect(sceneMove?.act).toContain(setPath);

  unlinkSync(join(dir, 'specs/direction/scene.json'));
  const freshSceneNext = nextProject(dir, now);
  const authorMove = freshSceneNext.moves.find(move => move.command === `rig-create scene write ${dir} --compose-scene ${sourcePath}`);
  expect(authorMove?.act).toContain('accepted-shift');
  expect(authorMove?.act).toContain(setPath);
});

test('#1230 next offers explicit composition done only after direction output is recorded', () => {
  const dir = join(tempDir(), 'project');
  cpSync(join(import.meta.dir, '../templates/example-current'), dir, { recursive: true });
  const read = (path: string): JsonObject => JSON.parse(readFileSync(join(dir, path), 'utf8')) as JsonObject;
  const project = read('project.json');
  rewindExample(project);
  delete obj(project.current).direction;
  const postSteps = arr(obj(project.plan).steps).map(obj).filter(entry => entry.phase === 'post');
  expect(postSteps.map(entry => entry.id)).toEqual(['composition']);
  Object.assign(postSteps[0]!, { does: 'Prepare the chosen composition.', produces: 'A looping take.', status: 'pending' });
  delete postSteps[0]!.status_history;
  writeFileSync(join(dir, 'project.json'), `${JSON.stringify(project, null, 2)}\n`);
  renameSync(join(dir, 'outputs/direction'), join(dir, 'outputs/direction.saved'));
  unlinkSync(join(dir, 'specs/direction/scene.json'));
  unlinkSync(join(dir, 'specs/direction/direction.json'));
  let now = Date.parse(String(obj(arr(project.advances).at(-1)).at)) + 120_000;

  expect(stepStatusCommand(['composition', 'in-progress', dir, '--by', 'agent'], now++).exit).toBe(0);
  const doneCommand = `rig-create step-status composition done ${dir} --by agent`;
  const sourcePath = 'specs/direction/compose-scene.json';
  const intentPath = 'specs/direction/intent.json';

  const beforeScene = nextProject(dir, now);
  expect(beforeScene.moves.some(move => move.command === doneCommand)).toBe(false);
  expect(beforeScene.moves).toContainEqual(expect.objectContaining({
    command: `rig-create scene write ${dir} --compose-scene ${sourcePath}`,
  }));

  expect(sceneCommand(['write', dir, '--compose-scene', sourcePath], now++).exit).toBe(0);
  const afterScene = nextProject(dir, now);
  expect(afterScene.moves.some(move => move.command === doneCommand)).toBe(false);
  expect(afterScene.moves).toContainEqual(expect.objectContaining({
    command: `rig-create direction write ${dir} --file ${intentPath}`,
  }));

  expect(directionCommand(['write', dir, '--file', intentPath], now++).exit).toBe(0);
  const afterDirectionSpec = nextProject(dir, now);
  expect(afterDirectionSpec.moves.some(move => move.command === doneCommand)).toBe(false);
  expect(afterDirectionSpec.moves).toContainEqual(expect.objectContaining({
    command: expectedCompose(dir, sourcePath),
  }));

  renameSync(join(dir, 'outputs/direction.saved'), join(dir, 'outputs/direction.next'));
  const afterCompose = nextProject(dir, now);
  expect(afterCompose.moves.some(move => move.command === doneCommand)).toBe(false);
  expect(afterCompose.moves).toContainEqual(expect.objectContaining({
    command: `rig-create record direction ${dir} --from outputs/direction.next --direction specs/direction/direction.json`,
  }));
  expect(() => advanceCommand(['accepted', dir], now)).toThrow(expect.objectContaining({
    code: 'ADVANCE_ACCEPTED_INCOMPLETE', message: expect.stringContaining('current.direction is absent'),
  }));

  expect(recordCommand(['direction', dir, '--from', 'outputs/direction.next', '--direction', 'specs/direction/direction.json'], now++).exit).toBe(0);
  const afterRecorded = nextProject(dir, now);
  expect(afterRecorded.moves.some(move => move.command === doneCommand)).toBe(true);
  expect(stepStatusCommand(['composition', 'done', dir, '--by', 'agent'], now++).exit).toBe(0);
  const completed = step(read('project.json'), 'composition');
  expect(completed.status).toBe('done');
  expect(arr(completed.status_history).map(event => obj(event).status)).toEqual(['in-progress', 'done']);
});

test.each([['post_composition', 'composition'], ['camera_depth', 'camera'], ['post_timing', 'timing']] as const)('#1252 a %s answer newer than the recorded take blocks done and asks for a new take', (ask, stepId) => {
  const dir = join(tempDir(), 'project');
  if (ask === 'post_composition') cpSync(join(import.meta.dir, '../templates/example-current'), dir, { recursive: true });
  else copyLegacyCurrentExample(dir);
  const read = (path: string): JsonObject => JSON.parse(readFileSync(join(dir, path), 'utf8')) as JsonObject;
  const project = read('project.json');
  if (ask === 'post_composition') {
    rewindExample(project);
    Object.assign(step(project, 'composition'), { does: 'Prepare the chosen composition.', produces: 'A looping take.' });
  } else {
    // Keep the original three-answer plan and take at the recorded historical post boundary.
    const advances = arr(project.advances).map(obj);
    const arrival = advances.findIndex(move => move.order === 'split' && move.stage === 'post');
    expect(arrival).toBeGreaterThanOrEqual(0);
    project.stage = 'post';
    project.advances = advances.slice(0, arrival + 1);
    project.signoffs = arr(project.signoffs).filter(raw => obj(raw).stage !== 'direction-review');
  }
  const oldTake = obj(obj(project.current).direction);
  const recordedAt = Date.parse(String(oldTake.at));
  const item = arr(obj(obj(project.interview).post).items).map(obj).find(row => row.id === ask)!;
  const initialAnswerAt = Date.parse(String(obj(item.guide).at));
  const initialPlanAt = Date.parse(String(step(project, stepId).drafted_at));
  expect(initialAnswerAt).toBeLessThan(initialPlanAt);
  expect(initialPlanAt).toBeLessThan(recordedAt);
  for (const postStep of arr(obj(project.plan).steps).map(obj).filter(entry => entry.phase === 'post')) {
    postStep.status = 'pending';
    delete postStep.status_history;
  }
  writeFileSync(join(dir, 'project.json'), `${JSON.stringify(project, null, 2)}\n`);
  let now = Date.parse(String(obj(arr(project.advances).at(-1)).at)) + 120_000;
  expect(stepStatusCommand([stepId, 'in-progress', dir, '--by', 'agent'], now++).exit).toBe(0);
  const doneCommand = `rig-create step-status ${stepId} done ${dir} --by agent`;
  const takeFields = ['current.direction', CURRENT_SCENE_PATH, CURRENT_DIRECTION_PATH];
  const refreshesTake = (move: NextMove) => takeFields.includes(move.field) && !move.command?.startsWith('rig-create job open ');
  const before = nextProject(dir, now);
  expect(before.refusals, formatNext(before)).toEqual([]);
  expect(before.moves.some(refreshesTake), formatNext(before)).toBe(false);
  expect(before.moves.some(move => move.command === doneCommand), formatNext(before)).toBe(true);

  const options = read(`evidence/interview/${ask}.json`);
  options.id = `${ask}-again`;
  options.drafted_at = new Date(now).toISOString();
  options.context = optionContext(read('project.json'), 'post-interview', now, dir);
  const path = `evidence/interview/${ask}-again.json`;
  const bytes = JSON.stringify(options);
  writeFileSync(join(dir, path), bytes);
  expect(JSON.parse(interviewOptionsCommand([ask, dir, '--file', path], now++)).path).toBe(path);
  const words = join(dir, 'words.txt');
  writeFileSync(words, 'Keep the proposal.');
  const pick = JSON.parse(interviewAnswerCommand([ask, dir, '--set', path, '--sha256', sha256(bytes), '--pick', `${ask}=keep`, '--by', 'owner',
    ...ownerChatArgs(words, new Date(now).toISOString())], now++)) as JsonObject;
  expect(Date.parse(String(pick.at))).toBeGreaterThan(recordedAt);
  const previous = step(read('project.json'), stepId);
  expect(planCommand(['replace', stepId, dir, '--by', 'agent', '--phase', 'post', '--order', String(previous.order),
    '--does', String(previous.does), '--produces', String(previous.produces), '--rests-on', ask,
    '--bar', String(previous.bar)], now++).exit).toBe(0);
  expect(stepStatusCommand([stepId, 'in-progress', dir, '--by', 'agent'], now++).exit).toBe(0);
  expect(step(read('project.json'), stepId).status).toBe('in-progress');

  const after = nextProject(dir, now);
  expect(obj(read('project.json').current).direction).toEqual(oldTake);
  expect(after.refusals, formatNext(after)).toEqual([]);
  expect(after.moves.some(move => move.command === doneCommand), formatNext(after)).toBe(false);
  expect(after.moves.some(refreshesTake), formatNext(after)).toBe(true);
});

test('#1235 scratch option sets name evidence/interview/ on INTERVIEW_OPTIONS_FILE, and INTERVIEW_INCOMPLETE fix names the interview writers', () => {
  const dir = join(tempDir(), 'project');
  cpSync(join(import.meta.dir, '../templates/example-current'), dir, { recursive: true });
  const recordPath = join(dir, 'project.json');
  const read = (): JsonObject => JSON.parse(readFileSync(recordPath, 'utf8')) as JsonObject;
  const project = read();
  const nowAtArrival = rewindExample(project);
  const interview = obj(project.interview);
  interview.step_plans = arr(interview.step_plans).filter(row => obj(row).step !== 'direction');
  for (const item of arr(obj(interview.post).items).map(obj)) item.guide = null;
  obj(project.plan).steps = arr(obj(project.plan).steps).filter(entry => obj(entry).phase === 'rig');
  delete obj(project.current).direction;
  writeFileSync(recordPath, `${JSON.stringify(project, null, 2)}\n`);
  rmSync(join(dir, 'outputs/direction'), { recursive: true, force: true });
  unlinkSync(join(dir, 'specs/direction/scene.json'));
  unlinkSync(join(dir, 'specs/direction/direction.json'));

  let now = nowAtArrival;
  const reportBefore = nextProject(dir, now);
  const compositionIncomplete = reportBefore.refusals.find(
    r => r.code === 'INTERVIEW_INCOMPLETE' && r.field === 'interview.post.items[post_composition].guide',
  );
  expect(compositionIncomplete?.fix).toContain('rig-create interview-options');
  expect(compositionIncomplete?.fix).toContain('rig-create interview-answer');

  const optionSet = JSON.parse(readFileSync(join(dir, 'evidence/interview/post_composition.json'), 'utf8')) as JsonObject;
  optionSet.id = 'fresh-post-composition';
  optionSet.drafted_at = new Date(now).toISOString();
  optionSet.context = optionContext(read(), 'post-interview', now, dir);
  const optionBytes = `${JSON.stringify(optionSet, null, 2)}\n`;
  mkdirSync(join(dir, 'scratch'), { recursive: true });
  writeFileSync(join(dir, 'scratch/post_composition.json'), optionBytes);
  const recordBeforeRefusal = readFileSync(recordPath);
  expect(() => interviewOptionsCommand(['post_composition', dir, '--file', 'scratch/post_composition.json'], now))
    .toThrow(expect.objectContaining({
      code: 'INTERVIEW_OPTIONS_FILE',
      message: expect.stringContaining('evidence/interview/'),
    }));
  expect(readFileSync(recordPath)).toEqual(recordBeforeRefusal);

  // Planted controls: retaining the same bytes under evidence/interview/ succeeds, and answering clears that INTERVIEW_INCOMPLETE refusal.
  const retainedPath = 'evidence/interview/fresh-post-composition.json';
  writeFileSync(join(dir, retainedPath), optionBytes);
  const binding = { path: retainedPath, sha256: sha256(optionBytes) };
  expect(JSON.parse(interviewOptionsCommand(['post_composition', dir, '--file', retainedPath], now++))).toEqual(binding);
  expect(readFileSync(join(dir, retainedPath), 'utf8')).toBe(optionBytes);
  const resolved = resolveCandidateSet(dir, read(), 'post_composition', String(optionSet.id), now);
  expect(resolved.binding).toEqual(binding);
  expect(resolved.set).toEqual(optionSet);
  const pending = nextProject(dir, now).moves;
  expect(pending).toContainEqual(expect.objectContaining({
    command: expect.stringContaining(`candidate open ${dir} --question post_composition --set ${optionSet.id}`),
    act: 'Open the candidate previews for this option set so the owner can look before choosing in chat. Run the first open in the background and share the preview URLs once. It runs until answered.',
  }));
  expect(pending).toContainEqual(expect.objectContaining({ role: 'human', act: expect.stringContaining('Fixed camera · 4 s') }));
  expect(pending).toContainEqual(expect.objectContaining({
    command: expect.stringContaining(`--set ${retainedPath} --sha256 ${binding.sha256}`),
  }));
  const words = join(dir, 'scratch/owner-words.txt');
  writeFileSync(words, 'Keep the fixed four-second take.\n');
  const answer = JSON.parse(interviewAnswerCommand(['post_composition', dir, '--set', retainedPath, '--sha256', binding.sha256,
    '--pick', 'post_composition=keep', '--by', 'owner', ...ownerChatArgs(words, new Date(now).toISOString())], now++));
  expect(answer.choice.set).toEqual(binding);
  const reportAfter = nextProject(dir, now);
  expect(reportAfter.refusals.filter(r => r.code === 'INTERVIEW_INCOMPLETE')).toEqual([]);
});

test('#1235 Motion before direction and Parts scene after entry name only required flags and the exact character build contents', () => {
  const dir = join(tempDir(), 'project');
  cpSync(join(import.meta.dir, '../templates/example-current'), dir, { recursive: true });
  const recordPath = join(dir, 'project.json');
  const full = JSON.parse(readFileSync(recordPath, 'utf8')) as JsonObject;
  const project = structuredClone(full);
  const now = rewindExample(project, 'motion');
  const interview = obj(project.interview);
  interview.step_plans = arr(interview.step_plans).filter(row => obj(row).step !== 'direction');
  for (const item of arr(obj(interview.post).items).map(obj)) item.guide = null;
  obj(project.plan).steps = arr(obj(project.plan).steps).filter(row => obj(row).phase === 'rig');
  project.inputs = arr(project.inputs).filter(input => obj(input).path !== 'inputs/background.png');
  delete obj(project.current).motion;
  delete obj(project.current).direction;
  writeFileSync(recordPath, `${JSON.stringify(project, null, 2)}\n`);
  rmSync(join(dir, 'specs/motion/loop-seam.json'), { force: true });
  rmSync(join(dir, 'outputs/motion'), { recursive: true, force: true });
  rmSync(join(dir, 'outputs/direction'), { recursive: true, force: true });
  unlinkSync(join(dir, 'specs/direction/scene.json'));
  unlinkSync(join(dir, 'specs/direction/direction.json'));

  const beforeDirection = nextProject(dir, now);
  expect(beforeDirection.stage).toBe('motion');
  expect(beforeDirection.moves.some(move => move.command?.startsWith('rig-create plan propose direction ')
    || move.command?.startsWith('rig-create input add '))).toBe(false);
  const withoutSeam = beforeDirection.moves.find(move => move.field === 'current.motion')!;
  expect(withoutSeam).toBeDefined();
  expect(withoutSeam.command).toBe(`(cd ${dir} && rigc render --candidate outputs/rig/check/build --out outputs/motion.next --animation idle --fps '<frames-per-second>')`);
  expect(withoutSeam.command).not.toContain('--max');
  expect(withoutSeam.command).not.toContain('--poser');
  expect(withoutSeam.act).toContain('--max defaults to 256 pixels on the long side');
  expect(withoutSeam.act).not.toContain('--poser');
  expect(withoutSeam.act).toContain('specs/motion/loop-seam.json');
  expect(withoutSeam.act).toContain('--loop-seam-bar');
  expect(withoutSeam.act).toContain('--loop-seam-cap');

  // Planted control for #1235.4: declaring specs/motion/loop-seam.json adds the seam flags to the command and switches the act.
  writeFileSync(join(dir, 'specs/motion/loop-seam.json'), JSON.stringify({ channel_delta: 8, pixels_above: 0, warmup_cap: 12 }));
  const withSeam = nextProject(dir, now).moves.find(move => move.field === 'current.motion')!;
  expect(withSeam.command).toBe(`(cd ${dir} && rigc render --candidate outputs/rig/check/build --out outputs/motion.next --animation idle --fps '<frames-per-second>' --loop-seam-bar 8,0 --loop-seam-cap 12)`);
  expect(withSeam.act).toContain('with --loop-seam-bar and --loop-seam-cap from specs/motion/loop-seam.json');
  expect(withSeam.act).toContain('--max defaults to 256 pixels on the long side');
  expect(withSeam.act).not.toContain('--poser');

  // Restore current.motion to reach the Parts scene authoring move (#1235.3).
  obj(project.current).motion = obj(full.current).motion;
  writeFileSync(recordPath, `${JSON.stringify(project, null, 2)}\n`);
  cpSync(join(import.meta.dir, '../templates/example-current/outputs/motion'), join(dir, 'outputs/motion'), { recursive: true });
  expect(advanceCommand(['direction', dir], now).exit).toBe(0);

  // Reuse the worked example's Direction inputs, pick and plan to isolate scene authoring.
  const withDirectionPlan = JSON.parse(readFileSync(recordPath, 'utf8')) as JsonObject;
  expect(withDirectionPlan.stage).toBe('direction');
  withDirectionPlan.interview = full.interview!;
  withDirectionPlan.inputs = full.inputs!;
  withDirectionPlan.plan = full.plan!;
  writeFileSync(recordPath, JSON.stringify(withDirectionPlan));
  unlinkSync(join(dir, 'specs/direction/compose-scene.json'));

  const sceneMove = nextProject(dir, now).moves.find(move => move.field === CURRENT_SCENE_PATH)!;
  expect(sceneMove).toBeDefined();
  expect(sceneMove.command).toBe(`rig-create scene write ${dir} --compose-scene specs/direction/compose-scene.json`);
  for (const required of ['outputs/parts/rig/', 'parts.json', 'painting_in_rig.png', 'parts/*', 'rig/rig.json', 'rig/motion.json', 'rig/images/*', 'check/check.json']) {
    expect(sceneMove.act).toContain(required);
  }

  // Planted control for #1235.3: restoring the sealed scene clears the scene authoring move and advances to direction write.
  cpSync(join(import.meta.dir, '../templates/example-current/specs/direction/compose-scene.json'), join(dir, 'specs/direction/compose-scene.json'));
  cpSync(join(import.meta.dir, '../templates/example-current/specs/direction/scene.json'), join(dir, 'specs/direction/scene.json'));
  const afterScene = nextProject(dir, now);
  expect(afterScene.moves.some(move => move.field === CURRENT_SCENE_PATH)).toBe(false);
  expect(afterScene.moves.some(move => move.field === CURRENT_DIRECTION_PATH)).toBe(true);
});
