import { afterEach, expect, test } from 'bun:test';
import { cpSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { EXAMPLE_ANCHOR } from '../scripts/example-time.ts';
import { checkProject, collectItems } from '../src/check.ts';
import { optionContext, OPTIONS_SPEC, sha256 } from '../src/choices.ts';
import { main } from '../src/cli.ts';
import { acknowledgePublication } from '../src/job-outbox.ts';
import { currentJobIdentity } from '../src/job-publication.ts';
import { Refusal } from '../src/refusal.ts';
import { assertActSubjectDeclared, type InterviewPicksAct } from '../src/review-act.ts';
import { assertInterviewRecordSignable } from '../src/signable.ts';
import { signoffCommand } from '../src/signoff.ts';
import type { JsonObject } from '../src/templates.ts';
import { root, cleanup, expectNoRetiredReview5Control } from './remedies-fixture.ts';

afterEach(cleanup);

test('#1157 REVIEW_ACT_TARGET_MISMATCH, REVIEW_ACT_SUBJECT_UNDECLARED, INTERVIEW_REASK_PENDING and SIGNOFF_REASK_PENDING remedies resolve with exit 0 via owner-chat writers', () => {
  const dir = realpathSync(root());
  cpSync(join(import.meta.dir, '../templates/example-current'), dir, { recursive: true });
  const now = EXAMPLE_ANCHOR + 120_000;
  const read = (): JsonObject => JSON.parse(readFileSync(join(dir, 'project.json'), 'utf8')) as JsonObject;

  // 1. REVIEW_ACT_TARGET_MISMATCH on assertInterviewRecordSignable -> signoff --owner-chat exits 0.
  let targetErr: Refusal | undefined;
  try {
    assertInterviewRecordSignable(read(), checkProject(dir, undefined, { now }));
  } catch (error) {
    targetErr = error as Refusal;
  }
  expect(targetErr?.code).toBe('REVIEW_ACT_TARGET_MISMATCH');
  expect(targetErr?.message).toContain('relay any owner chat sign-off for the current stage with rig-create signoff <stage>');
  expectNoRetiredReview5Control(targetErr!.message);

  const wordsFile = join(dir, 'owner-words.txt');
  writeFileSync(wordsFile, 'Looks great in chat.\n');
  const signRes = signoffCommand([
    'direction-review', dir, '--by', 'owner', '--owner-chat', wordsFile,
    '--said-at', new Date(now).toISOString(), '--relayed-by', 'example-agent',
  ], now + 1000);
  expect(signRes.exit).toBe(0);

  // 2. REVIEW_ACT_SUBJECT_UNDECLARED on assertActSubjectDeclared -> interview-answer --owner-chat exits 0.
  const identity = currentJobIdentity({ root: dir, stateDir: join(dir, 'state'), fingerprint: 'synthetic', reviewer: { id: 'owner', role: 'owner' } }, dir);
  acknowledgePublication({
    schema: 'rig-create/job-pending@1', root: dir, jobId: 'job-1', origin: 'http://127.0.0.1:43123',
    id: 'intent-1', identity, recordHash: '1'.repeat(64), versionHash: '1'.repeat(64),
    result: { kind: 'plan' }, failure: null,
  }, 'pub-1', 1, 'req-1', []);
  const undeclaredAct = {
    kind: 'interview-picks', jobId: 'job-1', actId: 'act-1', publicationId: 'pub-1',
    source: { optionSet: { id: 'reask-composition', sha256: '2'.repeat(64) } },
    value: { questionId: 'post_composition' },
  } as unknown as InterviewPicksAct;
  let undeclaredErr: Refusal | undefined;
  try {
    assertActSubjectDeclared(dir, undeclaredAct, 'interview.post.items[post_composition]');
  } catch (error) {
    undeclaredErr = error as Refusal;
  }
  expect(undeclaredErr?.code).toBe('REVIEW_ACT_SUBJECT_UNDECLARED');
  expect(undeclaredErr?.message).toContain('relay owner choices with rig-create interview-answer --owner-chat');
  expectNoRetiredReview5Control(undeclaredErr!.message);

  // 3. Register a pending re-ask at post-interview -> raises INTERVIEW_REASK_PENDING and SIGNOFF_REASK_PENDING -> resolve via interview-answer --owner-chat + signoff --owner-chat (both exit 0).
  const p = read();
  p.stage = 'post-interview';
  writeFileSync(join(dir, 'project.json'), `${JSON.stringify(p, null, 2)}\n`);
  const setRel = 'evidence/interview/reask-composition.json';
  const existingItem = collectItems(read(), { collection: null }).find(item => item.id === 'post_composition')!;
  const existingFragment = (existingItem.raw as JsonObject).value;
  const setBytes = `${JSON.stringify({
    schema: OPTIONS_SPEC, id: 'reask-composition', question: 'post_composition', stage: 'post-interview',
    drafted_by: 'agent', drafted_at: new Date(now + 2000).toISOString(),
    context: optionContext(read(), 'post-interview', now + 2000, dir),
    assembly: { rule: 'single' },
    asks: [{ id: 'post_composition', prompt: 'Confirm camera framing.', options: [
      { id: 'keep', kind: 'value', label: 'Keep framing', effect: 'Keep current framing.', fragment: existingFragment, recommended: true, reason: 'Matches scene.' },
      { id: 'alt', kind: 'value', label: 'Tighter framing', effect: 'Crop slightly.', fragment: existingFragment, recommended: false },
      { id: 'other', kind: 'other', label: 'Other', effect: 'Custom framing.', recommended: false },
      { id: 'auto', kind: 'auto', label: 'Delegate', effect: 'Ask the agent to decide.', recommended: false },
    ] }],
  }, null, 2)}\n`;
  writeFileSync(join(dir, setRel), setBytes);
  expect(main(['interview-options', 'post_composition', dir, '--file', setRel], now + 2000)).toBe(0);

  const reaskReport = checkProject(dir, undefined, { now: now + 3000 });
  const reaskWarn = reaskReport.warnings.find(w => w.code === 'INTERVIEW_REASK_PENDING')!;
  expect(reaskWarn).toBeDefined();
  expect(reaskWarn.message).toContain('relay the pick with rig-create interview-answer post_composition --owner-chat');
  expectNoRetiredReview5Control(reaskWarn.message);

  let signReaskErr: Refusal | undefined;
  try {
    signoffCommand(['post-interview', dir, '--by', 'owner', '--owner-chat', wordsFile,
      '--said-at', new Date(now + 3000).toISOString(), '--relayed-by', 'example-agent'], now + 3000);
  } catch (error) {
    signReaskErr = error as Refusal;
  }
  expect(signReaskErr?.code).toBe('SIGNOFF_REASK_PENDING');
  expect(signReaskErr?.message).toContain('relay the owner\'s pick with rig-create interview-answer post_composition --owner-chat before signing');
  expectNoRetiredReview5Control(signReaskErr!.message);

  // Run the named remedies: interview-answer --owner-chat (exit 0), then signoff --owner-chat (exit 0).
  writeFileSync(wordsFile, 'Keep the framing.\n');
  const ansExit = main([
    'interview-answer', 'post_composition', dir, '--set', setRel, '--sha256', sha256(Buffer.from(setBytes)),
    '--pick', 'post_composition=keep', '--by', 'owner', '--owner-chat', wordsFile,
    '--said-at', new Date(now + 4000).toISOString(), '--relayed-by', 'example-agent',
  ], now + 4000);
  expect(ansExit).toBe(0);

  const signPostExit = main([
    'signoff', 'post-interview', dir, '--by', 'owner', '--owner-chat', wordsFile,
    '--said-at', new Date(now + 5000).toISOString(), '--relayed-by', 'example-agent',
  ], now + 5000);
  expect(signPostExit).toBe(0);
  expect(checkProject(dir, undefined, { now: now + 6000 }).warnings.filter(w => w.code === 'INTERVIEW_REASK_PENDING')).toEqual([]);
});
