import { expect, test } from 'bun:test';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { collectItems } from '../src/check.ts';
import { jobHash } from '../src/job-outbox.ts';
import { decodeReviewAct, decodeReviewResponse, reviewActFindings } from '../src/review-act.ts';
import { USAGE_EXIT } from '../src/refusal.ts';
import { stepHash } from '../src/step-hash.ts';
import type { JsonObject } from '../src/templates.ts';
import { checkProject, testClock } from './clock.ts';
import { seedStoredCheckpointSignoff } from './historical-checkpoint-fixture.ts';
import { dispatchCli } from './dispatch-cli.ts';
import { registerCleanup, projectAt, putProject, reviewVerdictReceipts, published, command } from './helpers/review-act.ts';

registerCleanup();

test('producer-bound rig verdict fetch commits once, preserves words, and unchanged replay reports its existing record', async () => {
  const { root, act } = await published();
  const before = projectAt(root);
  const first = await command(root, act.actId);
  expect(first.stderr).toBe(''); expect(first.exit).toBe(0);
  const bytes = readFileSync(join(root, 'project.json'));
  const project = projectAt(root);
  const receipt = reviewVerdictReceipts(project)[0]!;
  expect(JSON.parse(String(receipt.bytes))).toEqual(act);
  expect(receipt.sha256).toBe(jobHash(String(receipt.bytes)));
  const verdict = ((project.versions as JsonObject[])[0].verdicts as JsonObject[]).at(-1)!;
  expect(verdict.verbatim).toBe('[general]\n  Synthetic approval.\r\n');
  expect(verdict.by).toBe('user'); expect(verdict.at).toBe(act.at);
  expect(project.signoffs).toEqual(before.signoffs); expect(project.stage).toBe(before.stage);
  expect(reviewActFindings(project)).toEqual([]);
  expect(checkProject(root, project).refusals).toEqual([]);
  expect(checkProject(root, project).warnings).toEqual([]);
  const replay = await command(root, act.actId);
  expect(replay.exit).toBe(0); expect(replay.stdout).toBe(first.stdout);
  expect(readFileSync(join(root, 'project.json'))).toEqual(bytes);
});

test('review verdict ingestion skips earlier interview receipts in the same job', async () => {
  const { root, act } = await published();
  const project = projectAt(root);
  const answer = collectItems(project, { collection: null }).find(item => item.id === 'reference')!.raw as JsonObject;
  const choice = answer.choice as JsonObject;
  const binding = choice.set as JsonObject;
  const set = JSON.parse(readFileSync(join(root, String(binding.path)), 'utf8'));
  const interview = { schema: 'rig-review/act@2', kind: 'interview-picks', jobId: act.jobId,
    actId: 'interview-before-verdict', askId: 'interview-ask', publicationId: act.publicationId,
    at: answer.at, authority: act.authority,
    source: { ...act.source, optionSet: { id: set.id, sha256: binding.sha256 } },
    value: { questionId: 'reference', selections: (choice.picks as JsonObject[]).map(pick => ({
      itemId: pick.ask, optionId: pick.option_id, otherText: pick.other_text ?? null,
    })), note: choice.note ?? '' },
  };
  const bytes = JSON.stringify(interview);
  project.review_acts = [{ schema: 'rig-create/review-act@1', kind: 'interview-picks',
    jobId: act.jobId, actId: interview.actId, question: 'reference', bytes, sha256: jobHash(bytes),
    version_hash: jobHash(JSON.stringify(choice)) }];
  expect(reviewActFindings(project)).toEqual([]);
  putProject(root, project);
  const result = await command(root, act.actId);
  expect(result.stderr).toBe(''); expect(result.exit).toBe(0);
  const recorded = projectAt(root);
  expect(recorded.review_acts as JsonObject[]).toHaveLength(2);
  expect(reviewActFindings(recorded)).toEqual([]);
});

test('review verdict ingestion skips earlier checkpoint receipts in the same job', async () => {
  const { root, act } = await published();
  const project = projectAt(root);
  const signoffs = project.signoffs as JsonObject[];
  const index = signoffs.findIndex(signoff => typeof signoff.checkpoint === 'string');
  const signed = signoffs[index];
  const checkpoint = { schema: 'rig-review/act@2', kind: 'checkpoint', jobId: act.jobId,
    actId: 'checkpoint-before-verdict', askId: 'checkpoint-ask', publicationId: act.publicationId,
    at: signed.at, authority: act.authority,
    source: { ...act.source, plan: { steps: ((project.plan as JsonObject).steps as JsonObject[]).map(step => ({ id: step.id, hash: stepHash(step) })) } },
    value: { checkpointId: signed.checkpoint, planStepId: signed.checkpoint, outcome: 'pass', words: signed.verbatim },
  };
  signed.source = `review act ${act.jobId}/${checkpoint.actId}`;
  const bytes = JSON.stringify(checkpoint);
  const step = ((project.plan as JsonObject).steps as JsonObject[]).find(entry => entry.id === signed.checkpoint)!;
  project.review_acts = [...(project.review_acts as JsonObject[]), { schema: 'rig-create/review-act@1', kind: 'checkpoint',
    jobId: act.jobId, actId: checkpoint.actId, checkpoint: signed.checkpoint, signoff: index, bytes, sha256: jobHash(bytes), version_hash: stepHash(step) }];
  expect(reviewActFindings(project)).toEqual([]);
  putProject(root, project);
  const result = await command(root, act.actId);
  expect(result.stderr).toBe(''); expect(result.exit).toBe(0);
  expect(reviewActFindings(projectAt(root))).toEqual([]);
});

test('replay after a displayed source change refuses REVIEW_ACT_SOURCE_STALE with record bytes identical', async () => {
  const { root, act } = await published();
  expect((await command(root, act.actId)).exit).toBe(0);
  const before = readFileSync(join(root, 'project.json'));
  writeFileSync(join(root, act.source.model!.path), '{}\n');
  const replay = await command(root, act.actId);
  expect(replay.exit).toBe(1); expect(replay.stderr.trim()).toContain('REVIEW_ACT_SOURCE_STALE:');
  expect(readFileSync(join(root, 'project.json'))).toEqual(before);
});

test('API and act schemas, @1, enumerator range and unsupported kinds have distinct named refusals', async () => {
  const { act: native } = await published();
  const act = { ...native, schema: 'rig-review/act@3', value: { stage: 'rig-review', verdict: 'approved', words: 'Synthetic approval' } };
  for (const enumeratorVersion of ['3.0.0', '3.7.0', '4.0.0']) {
    expect(() => decodeReviewAct(JSON.stringify({ ...native, source: { ...native.source, parts: { ...native.source.parts, enumeratorVersion } } })))
      .toThrow(expect.objectContaining({ code: 'REVIEW_ACT_INVALID' }));
  }
  const response = (value: object, schema = 'rig-review/job-api@2') => JSON.stringify({ schema, verb: 'fetch-act', jobId: act.jobId, requestId: 'request', ok: true, value });
  expect(() => decodeReviewResponse(response(act, 'rig-review/job-api@1'), act.jobId, act.actId, 'request')).toThrow(expect.objectContaining({ code: 'REVIEW_API_SCHEMA_UNSUPPORTED' }));
  expect(() => decodeReviewAct(JSON.stringify({ ...act, schema: 'rig-review/act@1' }))).toThrow(expect.objectContaining({ code: 'REVIEW_ACT_SCHEMA_UNSUPPORTED' }));
  for (const enumeratorVersion of ['2.25.0', '2.36.0', '3.0.0', '3.7.0']) {
    expect(decodeReviewAct(JSON.stringify({ ...act, source: { ...act.source, parts: { ...act.source.parts, enumeratorVersion } } })).source.parts?.enumeratorVersion).toBe(enumeratorVersion);
  }
  for (const enumeratorVersion of ['2.24.9', '4.0.0', '2.25.0-beta.1', '3.7.0-beta.1', 'absent']) {
    expect(() => decodeReviewAct(JSON.stringify({ ...act, source: { ...act.source, parts: { ...act.source.parts, enumeratorVersion } } }))).toThrow(expect.objectContaining({ code: 'REVIEW_PARTS_ENUMERATOR_UNSUPPORTED' }));
  }
  expect(() => decodeReviewAct(JSON.stringify({ ...act, kind: 'signoff' }))).toThrow(expect.objectContaining({ code: 'REVIEW_ACT_KIND_MISMATCH' }));
});

test('competing human-value flags refuse before fetching or writing', async () => {
  const { root, act } = await published();
  const before = readFileSync(join(root, 'project.json'));
  for (const flag of ['--by', '--verdict', '--review', '--verbatim', '--verbatim-file', '--at', '--source', '--item', '--answers-feedback', '--ask', '--quote', '--value']) {
    const value = flag === '--answers-feedback' ? '1:0' : flag === '--ask' || flag === '--quote' ? 'a=b' : flag === '--value' ? 'a=null' : 'synthetic';
    const { stderr, code: exit } = dispatchCli(['review', '1', root, '--from-review', act.actId, flag, value], root);
    expect(exit).toBe(USAGE_EXIT);
    expect(stderr).toContain('NUMBERED_WRITER_REMOVED:');
    expect(readFileSync(join(root, 'project.json'))).toEqual(before);
  }
}, 30_000);

test('check detects tampered ledger bytes, verdict, duplicate identity and malformed records', async () => {
  const { root, act } = await published();
  expect((await command(root, act.actId)).exit).toBe(0);
  const project = projectAt(root);
  const entry = reviewVerdictReceipts(project)[0]!;
  entry.sha256 = '0'.repeat(64);
  expect(checkProject(root, project).refusals.map(f => f.code)).toContain('REVIEW_ACT_LEDGER_INVALID');
  entry.sha256 = jobHash(String(entry.bytes));
  (project.review_acts as JsonObject[]).push(structuredClone(entry));
  expect(reviewActFindings(project).map(f => f.code)).toContain('REVIEW_ACT_REPLAY_CONFLICT');
  project.review_acts = {};
  expect(reviewActFindings(project)[0].code).toBe('REVIEW_ACT_LEDGER_INVALID');
});

test('producer-bound post verdict uses the displayed post selector and keeps signoff and stage separate', async () => {
  const { root, act, n } = await published('4-direction-post', 2);
  const before = projectAt(root);
  const result = await command(root, act.actId, n);
  expect(result.stderr).toBe(''); expect(result.exit).toBe(0);
  const project = projectAt(root);
  const post = (project.versions as JsonObject[]).find(v => v.n === n)!;
  expect((post.verdicts as JsonObject[]).at(-1)!.review).toBe('direction-review');
  expect(project.signoffs).toEqual(before.signoffs); expect(project.stage).toBe(before.stage);
  expect(reviewActFindings(project)).toEqual([]);
});

test('version metadata changed before first ingest refuses with an acknowledged receipt and preserves bytes', async () => {
  const { root, act } = await published();
  const project = projectAt(root);
  (project.versions as JsonObject[])[0].changed = 'Synthetic metadata changed after publication';
  putProject(root, project);
  const before = readFileSync(join(root, 'project.json'));
  const result = await command(root, act.actId);
  expect(result.exit).toBe(1); expect(result.stderr.trim()).toContain('REVIEW_ACT_SOURCE_STALE:');
  expect(readFileSync(join(root, 'project.json'))).toEqual(before);
});

test('missing acknowledgment permits explicit bindings with a named ingest warning and pins later metadata', async () => {
  const { root, act } = await published();
  rmSync(join(root, '.rig-create-review/acknowledged-publications'), { recursive: true });
  const project = projectAt(root);
  (project.versions as JsonObject[])[0].changed = 'Synthetic metadata without retained acknowledgment';
  putProject(root, project);
  const result = await command(root, act.actId);
  expect(result.exit).toBe(0);
  expect(JSON.parse(result.stdout).warnings[0]).toStartWith('REVIEW_ACT_VERSION_UNVERIFIED:');
  const next = projectAt(root);
  (next.versions as JsonObject[])[0].changed = 'Synthetic later metadata change';
  putProject(root, next);
  const before = readFileSync(join(root, 'project.json'));
  const replay = await command(root, act.actId);
  expect(replay.stderr.trim()).toContain('REVIEW_ACT_SOURCE_STALE:');
  expect(readFileSync(join(root, 'project.json'))).toEqual(before);
});

test('a later unrelated signoff does not stale an act through projectHash provenance', async () => {
  const { root, act } = await published();
  const project = projectAt(root);
  seedStoredCheckpointSignoff(project, 'parts', 'assemble', { by: 'user', at: testClock.now(), verbatim: readFileSync(join(root, 'evidence/approval.txt'), 'utf8') });
  putProject(root, project);
  expect(jobHash(readFileSync(join(root, 'project.json')))).not.toBe(act.source.projectHash!);
  const result = await command(root, act.actId);
  expect(result.stderr).toBe(''); expect(result.exit).toBe(0);
  expect(JSON.parse(result.stdout).warnings).toBeUndefined();
});
