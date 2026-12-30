import { expect, test } from 'bun:test';
import { cpSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { retainSignoffs, arr, obj } from './fixtures.ts';
import { stageIndex } from '../src/stages.ts';
import { nextProject } from '../src/next.ts';
import { pendingJobAsksForTarget, shellWord, type PendingJobAct } from '../src/job-acts.ts';
import { testClock } from './clock.ts';
import { jobHostStateRoot, jobPrivateRoot, readWriterBinding } from '../src/job-outbox.ts';
import { JOB_COMMENTS_ACT_SCHEMA, type ActV3, type PendingAskV3 } from '@rig-c/review/job-host';
import { seedStoredInterviewPicksAnswer } from './historical-review-fixture.ts';
import type { JsonObject } from '../src/templates.ts';
import { testTimeoutWithChild } from './child-deadline.ts';
import { registerCleanup, WORDS, read, copy, cli, open, page, expectExit0, snapshot, riggingInterviewRoot, registerQuestion, seedLegacyPicksPage, openMotionQuestion, stalePlanStep, ownerChatAnswerArgs } from './helpers/job-acts.ts';

registerCleanup();

const UNINGESTED_BONES_OPEN_TIMEOUT_MS = 125_000;

test('merged record-mode host lists finalized picks and its printed writer command ingests them', async () => {
  const { root, view, value } = await openMotionQuestion();
  const act = await view.act('interview-picks', 'interview-picks', value);
  expect(act.schema).toBe(JOB_COMMENTS_ACT_SCHEMA);
  const before = snapshot(root); const listed = await cli(root, ['job', 'acts', root, '--json']); expectExit0(listed);
  expect(snapshot(root)).toEqual(before);
  const row = JSON.parse(listed.stdout).acts[0];
  expect(row).toMatchObject({ actId: act.actId, args: null, command: null, unavailable: { code: 'SIGNOFF_FROM_REVIEW_REMOVED' } });
  const offered = nextProject(root).moves.filter(move => move.command?.includes('--question motion'));
  expect(offered).toHaveLength(1);
  seedStoredInterviewPicksAnswer(root, act, { now: testClock.now() });
  // #738: an empty pending list accounts for the act already ingested for the current ask.
  const after = JSON.parse((await cli(root, ['job', 'acts', root, '--json'])).stdout);
  expect(after.acts).toEqual([]);
  expect(after.asked).toBe(1);
  expect(after.ingested).toEqual([{ askId: expect.any(String), actId: act.actId, kind: 'interview-picks', question: 'motion',
    subject: 'question motion', at: act.at, recorded: 'interview.waypoints[motion].guide' }]);
  const text = await cli(root, ['job', 'acts', root]); expectExit0(text);
  expect(text.stdout).toBe('job: no un-ingested acts; 1 already ingested for 1 current ask(s)\n');
  const timeout = await cli(root, ['job', 'acts', root, '--wait', '--timeout-ms', '1']);
  expect(timeout.exit).toBe(3); expect(timeout.stderr).toContain('JOB_NEXT_TIMEOUT');
  expect(timeout.stderr).toContain('1 already ingested for 1 current ask(s)');
  expect(timeout.stderr).not.toContain(act.actId);
  // #738: next shows the guide as answered and offers no second publication of the question.
  const report = nextProject(root);
  expect(report.refusals.map(({ code, field }) => ({ code, path: field }))).toEqual([stalePlanStep('motion')]);
  expect(report.moves.filter(move => move.command?.includes('--question motion') || move.field === 'interview.waypoints[motion].pending_options')).toEqual([]);
  expect(report.answers!.find(answer => answer.question_id === 'motion')).toMatchObject({ field: 'interview.waypoints[motion].guide', at: act.at });
  expectExit0(await cli(root, ['plan', 'revise', 'motion', root, '--by', 'agent',
    '--reason', 'The motion definition still covers the recorded synthetic choices.']));
  expectExit0(await cli(root, ['interview', '--check', root]));
}, testTimeoutWithChild(30_000));

test('#737 a second --question preserves a finalized historical answer and publishes after ingest', async () => {
  const root = riggingInterviewRoot();
  const value = await registerQuestion(root, 'motion');
  await registerQuestion(root, 'bones');
  const opening = await open(root, ['--question', 'motion']);
  const { url } = opening;
  const initialView = await page(root, url, 0);
  // Re-opening the pending question itself is not a second ask.
  const same = await cli(root, ['job', 'open', root, '--reviewer', 'synthetic-owner', '--role', 'owner', '--question', 'motion']);
  expectExit0(same);
  expect(same.stdout.trimEnd().split('\n')).toContain(`job: option-set motion/pending-acts-motion already published (publication ${initialView.head.publicationId})`);
  const view = seedLegacyPicksPage(root);
  const before = snapshot(root);
  const act = await view.act('interview-picks', 'interview-picks', value);
  const unIngested = await cli(root,
    ['job', 'open', root, '--reviewer', 'synthetic-owner', '--role', 'owner', '--question', 'bones'],
    UNINGESTED_BONES_OPEN_TIMEOUT_MS,
  );
  expect(unIngested.exit).toBe(1);
  expect(unIngested.stderr).toMatch(/^JOB_ASK_PENDING: /);
  expect(snapshot(root)).toEqual(before);
  const listed = await cli(root, ['job', 'acts', root, '--json', '--wait']); expectExit0(listed);
  const row = JSON.parse(listed.stdout).acts[0] as PendingJobAct;
  expect(row).toMatchObject({ actId: act.actId, kind: 'interview-picks', unavailable: { code: 'SIGNOFF_FROM_REVIEW_REMOVED' } });
  seedStoredInterviewPicksAnswer(root, act, { now: testClock.now() });

  const next = await cli(root, ['job', 'open', root, '--reviewer', 'synthetic-owner', '--role', 'owner', '--question', 'bones']);
  expectExit0(next);
  const bonesView = await page(root, url, 0);
  expect(bonesView.asks).toEqual([]);
  expect(next.stdout.trimEnd().split('\n')).toContain(`job: option-set bones/pending-acts-bones published (publication ${bonesView.head.publicationId})`);
  const after = JSON.parse((await cli(root, ['job', 'acts', root, '--json'])).stdout) as { acts: PendingJobAct[]; asked: number };
  expect(after.acts).toEqual([]);
  expect(after.asked).toBe(0);
}, testTimeoutWithChild(60_000, UNINGESTED_BONES_OPEN_TIMEOUT_MS));

test('#826 record-only writers preserve a finalized historical interview answer', async () => {
  const { root, view, value } = await openMotionQuestion();
  const path = 'inputs/synthetic-source.txt';
  writeFileSync(join(root, path), 'Synthetic source bytes.\n');
  const add = ['input', 'add', path, root, '--origin', 'synthetic source'];
  const answer = ownerChatAnswerArgs(root, value);
  const setPath = 'evidence/interview/pending-acts-motion.json';
  const writers = [
    add,
    ['interview-options', 'motion', root, '--file', setPath],
    ['interview-options', '--adopt', root],
    answer,
    ['interview-decision', 'motion', root, '--by', 'agent', '--reasoning-file', join(root, 'owner-words-motion.txt')],
  ];
  const projectFile = join(root, 'project.json');
  const before = readFileSync(projectFile);
  const beforeJob = snapshot(jobPrivateRoot(root));
  const refuses = async () => {
    const beforeHost = snapshot(jobHostStateRoot(root));
    for (const args of writers) {
      const result = await cli(root, args);
      expect(result.exit, `${args[0]} ${args[1]}: ${result.stderr}`).toBe(1);
      expect(result.stdout).toBe('');
      expect(result.stderr).toStartWith('rig-create: JOB_ASK_PENDING: ');
      expect(result.stderr).toContain('interview-picks motion/pending-acts-motion on option-set motion/pending-acts-motion');
      expect(readFileSync(projectFile)).toEqual(before);
      expect(snapshot(jobPrivateRoot(root))).toEqual(beforeJob);
      expect(snapshot(jobHostStateRoot(root))).toEqual(beforeHost);
    }
  };
  const act = await view.act('interview-picks', 'interview-picks', value);
  await refuses();
  seedStoredInterviewPicksAnswer(root, act, { now: testClock.now() });
  expect(arr(read(root).review_acts).at(-1)).toMatchObject({ kind: 'interview-picks', actId: act.actId });
  expectExit0(await cli(root, add));
  expect(arr(read(root).inputs)).toContainEqual(expect.objectContaining({ path }));
}, testTimeoutWithChild(60_000));

test('#833 draft and owner-language writers refuse until the finalized Review answer is ingested', async () => {
  const { root, view, value } = await openMotionQuestion([], project => {
    // This draft tests the owner-ask gate without an unrelated ledger report.
    project.fix_ledger = [];
  });
  const base = 'derived/drafts/pending-ask';
  cpSync(join(import.meta.dir, '../templates/example-chain/checkpoints/1-parts-verdict/derived/drafts/chain'), join(root, base), { recursive: true });
  const inputAdd = ['input', 'add', `${base}/config.json`, root, '--origin', 'synthetic pending-ask input'];
  const language = ['owner-language', 'set', 'ko', root];
  const projectFile = join(root, 'project.json');
  const before = readFileSync(projectFile);
  const beforeJob = snapshot(jobPrivateRoot(root));
  const refuses = async () => {
    const beforeHost = snapshot(jobHostStateRoot(root));
    for (const args of [inputAdd, language]) {
      const result = await cli(root, args);
      expect(result.exit, result.stderr).toBe(1);
      expect(result.stdout).toBe('');
      expect(result.stderr).toStartWith('rig-create: JOB_ASK_PENDING: ');
      expect(result.stderr).toContain('interview-picks motion/pending-acts-motion on option-set motion/pending-acts-motion');
      expect(result.stderr).toContain(`rig-create job acts ${shellWord(root)} to inspect the finalized acts`);
      expect(readFileSync(projectFile)).toEqual(before);
      expect(snapshot(jobPrivateRoot(root))).toEqual(beforeJob);
      expect(snapshot(jobHostStateRoot(root))).toEqual(beforeHost);
    }
  };
  const act = await view.act('interview-picks', 'interview-picks', value);
  await refuses();
  seedStoredInterviewPicksAnswer(root, act, { now: testClock.now() });
  expectExit0(await cli(root, language));
  expectExit0(await cli(root, inputAdd));
  const project = read(root);
  expect(obj(project.owner).language).toBe('ko');
  expect(arr(project.inputs)).toContainEqual(expect.objectContaining({ path: `${base}/config.json` }));
  expect(arr(project.review_acts).at(-1)).toMatchObject({ kind: 'interview-picks', actId: act.actId });
}, testTimeoutWithChild(60_000));

test.each(['matching', 'different'])('#737 a %s owner-chat answer can be written regardless of the retired ask binding', async binding => {
  const { root, value, view } = await openMotionQuestion();
  const [ask] = view.asks as unknown as PendingAskV3[];
  // Retain the ask for the classifier control and exercise the writers on the unbound record.
  expectExit0(await cli(root, ['job', 'close', root]));
  expect(readWriterBinding(root)).toBeNull();
  const source = 'inputs/unbound-source.txt';
  writeFileSync(join(root, source), 'Synthetic unbound source.\n');
  expectExit0(await cli(root, ['input', 'add', source, root, '--origin', 'synthetic source']));
  expect(arr(read(root).inputs)).toContainEqual(expect.objectContaining({ path: source }));
  if (binding === 'different') {
    const shown = JSON.parse(readFileSync(join(root, 'evidence/interview/pending-acts-motion.json'), 'utf8')) as JsonObject;
    shown.id = 'pending-acts-motion-chat'; shown.drafted_at = new Date(testClock.now() - 900).toISOString();
    const path = 'evidence/interview/pending-acts-motion-chat.json';
    writeFileSync(join(root, path), JSON.stringify(shown, null, 2) + '\n');
    expectExit0(await cli(root, ['interview-options', 'motion', root, '--file', path]));
  }
  expectExit0(await cli(root, ownerChatAnswerArgs(root, value)));
  const pending = pendingJobAsksForTarget(read(root), [ask!], [], root, { kind: 'record-only' });
  expect(pending).toEqual([]);
}, testTimeoutWithChild(60_000));

test('#558 next at the rigging interview groups the question loop and prints one batch ingest', async () => {
  const root = riggingInterviewRoot();
  for (const question of ['motion', 'bones']) await registerQuestion(root, question, { setupOnly: true });
  const { moves } = nextProject(root);
  const prompts = moves.filter(move => move.role === 'human' && move.command === null);
  expect(prompts.map(move => move.act)).toEqual([
    'ask the owner in chat for interview.waypoints[bones] (option set pending-acts-bones), then relay the answer with interview-answer --owner-chat',
    'ask the owner in chat for interview.waypoints[motion] (option set pending-acts-motion), then relay the answer with interview-answer --owner-chat',
  ]);
  expect(moves.filter(move => move.command?.includes('--owner-chat')).map(move => move.field)).toEqual([
    'interview.waypoints[bones].pending_options',
    'interview.waypoints[motion].pending_options',
  ]);
  const commands = moves.filter(move => move.role === 'agent' && move.command);
  const workflow = commands.filter(move => move.command!.startsWith('rig-create job ') || move.command!.includes('--from-review'));
  expect(workflow.map(move => move.command)).toEqual([
    `rig-create job open ${shellWord(root)} --questions --reviewer '<reviewer>' --role owner`,
  ]);
  expect(workflow[0]!.act).toContain('optional: publish the pending sets for bones, motion on one Review page');
}, testTimeoutWithChild(30_000));

test.each([
  { label: '--draft', selector: ['--draft', 'chain'], expected: /\njob: draft chain published \(publication [A-Za-z0-9][A-Za-z0-9._-]{0,127}\)\n/ },
  { label: '--rig', selector: ['--rig', '1'], expected: /\njob: rig v1 published \(publication [A-Za-z0-9][A-Za-z0-9._-]{0,127}\)\n/ },
])('#740 job open $label preserves a finalized historical interview answer before publishing', async ({ selector, expected }) => {
  testClock.set(Date.now());
  const root = copy('3-rig-review', project => {
    project.stage = 'rigging-interview';
    retainSignoffs(project, row => stageIndex(String(row.stage)) < stageIndex('rigging-interview'));
    project.advances = arr(project.advances).filter(row => stageIndex(String(obj(row).stage)) <= stageIndex('rigging-interview'));
    for (const step of arr(obj(project.plan).steps).map(obj).filter(step => ['bones', 'meshes', 'constraints', 'motion'].includes(String(step.id)))) {
      step.status = 'pending'; delete step.status_history;
    }
  });
  const value = await registerQuestion(root, 'motion');
  const opening = await open(root, ['--question', 'motion']);
  await page(root, opening.url, 0);
  const view = seedLegacyPicksPage(root);
  const before = snapshot(root);
  const beforePrivate = snapshot(jobPrivateRoot(root));

  const act = await view.act('interview-picks', 'interview-picks', value);
  const beforeUnIngestedJobState = snapshot(jobHostStateRoot(root));
  const unIngested = await cli(root, ['job', 'open', root, '--reviewer', 'synthetic-owner', '--role', 'owner', ...selector]);
  expect(unIngested.exit).toBe(1);
  expect(unIngested.stderr).toMatch(/^JOB_ASK_PENDING: /);
  expect(snapshot(root)).toEqual(before);
  expect(snapshot(jobPrivateRoot(root))).toEqual(beforePrivate);
  expect(snapshot(jobHostStateRoot(root))).toEqual(beforeUnIngestedJobState);

  const listed = await cli(root, ['job', 'acts', root, '--json', '--wait']);
  expectExit0(listed);
  const row = JSON.parse(listed.stdout).acts[0] as PendingJobAct;
  expect(row).toMatchObject({ actId: act.actId, kind: 'interview-picks', unavailable: { code: 'SIGNOFF_FROM_REVIEW_REMOVED' } });
  seedStoredInterviewPicksAnswer(root, act, { now: testClock.now() });

  const published = await cli(root, ['job', 'open', root, '--reviewer', 'synthetic-owner', '--role', 'owner', ...selector]);
  expectExit0(published);
  expect(published.stdout).toMatch(expected);
}, testTimeoutWithChild(60_000));

test('#740 a retained unanswered draft ask yields to another draft, while its finalized verdict still holds the target', () => {
  const root = "synthetic project's root";
  const selector = { kind: 'draft', id: 'earlier' } as const;
  const target = { kind: 'draft', id: 'next' } as const;
  const ask = { askId: 'ask', publicationId: 'pub', status: 'pending',
    subject: { kind: 'parts-verdict', draftId: selector.id }, source: { selector },
  } as unknown as PendingAskV3;
  const act = { jobId: 'job', actId: 'act', askId: 'ask', publicationId: 'pub', kind: 'parts-verdict',
    source: { selector }, value: { verdict: 'approved', issues: [], words: WORDS }, at: '2026-11-01T00:00:00Z',
  } as unknown as ActV3;
  expect(pendingJobAsksForTarget({}, [ask], [], root, target)).toEqual([]);
  expect(pendingJobAsksForTarget({}, [ask], [act], root, target).map(row => row.label))
    .toEqual(['parts-verdict earlier on draft earlier']);
  expect(pendingJobAsksForTarget({ review_acts: [{ jobId: 'job', actId: 'act' }] }, [ask], [act], root, target)).toEqual([]);
});
