import { expect, test } from 'bun:test';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { collectItems } from '../src/check.ts';
import { optionContext } from '../src/choices.ts';
import { registerChainBackground, retainSignoffs, arr, obj } from './fixtures.ts';
import { stageIndex } from '../src/stages.ts';
import { nextProject } from '../src/next.ts';
import { testClock } from './clock.ts';
import type { JsonObject } from '../src/templates.ts';
import { testTimeoutWithChild } from './child-deadline.ts';
import { registerCleanup, receipt, WORDS, read, write, copy, cli, open, page, expectExit0, quote, executePrinted } from './helpers/job-acts.ts';

registerCleanup();

test.each([
  { checkpoint: '0a-interview-options', question: 'rig_type' },
  { checkpoint: '2-rigging-answers', question: 'bones' },
])('#507 head picks $checkpoint/$question execute printed host, acts and ingest', async ({ checkpoint, question }) => {
  receipt({ test: '#507 head picks', source: `checkpoint ${checkpoint}`, question });
  const root = copy(checkpoint);
  const project = read(root);
  const item = collectItems(project, { collection: null }).find(item => item.id === question)!;
  const pending = obj(item.record.pending_options);
  const set = JSON.parse(readFileSync(join(root, String(pending.path)), 'utf8')) as JsonObject;
  const report = nextProject(root, testClock.now());
  expect(report.moves.some(move => move.command?.includes('--from-review') || move.command?.startsWith('rig-create job acts '))).toBe(false);
  const askMove = report.moves.find(move => move.role === 'human' && move.command === null && move.field.includes(`[${question}]`))!;
  expect(askMove.act).toContain(`ask the owner in chat for `);
  const chatMove = report.moves.find(move => move.command?.startsWith(`rig-create interview-answer ${question} `) && move.command.includes('--owner-chat'))!;
  const openMove = report.moves.find(move => move.command?.startsWith('rig-create job open ') && move.command.includes(`--question ${question}`))!;
  expect(chatMove).toBeDefined();
  expect(openMove).toBeDefined();

  const opening = await open(root, [], openMove.command!.replace("'<reviewer>'", "'synthetic-owner'"));
  const shown = await page(root, opening.url, 0);
  expect(shown.asks).toEqual([]);
  const wordsFile = join(root, `${question}-words.txt`);
  writeFileSync(wordsFile, WORDS);
  let answerCmd = chatMove.command!
    .replace("'<owner>'", "'synthetic-owner'")
    .replace("'<words file>'", quote(wordsFile))
    .replace("'<ISO date>'", quote(new Date(testClock.now() - 500).toISOString()))
    .replace("'<operator>'", "'synthetic-operator'");
  for (const ask of arr(set.asks).map(obj)) {
    const optionId = String(arr(ask.options).map(obj).find(option => option.kind === 'value')!.id);
    answerCmd = answerCmd.replace(quote(`${String(ask.id)}=<option-id>`), quote(`${String(ask.id)}=${optionId}`));
  }
  await executePrinted(root, answerCmd);
  expectExit0(await cli(root, ['job', 'close', root]));
  await opening.proc.exited;
  const answered = collectItems(read(root), { collection: null }).find(item => item.id === question)!;
  expect(answered.state.state).toBe('user');
}, testTimeoutWithChild(30_000));

test('#502 all post-interview picks and plan signoff execute next host and exported-act ingest commands', async () => {
  testClock.set(Date.now());
  const root = copy('4-direction-post', project => {
    project.stage = 'post-interview';
    retainSignoffs(project, row => stageIndex(String(row.stage)) < stageIndex('post-interview'));
    project.advances = arr(project.advances).filter(row => stageIndex(String(obj(row).stage)) <= stageIndex('post-interview'));
    obj(project.plan).steps = arr(obj(project.plan).steps).filter(step => obj(step).id !== 'composition');
    for (const step of arr(obj(project.plan).steps).map(obj).filter(step => step.phase === 'post')) {
      step.status = 'pending'; delete step.status_history;
    }
  });
  registerChainBackground(root, testClock.now());
  for (const [question, step] of [['camera_depth', 'camera'], ['post_timing', 'timing'], ['post_composition', null]] as const) {
    const project = read(root);
    const item = collectItems(project, { collection: null }).find(item => item.id === question)!;
    const binding = obj(obj(obj(item.raw).choice).set);
    const set = JSON.parse(readFileSync(join(root, String(binding.path)), 'utf8')) as JsonObject;
    set.id = `next-${question}`; set.drafted_at = testClock.iso();
    set.context = optionContext(project, 'post-interview', testClock.now(), root);
    item.record.guide = null; write(root, project);
    const path = `evidence/interview/next-${question}.json`;
    writeFileSync(join(root, path), JSON.stringify(set));
    expectExit0(await cli(root, ['interview-options', question, root, '--file', path]));
    const questionReport = nextProject(root, testClock.now());
    expect(questionReport.moves.some(move => move.command?.includes('--from-review'))).toBe(false);
    const chatMove = questionReport.moves.find(move => move.command?.startsWith(`rig-create interview-answer ${question} `) && move.command.includes('--owner-chat'))!;
    expect(chatMove).toBeDefined();
    const wordsFile = join(root, `${question}-words.txt`);
    writeFileSync(wordsFile, WORDS);
    let answerCmd = chatMove.command!
      .replace("'<owner>'", "'synthetic-owner'")
      .replace("'<words file>'", quote(wordsFile))
      .replace("'<ISO date>'", quote(testClock.iso()))
      .replace("'<operator>'", "'synthetic-operator'");
    for (const ask of arr(set.asks).map(obj)) {
      const optionId = String(arr(ask.options).map(obj).find(option => option.kind === 'value')!.id);
      answerCmd = answerCmd.replace(quote(`${String(ask.id)}=<option-id>`), quote(`${String(ask.id)}=${optionId}`));
    }
    testClock.set(testClock.now() + 1_000);
    await executePrinted(root, answerCmd);
    if (step !== null) expectExit0(await cli(root, ['plan', 'revise', step, root, '--by', 'agent',
      '--reason', `The ${step} definition still fits the recorded synthetic choice.`]));
  }
  const composition = nextProject(root, testClock.now()).moves.find(move => move.command?.startsWith('rig-create plan add composition'))!;
  expect(composition.command).toContain('--rests-on post_composition');
  await executePrinted(root, composition.command!.replace("'<work>'", "'Write the approved composition scene'")
    .replace("'<result>'", "'A cited scene document'").replace("'<acceptance bar>'", "'Roles and rects match the approved choice'"));
  const signReport = nextProject(root, testClock.now());
  expect(signReport.moves.some(m => m.command?.includes('--plan'))).toBe(false);
  const postWords = join(root, 'post-approval.txt');
  writeFileSync(postWords, WORDS);
  const postChatMove = signReport.moves.find(m => m.command?.includes('signoff post-interview') && m.command.includes('--owner-chat'))!;
  expect(postChatMove).toBeDefined();
  expectExit0(await cli(root, ['signoff', 'post-interview', root, '--by', 'synthetic-owner',
    '--owner-chat', postWords, '--said-at', testClock.iso(), '--relayed-by', 'synthetic-operator']));
  expect(arr(read(root).signoffs).map(obj).some(row => row.stage === 'post-interview')).toBe(true);
  // Measured 19.3 s green in CI (#994); 60 s gives ~3x headroom on slow runners.
}, testTimeoutWithChild(60_000));
