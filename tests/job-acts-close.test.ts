import { expect, test } from 'bun:test';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkProject } from '../src/check.ts';
import { arr, obj } from './fixtures.ts';
import { nextProject } from '../src/next.ts';
import { pendingJobActs } from '../src/job-acts.ts';
import { testClock } from './clock.ts';
import { JOB_BINDING_FILE, readWriterBinding } from '../src/job-outbox.ts';
import { type ActV3 } from '@rig-c/review/job-host';
import { reviewActTransport } from '../src/review-act.ts';
import { seedStoredInterviewPicks } from './historical-review-fixture.ts';
import { EXAMPLE_NOW } from '../scripts/example-time.ts';
import { testTimeoutWithChild } from './child-deadline.ts';
import { registerCleanup, WORDS, read, write, copy, cli, open, page, expectExit0, seedLegacyPicksPage } from './helpers/job-acts.ts';

registerCleanup();

test('#556 job close refuses un-ingested acts byte-identically, closes after ingest, and records discarded acts with a reason', async () => {
  testClock.set(EXAMPLE_NOW);
  const root = copy('0a-interview-options');
  const pickValue = {
    questionId: 'rig_type',
    selections: [{ itemId: 'rig_type', optionId: 'keep', otherText: null }],
    note: WORDS,
  };

  // 1. A job with no acts closes as before and leaves project.json byte-identical.
  const emptyOpen = await open(root, ['--question', 'rig_type']);
  const emptyBefore = readFileSync(join(root, 'project.json'));
  const emptyClose = await cli(root, ['job', 'close', root]);
  expectExit0(emptyClose);
  expect(emptyClose.stdout.trim()).toBe('job: closed');
  await emptyOpen.proc.exited;
  expect(readWriterBinding(root)).toBeNull();
  expect(readFileSync(join(root, 'project.json'))).toEqual(emptyBefore);

  // 2. An un-ingested finalized act refuses with JOB_ACTS_PENDING, names the act id and ingest command,
  // and leaves both the binding and project.json byte-identical; after ingest, close succeeds.
  const firstOpen = await open(root, ['--question', 'rig_type']);
  await page(root, firstOpen.url, 0);
  const firstView = seedLegacyPicksPage(root);
  const firstAct = await firstView.act('interview-picks', 'interview-picks', pickValue);
  const bindingPath = join(root, JOB_BINDING_FILE);
  const beforeBindingBytes = readFileSync(bindingPath);
  const beforeProjectBytes = readFileSync(join(root, 'project.json'));

  const refusedClose = await cli(root, ['job', 'close', root]);
  expect(refusedClose.exit).toBe(1);
  expect(refusedClose.stderr).toStartWith('JOB_ACTS_PENDING: ');
  expect(refusedClose.stderr).toContain(String(firstAct.actId));
  const [pending] = pendingJobActs(read(root), [firstAct as unknown as ActV3], root);
  expect(pending!.command).toBeNull();
  expect(pending!.unavailable?.code).toBe('SIGNOFF_FROM_REVIEW_REMOVED');
  expect(refusedClose.stderr).toContain(pending!.unavailable!.message);
  expect(readFileSync(bindingPath)).toEqual(beforeBindingBytes);
  expect(readFileSync(join(root, 'project.json'))).toEqual(beforeProjectBytes);

  seedStoredInterviewPicks(root, firstAct, { now: testClock.now(), checkProjectHash: true });
  const afterIngestClose = await cli(root, ['job', 'close', root]);
  expectExit0(afterIngestClose);
  expect(afterIngestClose.stdout.trim()).toBe('job: closed');
  await firstOpen.proc.exited;
  expect(readWriterBinding(root)).toBeNull();

  // 3. --discard-acts validates the reason and record through the check validator, records the dropped act ids, and closes.
  const discardRoot = copy('0a-interview-options');
  const secondOpen = await open(discardRoot, ['--question', 'rig_type']);
  await page(discardRoot, secondOpen.url, 0);
  const secondView = seedLegacyPicksPage(discardRoot);
  const droppedAct = await secondView.act('interview-picks', 'interview-picks', pickValue);
  const discardBindingPath = join(discardRoot, JOB_BINDING_FILE);
  const discardBeforeBinding = readFileSync(discardBindingPath);
  const discardBeforeProject = readFileSync(join(discardRoot, 'project.json'));

  const discardCommand = ['job', 'close', discardRoot, '--discard-acts'];
  const missingReason = await cli(discardRoot, [...discardCommand, '--by', 'agent']);
  expect(missingReason.exit).toBe(2);
  expect(missingReason.stderr).toContain('JOB_BINDING_INVALID:');
  expect(readFileSync(discardBindingPath)).toEqual(discardBeforeBinding);
  expect(readFileSync(join(discardRoot, 'project.json'))).toEqual(discardBeforeProject);

  // If the validator refuses review_acts, close refuses before writing project.json or tearing down the binding.
  const duplicateSeed = read(discardRoot);
  duplicateSeed.review_acts = [
    { schema: 'rig-create/review-act@1', kind: 'discarded', jobId: droppedAct.jobId, actId: 'dup-act', at: '2026-11-18T23:59:59Z', reason: 'first' },
    { schema: 'rig-create/review-act@1', kind: 'discarded', jobId: droppedAct.jobId, actId: 'dup-act', at: '2026-11-18T23:59:59Z', reason: 'second' },
  ];
  const legacy = { ...duplicateSeed, review_acts: arr(duplicateSeed.review_acts).slice(0, 1) };
  const legacyResult = checkProject(discardRoot, legacy, { now: testClock.now(), readOnly: true });
  expect(legacyResult.warnings.map(f => f.code)).toContain('REVIEW_ACT_DISCARD_ACTOR_LEGACY');
  expect(legacyResult.refusals.map(f => f.code)).not.toContain('REVIEW_ACT_LEDGER_INVALID');
  obj(arr(legacy.review_acts)[0]).at = '2026-11-19T00:00:00Z';
  expect(checkProject(discardRoot, legacy, { now: testClock.now(), readOnly: true }).refusals.map(f => f.code)).toContain('REVIEW_ACT_LEDGER_INVALID');
  obj(arr(legacy.review_acts)[0]).at = '2026-11-18T23:59:59Z';
  write(discardRoot, duplicateSeed);
  const invalidBeforeProject = readFileSync(join(discardRoot, 'project.json'));
  const refusedValidatorClose = await cli(discardRoot, [...discardCommand, 'Superseded by updated plan', '--by', 'agent']);
  expect(refusedValidatorClose.exit).toBe(1);
  expect(refusedValidatorClose.stderr).toStartWith('REVIEW_ACT_REPLAY_CONFLICT: ');
  expect(readFileSync(discardBindingPath)).toEqual(discardBeforeBinding);
  expect(readFileSync(join(discardRoot, 'project.json'))).toEqual(invalidBeforeProject);
  writeFileSync(join(discardRoot, 'project.json'), discardBeforeProject);

  const wordsFile = join(discardRoot, 'discard-words.txt');
  writeFileSync(wordsFile, WORDS);
  const saidAt = new Date(testClock.now() - 1000).toISOString();
  const relay = ['--owner-chat', wordsFile, '--said-at', saidAt, '--relayed-by', 'synthetic-operator'];
  const invalidRelay = await cli(discardRoot, [...discardCommand, '--by', 'agent', ...relay]);
  expect(invalidRelay.exit).toBe(1);
  expect(invalidRelay.stderr).toStartWith('OWNER_CHAT_INVALID: ');
  expect(readFileSync(discardBindingPath)).toEqual(discardBeforeBinding);
  expect(readFileSync(join(discardRoot, 'project.json'))).toEqual(discardBeforeProject);
  const discardedClose = await cli(discardRoot, [...discardCommand, '--by', 'synthetic-owner', ...relay]);
  expectExit0(discardedClose);
  expect(discardedClose.stdout.trim()).toBe('job: closed');
  await secondOpen.proc.exited;
  expect(readWriterBinding(discardRoot)).toBeNull();

  const recorded = read(discardRoot);
  expect(arr(recorded.review_acts)).toContainEqual({
    schema: 'rig-create/review-act@1',
    kind: 'discarded',
    jobId: droppedAct.jobId,
    actId: droppedAct.actId,
    at: expect.any(String),
    by: 'synthetic-owner',
    owner_words: WORDS,
    said_at: saidAt,
    relayed_by: 'synthetic-operator',
    source: 'owner chat, relayed',
  });
  expect(pendingJobActs(recorded, [droppedAct as unknown as ActV3], discardRoot)).toEqual([]);
  const reask = nextProject(discardRoot, testClock.now());
  expect(reask.refusals.filter(r => r.code === 'REVIEW_ACT_LEDGER_INVALID')).toEqual([]);
  expect(reask.moves).toContainEqual(expect.objectContaining({ role: 'agent', command: expect.stringContaining('job open') }));
  expect(reask.moves).toContainEqual(expect.objectContaining({
    role: 'human',
    command: null,
    act: expect.stringContaining('ask the owner in chat for interview.framing[rig_type]'),
  }));
  expect(reask.moves).toContainEqual(expect.objectContaining({
    role: 'human',
    command: expect.stringContaining('--owner-chat'),
  }));

  const thirdOpen = await open(discardRoot, ['--question', 'rig_type']);
  await page(discardRoot, thirdOpen.url, 0);
  const thirdView = seedLegacyPicksPage(discardRoot);
  const freshAct = await thirdView.act('interview-picks', 'interview-picks', pickValue);
  expect(freshAct.jobId).not.toBe(droppedAct.jobId);
  const beforeReplay = readFileSync(join(discardRoot, 'project.json'));
  const beforeReplayBinding = readFileSync(discardBindingPath);
  const replay = await cli(discardRoot, ['interview-answer', 'rig_type', discardRoot, '--from-review', String(droppedAct.actId)]);
  expect(replay.exit).toBe(2);
  expect(replay.stderr).toStartWith('rig-create: SIGNOFF_FROM_REVIEW_REMOVED: ');
  expect(() => reviewActTransport(discardRoot, String(droppedAct.actId))).toThrow(expect.objectContaining({ code: 'REVIEW_ACT_DISCARDED' }));
  expect(readFileSync(join(discardRoot, 'project.json'))).toEqual(beforeReplay);
  expect(readFileSync(discardBindingPath)).toEqual(beforeReplayBinding);
  expectExit0(await cli(discardRoot, [...discardCommand, 'Synthetic agent reason', '--by', 'agent']));
  expect(arr(read(discardRoot).review_acts)).toContainEqual(expect.objectContaining({
    jobId: freshAct.jobId, actId: freshAct.actId, by: 'agent', reason: 'Synthetic agent reason',
  }));
  await thirdOpen.proc.exited;
}, testTimeoutWithChild(30_000));
