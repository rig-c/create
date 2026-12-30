import { expect, test } from 'bun:test';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { collectItems } from '../src/check.ts';
import { optionContext } from '../src/choices.ts';
import { plantLegacyReopen, registerChainBackground, arr, obj, step } from './fixtures.ts';
import { nextCommand, nextProject } from '../src/next.ts';
import { testClock } from './clock.ts';
import { jobHash } from '../src/job-outbox.ts';
import { stepHash } from '../src/step-hash.ts';
import type { JsonObject } from '../src/templates.ts';
import { testTimeoutWithChild } from './child-deadline.ts';
import { seedRetainedScene } from './numbered-seed.ts';
import { registerCleanup, read, copy, cli, open, page, expectExit0, quote, executePrinted } from './helpers/job-acts.ts';

registerCleanup();

test('#633 post composition Other leads to a cited scene through two Review picks', async () => {
  testClock.set(Date.now());
  const root = copy('4-direction-post', project => {
    // The chain seeds completion. Give this copy the full execution history to retain on replacement.
    const postAt = Date.parse(String(arr(project.advances).map(obj).find(move => move.stage === 'post')!.at));
    step(project, 'composition').status_history = [
      { from_status: 'pending', status: 'in-progress', by: 'agent', at: new Date(postAt + 1).toISOString(), checkpoint_required: false, signoff: null },
      { from_status: 'in-progress', status: 'done', by: 'agent', at: new Date(postAt + 2).toISOString(), checkpoint_required: false, signoff: null },
    ];
  });
  const completed = step(read(root), 'composition');
  expect(completed.status).toBe('done');
  const reopenWords = join(root, 'reopen.txt');
  writeFileSync(reopenWords, 'Choose the synthetic two-plate scene.');
  plantLegacyReopen(root, 'post-interview', { by: 'user', wordsFile: reopenWords });
  const reopened = read(root);
  expect(obj(arr(reopened.reopens).at(-1)).steps_before).toContainEqual({ id: 'composition', status: 'done' });
  expect(step(reopened, 'composition')).toEqual({ ...completed, status: 'pending' });
  registerChainBackground(root, testClock.now());
  const plate = readFileSync(join(import.meta.dir, '../templates/example-chain/inputs/background.png'));
  writeFileSync(join(root, 'background.png'), plate);
  writeFileSync(join(root, 'foreground.png'), Buffer.concat([plate, Buffer.from('\n')]));
  for (const path of ['background.png', 'foreground.png']) expectExit0(await cli(root, ['input', 'add', path, root, '--origin', 'synthetic scene candidate']));
  const project = read(root);
  const item = collectItems(project, { collection: null }).find(i => i.id === 'post_composition')!;
  const retained = obj(obj(item.raw).choice).set as JsonObject;
  const set = JSON.parse(readFileSync(join(root, String(retained.path)), 'utf8')) as JsonObject;
  set.id = 'scene-act-two-plates'; set.drafted_at = testClock.iso();
  set.context = optionContext(project, 'post-interview', testClock.now(), root);
  const model = JSON.parse(readFileSync(join(root, 'derived/review/v1/out/check/build/skeleton.model.json'), 'utf8')) as JsonObject;
  const option = obj((obj((set.asks as JsonObject[])[0]).options as JsonObject[])[0]);
  const background = { path: 'background.png', rect: model.stage! };
  option.fragment = { scene: { background } };
  const question = 'post_composition';
  const otherText = '배경과 앞쪽 레이어를 함께 보여 주세요.';
  const path = 'evidence/interview/scene-act-two-plates.json';
  writeFileSync(join(root, path), JSON.stringify(set, null, 2) + '\n');
  expectExit0(await cli(root, ['interview-options', question, root, '--file', path]));
  const opening = await open(root, ['--question', question]);
  const view = await page(root, opening.url, 0);
  expect(view.asks).toEqual([]);
  const otherFile = join(root, 'other-composition.txt');
  writeFileSync(otherFile, otherText);
  const wordsFile = join(root, 'owner-composition-words.txt');
  writeFileSync(wordsFile, `${otherText}\n`);
  testClock.set(testClock.now() + 1_000);
  expectExit0(await cli(root, [
    'interview-answer', question, root,
    '--set', path,
    '--sha256', jobHash(readFileSync(join(root, path))),
    '--by', 'synthetic-owner',
    '--owner-chat', wordsFile,
    '--said-at', new Date(testClock.now() - 500).toISOString(),
    '--relayed-by', 'synthetic-operator',
    '--pick', `${question}=other`,
    '--other', `${question}=${otherFile}`,
  ]));
  expectExit0(await cli(root, ['job', 'close', root]));
  expect(await opening.proc.exited).toBe(0);
  const composition = () => collectItems(read(root), { collection: null }).find(i => i.id === question)!;
  const otherAnswer = obj(composition().raw);
  expect(obj(arr(obj(otherAnswer.choice).picks)[0]).other_text).toBe(otherText);
  const sceneArgs = ['write', '--rig', '1', '--background', 'background.png', '--foreground', 'foreground.png', '--citations-file', 'citations.json', root];
  const writeCitations = (quote: unknown) => {
    const citation = { guide: question, asks: [question], quote };
    writeFileSync(join(root, 'citations.json'), JSON.stringify({ background: citation, foreground: citation }));
  };
  writeCitations(otherAnswer.verbatim);
  const before = readFileSync(join(root, 'project.json'));
  let sceneRefusal: unknown;
  try { seedRetainedScene(sceneArgs, testClock.now()); } catch (error) { sceneRefusal = error; }
  expect(sceneRefusal).toMatchObject({ code: 'SCENE_CHOICE_MISSING' });
  expect(readFileSync(join(root, 'project.json'))).toEqual(before);

  const report = nextProject(root, testClock.now());
  const move = report.moves.find(move => move.field === composition().path && move.command?.includes('interview-options'))!;
  expect(move.act).toContain('use the recorded Other words to draft concrete scene options with fragment.scene');
  expect(nextCommand([root], testClock.now()).stdout).toContain('draft concrete scene options with fragment.scene');
  expect(move.act).not.toContain('--other-fragment');
  const followUpPath = 'evidence/interview/scene-act-follow-up.json';
  option.label = '배경과 앞쪽 레이어를 함께 보여 줘요.';
  option.effect = '두 레이어를 전체 화면에 맞춰요.';
  option.fragment = { scene: { background, foreground: { path: 'foreground.png', rect: model.stage! } } };
  set.id = 'scene-act-follow-up';
  writeFileSync(join(root, followUpPath), JSON.stringify(set, null, 2) + '\n');
  await executePrinted(root, move.command!.replace("'<option-set.json>'", quote(followUpPath)));
  const followUpReport = nextProject(root, testClock.now());
  expect(followUpReport.refusals.filter(row => row.code !== 'INTERVIEW_INCOMPLETE').map(row => row.code)).toEqual(['INTERVIEW_CHOICE_REQUIRED']);
  const chatMove = followUpReport.moves.find(row => row.command?.startsWith(`rig-create interview-answer ${question} `) && row.command.includes('--owner-chat'))!;
  expect(chatMove).toBeDefined();
  testClock.set(testClock.now() + 1_000);
  await executePrinted(root, chatMove.command!
    .replace("'<owner>'", "'synthetic-owner'")
    .replace("'<words file>'", quote(wordsFile))
    .replace("'<ISO date>'", quote(new Date(testClock.now() - 500).toISOString()))
    .replace("'<operator>'", "'synthetic-operator'")
    .replaceAll('<option-id>', 'keep'));
  const ingested = obj(composition().raw);
  expect(composition().record.history).toContainEqual(otherAnswer);
  expect(ingested.value).toEqual(option.fragment);
  const beforeReplacement = read(root);
  const previous = step(beforeReplacement, 'composition');
  expect(previous).toEqual({ ...completed, status: 'pending' });
  testClock.set(testClock.now() + 1_000);
  expect(nextProject(root, testClock.now()).refusals).toContainEqual(expect.objectContaining({
    code: 'PLAN_STEP_PREDATES_ANSWER', field: 'plan.steps[composition]',
  }));
  expectExit0(await cli(root, ['plan', 'remove', 'composition', root, '--by', 'agent']));
  const removedAt = testClock.iso();
  const does = 'Write the approved scene with a background and a foreground plate.';
  testClock.set(testClock.now() + 1_000);
  expectExit0(await cli(root, ['plan', 'add', 'composition', root, '--by', 'agent', '--phase', String(previous.phase),
    '--order', String(previous.order), '--does', does, '--produces', String(previous.produces),
    '--rests-on', arr(previous.rests_on).join(','), '--bar', String(previous.bar)]));
  const replaced = read(root);
  expect(obj(replaced.plan).replaced).toEqual([
    ...arr(obj(beforeReplacement.plan).replaced),
    { step: { ...completed, status: 'pending' }, sha256: stepHash(previous), action: 'removed', at: removedAt, by: 'agent' },
  ]);
  const replacement = step(replaced, 'composition');
  expect(replacement).toMatchObject({ does, status: 'pending', drafted_at: testClock.iso() });
  expect(replacement).not.toHaveProperty('checkpoint');
  expect(replacement.status_history).toBeUndefined();
  writeCitations(ingested.verbatim);
  expect(seedRetainedScene(sceneArgs, testClock.now()).exit).toBe(0);
  expect(obj((read(root).scenes as JsonObject[]).at(-1)).by).toBe('agent');
  expectExit0(await cli(root, ['interview', '--check', root]));
}, testTimeoutWithChild(30_000));
