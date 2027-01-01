import { expect } from 'bun:test';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { JobOwnerHost } from '@rig-c/review/job-host';
import { candidateBatchPaths } from '../src/candidate-storage.ts';
import { objects } from '../src/direction.ts';
import { fetchReviewAct } from '../src/review-act.ts';
import { CANDIDATE_QUESTION, CANDIDATE_SET_PATH } from './candidate-fixture.ts';
import {
  commentOverHttp, NOW, question, record, retirementProject, runCli, standingQuestion, TIMING,
} from './candidate-retirement-fixture.ts';
import {
  candidateHosts, closeArgs, collectComment, expectListenerClosed, expectOrdinaryComment, expectStanding,
  NOTES, standingSnapshot, startBatch, storage, traceRows,
} from './candidate-retirement-support.ts';
import { obj } from './fixtures.ts';
import { treeDigest } from './helpers.ts';

function withoutComments(project: ReturnType<typeof record>) {
  const copy = structuredClone(project);
  delete copy.comments;
  delete copy.review_acts;
  return copy;
}

function pickArgs({ root, binding }: ReturnType<typeof retirementProject>) {
  const words = join(root, 'owner-words.txt');
  writeFileSync(words, 'Use the baseline composition.');
  return ['interview-answer', CANDIDATE_QUESTION, root, '--set', CANDIDATE_SET_PATH, '--sha256', binding.sha256,
    '--pick', `${CANDIDATE_QUESTION}=keep`, '--by', 'owner', '--owner-chat', words,
    '--said-at', new Date(NOW).toISOString(), '--relayed-by', 'synthetic-relay'];
}

function expectPicked({ root, binding }: ReturnType<typeof retirementProject>) {
  const item = question(root, CANDIDATE_QUESTION);
  expect(item.pending_options).toBeUndefined();
  expect(item.guide).toMatchObject({ owner_words: 'Use the baseline composition.',
    choice: { set: binding, picks: [{ ask: CANDIDATE_QUESTION, option_id: 'keep' }] } });
  return obj(item.guide);
}

export async function drainCommentsOnAction(action: 'pick' | 'set replacement' | 'close') {
  const f = retirementProject();
  const { root } = f;
  const standing = await standingQuestion(root);
  const hosts: JobOwnerHost[] = [];
  let batch: Awaited<ReturnType<typeof startBatch>> | undefined;
  try {
    const before = standingSnapshot(root, standing);
    const projectFile = join(root, 'project.json');
    const projectBytes = readFileSync(projectFile);
    const projectBefore = record(root);
    const setsBefore = treeDigest(join(root, 'evidence/interview'));
    const timingBefore = question(root, TIMING);
    batch = await startBatch(root, join(root, 'open-trace'));
    expect(readFileSync(projectFile)).toEqual(projectBytes);

    hosts.push(...await candidateHosts(root));
    expect(hosts).toHaveLength(2);
    const comments = [];
    for (const [i, host] of hosts.entries()) comments.push(await collectComment(host, NOTES[i]!));
    expect(comments.map(comment => comment.act.source.selector)).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'candidate', askId: CANDIDATE_QUESTION, optionId: 'keep', setSha256: f.binding.sha256 }),
      expect.objectContaining({ kind: 'candidate', askId: CANDIDATE_QUESTION, optionId: 'alternative', setSha256: f.binding.sha256 }),
    ]));
    expect(readFileSync(projectFile)).toEqual(projectBytes);

    let args = closeArgs(root);
    let replacement: ReturnType<typeof f.write> | undefined;
    if (action === 'pick') {
      args = pickArgs(f);
    } else if (action === 'set replacement') {
      replacement = f.write('evidence/interview/replacement.json', { ...f.composition, id: 'replacement-composition' });
      setsBefore.set('replacement.json', replacement.sha256);
      args = ['interview-options', CANDIDATE_QUESTION, root, '--file', replacement.path];
    }

    const result = await runCli(root, args);
    expect({ exit: result.exit, stderr: result.stderr }).toEqual({ exit: 0, stderr: '' });
    expect(candidateBatchPaths(storage(root))).toEqual([]);
    for (const { origin, session } of hosts) await expectListenerClosed(origin, session.jobId);
    for (const comment of comments) expectOrdinaryComment(root, comment);
    expect(objects(record(root).comments)).toHaveLength(2);
    expect(objects(record(root).review_acts)).toHaveLength(2);

    const updated = question(root, CANDIDATE_QUESTION);
    if (action === 'pick') {
      expectPicked(f);
    } else if (action === 'set replacement') {
      expect(updated.pending_options).toEqual(replacement!);
      expect(updated.guide).toBeNull();
    } else {
      expect(withoutComments(record(root))).toEqual(projectBefore);
    }
    expect(question(root, TIMING)).toEqual(timingBefore);
    expect(treeDigest(join(root, 'evidence/interview'))).toEqual(setsBefore);
    await expectStanding(root, standing, before);

    const after = readFileSync(projectFile);
    expect(await runCli(root, closeArgs(root))).toEqual({ exit: 0, stdout: '', stderr: '' });
    const { jobId, actId } = comments[0]!.act;
    const replay = await runCli(root, ['comment', root, '--candidate-job', jobId, '--from-review', actId, '--json']);
    expect(replay.exit).toBe(0);
    expect(JSON.parse(replay.stdout)).toMatchObject({ replayed: true });
    expect(readFileSync(projectFile)).toEqual(after);
  } finally {
    for (const host of hosts) host.stop();
    await batch?.stop();
    standing.stop();
  }
}

const REFUSED_SUBMIT = 'JOB_GENERATION_STALE';
const SUBMIT_REFUSAL = 'CANDIDATE_REVIEW_SUBMIT_REFUSED';
const RETRY_NOTE = 'Keep the baseline framing, including the café sign.';

async function expectRefusedSubmit(submission: Awaited<ReturnType<typeof commentOverHttp>>) {
  const result = await submission.refuse();
  expect(result).toMatchObject({ status: 409, reply: { ok: false, error: { code: REFUSED_SUBMIT } } });
  return result.bytes;
}

async function expectCandidateListenersAlive(hosts: JobOwnerHost[]) {
  for (const host of hosts) {
    const response = await fetch(host.ownerUrl, { signal: AbortSignal.timeout(1000), redirect: 'error' });
    expect(response.status).toBe(200);
    await response.body?.cancel();
  }
}

export async function pickRefusesUntilSameHostResend() {
  const f = retirementProject();
  const { root } = f;
  const args = pickArgs(f);
  const projectFile = join(root, 'project.json');
  const original = readFileSync(projectFile);
  const batch = await startBatch(root, join(root, 'open-trace'));
  const hosts: JobOwnerHost[] = [];
  try {
    const batches = candidateBatchPaths(storage(root));
    expect(batches).toHaveLength(1);
    hosts.push(...await candidateHosts(root));
    expect(hosts).toHaveLength(2);
    const alternative = hosts.find(host => {
      const selector = host.session.status().publication?.source.selector;
      return selector?.kind === 'candidate' && selector.optionId === 'alternative';
    });
    if (!alternative) throw Error('Expected the unpicked candidate listener');
    const earlierComment = await collectComment(alternative, 'A note finalized before the refusal.');
    const submission = await commentOverHttp(alternative, RETRY_NOTE);
    await expectRefusedSubmit(submission);
    const otherHost = hosts.find(host => host !== alternative)!;
    const otherComment = await collectComment(otherHost, NOTES[0]!);

    const refused = await runCli(root, args);
    expect(refused).toMatchObject({ exit: 1, stdout: '', stderr: expect.stringContaining(SUBMIT_REFUSAL) });
    expect(readFileSync(projectFile)).toEqual(original);
    expect(candidateBatchPaths(storage(root))).toEqual(batches);
    await expectCandidateListenersAlive(hosts);
    expect(batch.exitCode).toBeNull();

    const resent = await submission.submit();
    expect(resent.status).toBe(200);
    if (!resent.reply.ok || resent.reply.value.kind !== 'comments') throw Error('Expected a finalized comment from the same listener');
    const act = resent.reply.value;
    expect(act).toMatchObject({ jobId: submission.jobId, publicationId: submission.publicationId });
    const { bytes } = await fetchReviewAct({ actId: act.actId, jobId: act.jobId, kind: 'comments', origin: alternative.origin,
      fetchCapability: alternative.session.writerGrant().fetchCapability });
    expect(readFileSync(projectFile)).toEqual(original);

    expect(await runCli(root, args)).toMatchObject({ exit: 0, stderr: '' });
    expect(expectPicked(f).candidate_submit_discards).toBeUndefined();
    expectOrdinaryComment(root, { act, bytes, text: RETRY_NOTE });
    expectOrdinaryComment(root, earlierComment);
    expectOrdinaryComment(root, otherComment);
    expect(objects(record(root).review_acts)).toHaveLength(3);
    expect(objects(record(root).comments)).toHaveLength(3);
    expect(candidateBatchPaths(storage(root))).toEqual([]);
    for (const host of hosts) await expectListenerClosed(host.origin, host.session.jobId);
  } finally {
    for (const host of hosts) host.stop();
    await batch.stop();
  }
}

export async function pickRecordsExplicitDiscard() {
  const f = retirementProject();
  const { root } = f;
  const reason = 'Owner confirmed that the refused preview note can be discarded.';
  const args = [...pickArgs(f), '--discard-refused-candidate-submit', reason];
  const batch = await startBatch(root, join(root, 'open-trace'));
  const hosts: JobOwnerHost[] = [];
  try {
    hosts.push(...await candidateHosts(root));
    expect(hosts).toHaveLength(2);
    const submission = await commentOverHttp(hosts[0]!, RETRY_NOTE);
    const bytes = await expectRefusedSubmit(submission);

    const result = await runCli(root, args);
    expect(result.exit).toBe(0);
    expect(result.stderr).not.toContain(SUBMIT_REFUSAL);
    const discards = objects(expectPicked(f).candidate_submit_discards);
    expect(discards).toHaveLength(1);
    const observedAt = discards[0]!.observed_at;
    if (typeof observedAt !== 'string') throw Error('Expected the recorded refusal time');
    expect(Number.isFinite(Date.parse(observedAt))).toBe(true);
    expect(new Date(observedAt).toISOString()).toBe(observedAt);
    expect(discards[0]).toMatchObject({
      option: submission.optionId, job_id: submission.jobId, publication_id: submission.publicationId,
      code: REFUSED_SUBMIT, route: '/jobs/:jobId/ui/acts', bytes, observed_at: observedAt,
      reason, by: 'synthetic-relay', at: new Date(NOW).toISOString(),
    });
    expect(JSON.parse(result.stdout).candidate_submit_discards).toEqual(discards);
    expect(objects(record(root).review_acts)).toEqual([]);
    expect(objects(record(root).comments)).toEqual([]);
    expect(candidateBatchPaths(storage(root))).toEqual([]);
    for (const host of hosts) await expectListenerClosed(host.origin, host.session.jobId);
  } finally {
    for (const host of hosts) host.stop();
    await batch.stop();
  }
}

export async function pickWarnsAfterPreflightRefusal() {
  const f = retirementProject();
  const { root } = f;
  const args = pickArgs(f);
  const sweepTrace = join(root, 'before-sweep');
  const batch = await startBatch(root, join(root, 'open-trace'));
  const hosts: JobOwnerHost[] = [];
  let pick: ReturnType<typeof runCli> | undefined;
  try {
    const batches = candidateBatchPaths(storage(root));
    expect(batches).toHaveLength(1);
    hosts.push(...await candidateHosts(root));
    expect(hosts).toHaveLength(2);
    const host = hosts[0]!;
    const submission = await commentOverHttp(host, RETRY_NOTE);
    pick = runCli(root, args, 'hold-sweep', sweepTrace);
    const deadline = performance.now() + 4000;
    while (!existsSync(sweepTrace) && performance.now() < deadline) await Bun.sleep(10);
    expect(existsSync(sweepTrace)).toBe(true);
    expect(expectPicked(f).candidate_submit_discards).toBeUndefined();
    const saved = readFileSync(join(root, 'project.json'));
    await expectRefusedSubmit(submission);
    writeFileSync(`${sweepTrace}.release`, '');

    const result = await pick;
    expect(result.exit).toBe(0);
    expect(result.stderr).toMatch(/\bWARN\s+CANDIDATE_REVIEW_SUBMIT_REFUSED:/);
    expect(JSON.parse(result.stdout)).toEqual(expectPicked(f));
    expect(readFileSync(join(root, 'project.json'))).toEqual(saved);
    expect(candidateBatchPaths(storage(root))).toEqual(batches);
    await expectCandidateListenersAlive([host]);
    expect(batch.exitCode).toBeNull();
  } finally {
    writeFileSync(`${sweepTrace}.release`, '');
    await pick;
    for (const host of hosts) host.stop();
    await batch.stop();
  }
}

export async function closeRetriesStaleGeneration() {
  const { root } = retirementProject();
  const before = record(root);
  const batch = await startBatch(root, join(root, 'open-trace'));
  const hosts: JobOwnerHost[] = [];
  try {
    hosts.push(...await candidateHosts(root));
    const initiallyFinal = await collectComment(hosts[0]!, 'First finalized framing note.');
    const trace = join(root, 'close-trace');
    expect(await runCli(root, closeArgs(root), 'close-race', trace)).toEqual({ exit: 0, stdout: '', stderr: '' });
    for (const host of hosts) {
      const jobId = host.session.jobId;
      const route = traceRows(trace).filter(row => row.jobId === jobId);
      expect(route.map(row => [row.event, row.code])).toEqual([
        ['late-comment', undefined], ['close', 'JOB_GENERATION_STALE'], ['close', 'ok'],
      ]);
      expect(route[2]!.generation).toBe(route[1]!.generation! + 1);
      expectOrdinaryComment(root, { act: route[0]!.act!, text: 'Late finalized framing note.' });
      await expectListenerClosed(host.origin, jobId);
    }
    expectOrdinaryComment(root, initiallyFinal);
    expect(objects(record(root).comments)).toHaveLength(3);
    expect(objects(record(root).review_acts)).toHaveLength(3);
    expect(withoutComments(record(root))).toEqual(before);
    expect(candidateBatchPaths(storage(root))).toEqual([]);
  } finally {
    for (const host of hosts) host.stop();
    await batch.stop();
  }
}
