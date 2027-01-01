import { expect } from 'bun:test';
import { readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { interviewAnswerCommand, interviewOptionsCommand } from '../src/choice-writers.ts';
import { optionContext } from '../src/choices.ts';
import { CURRENT_DIRECTION_PATH } from '../src/current-direction.ts';
import { sha256 } from '../src/current.ts';
import { directionCommand } from '../src/direction-writers.ts';
import { formatNext, nextCommand, nextProject, type NextMove } from '../src/next.ts';
import { planCommand } from '../src/plan-writers.ts';
import { advanceCommand, stepStatusCommand } from '../src/progress-writers.ts';
import { recordCommand } from '../src/record.ts';
import { sceneCommand } from '../src/scene-writers.ts';
import { CURRENT_SCENE_PATH } from '../src/scene.ts';
import type { JsonObject } from '../src/templates.ts';
import { arr, obj, step } from './fixtures.ts';
import { ownerChatArgs } from './helpers.ts';
import { copyPostProject, rewindExample } from './next-post-plan-fixture.ts';

function expectedCompose(dir: string, scene: string): string {
  const from = 'outputs/direction.next';
  const request = `${from}.motion-seams-request.json`;
  const json = '{"spec":"rig-parts-motion-seams-request/1","animation":"idle","fps":1}';
  return `(cd ${dir} && printf '%s\\n' '${json}' > ${request} && rig-parts compose --scene ${scene} --out ${from} --loop-seam-bar 8,0 --loop-seam-cap 12 --motion-seams ${request}`
    + ` && (status=0; receipt=$(rig-parts compose --verify-motion-seams ${from} --motion-seams ${request} || { status=$?; printf .; exit "$status"; }; printf .) || status=$?; `
    + `receipt=\${receipt%.}; printf '%s' "$receipt"; `
    + `if [ "$status" -eq 1 ] && [ -n "$receipt" ] && [ "$receipt." = "$(printf '%s' "$receipt" | LC_ALL=C grep -E '^bound motion seams: SKIP — (NO_DECLARED_PAIRS|INCOMPLETE), [0-9]+ verified frame[(]s[)]; binding SHA-256 [a-f0-9]{64}$'; printf .)" ]; then exit 0; fi; exit "$status"))`;
}

export function repairTiledTake(_label: string, recorded: boolean) {
  const dir = copyPostProject();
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
}

export function identifyAcceptedComposition() {
  const dir = copyPostProject();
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
}

export function requireRecordedDirection() {
  const dir = copyPostProject();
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
}

export function requireFreshTake(ask: string, stepId: string) {
  const dir = copyPostProject(ask !== 'post_composition');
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
}
