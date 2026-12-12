import { expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { repinNumberedCopy } from '../scripts/check-example-numbered.ts';
import { optionContext } from '../src/choices.ts';
import { recordCommand } from '../src/record.ts';
import { stageAdoptedCompose } from '../src/adopted-compose.ts';
import type { ActV3, JobCommentOnlyAct, JobDisplayReceipt, JobOwnerHost, JobResult } from '@rig-c/review/job-host';
import { attachCandidateHost, candidateHostBinding } from '../src/candidate-host.ts';
import { CANDIDATE_PROOF_FILE } from '../src/candidate-proof.ts';
import { listCandidateActs } from '../src/candidate-runtime.ts';
import { candidateBatchPaths, candidateOptionPaths, CANDIDATE_STORAGE_PATH } from '../src/candidate-storage.ts';
import { checkProject } from '../src/check.ts';
import { currentRigFileBinding, sha256 } from '../src/current.ts';
import { objects } from '../src/direction.ts';
import type { NextReport } from '../src/next.ts';
import { shellWord } from '../src/shell-word.ts';
import { openCreateJob } from '../src/job-host.ts';
import { jobPrivateRoot, readWriterBinding, writePrivateJson } from '../src/job-outbox.ts';
import { candidateAttachFailure } from '../src/job-runtime.ts';
import { SOURCE_CONDITION_FLAG } from '../src/job-writer.ts';
import { fetchReviewAct } from '../src/review-act.ts';
import type { JsonObject } from '../src/templates.ts';
import { candidateFixture, CANDIDATE_QUESTION, CANDIDATE_SET_PATH } from './candidate-fixture.ts';
import {
  commentOverHttp, finalizeComment, NOW, openArgs, question, record, retirementProject, REVIEWER, runCli, stageRecord, standingQuestion, startCli, TIMEOUT_MS, TIMING, type TraceRow,
} from './candidate-retirement-fixture.ts';
import { runChild } from './child-deadline.ts';
import { arr, obj } from './fixtures.ts';
import { tempDir, treeDigest } from './helpers.ts';

const NOTES = ['Keep the baseline framing.', 'Compare this framing against the baseline.'];
const closeArgs = (root: string) => ['candidate', 'close', root, '--question', CANDIDATE_QUESTION];
const traceRows = (path: string) => readFileSync(path, 'utf8').trim().split('\n').map(line => JSON.parse(line) as TraceRow);
const storage = (root: string) => join(root, CANDIDATE_STORAGE_PATH);

async function startBatch(root: string, trace: string, count = 2, args = openArgs(root), mode: 'prepared' | 'hold-compose' = 'prepared') {
  const child = startCli(root, args, mode, trace);
  // Bound startup without expiring the live listener while the test is using it.
  const startup = setTimeout(() => child.kill(), TIMEOUT_MS);
  const reader = child.stdout.getReader();
  const stderr = new Response(child.stderr).text();
  const decoder = new TextDecoder();
  let stdout = '';
  try {
    while (stdout.split('\n').length <= count) {
      const chunk = await reader.read();
      if (chunk.done) throw Error(`candidate open exited ${await child.exited}: ${await stderr}`);
      stdout += decoder.decode(chunk.value, { stream: true });
    }
    // The runtime prints the links while it still holds the candidate lock.
    const lock = join(storage(root), '.lock');
    while (existsSync(lock)) {
      if (child.exitCode !== null) throw Error(`candidate open exited ${child.exitCode} before releasing its lock: ${await stderr}`);
      await Bun.sleep(10);
    }
  } catch (error) {
    child.kill();
    await Promise.all([child.exited, stderr]);
    throw error;
  } finally {
    clearTimeout(startup);
    reader.releaseLock();
  }
  return {
    stdout,
    get exitCode() { return child.exitCode; },
    async stop() {
      if (child.exitCode === null) child.kill();
      await Promise.all([child.exited, stderr]);
    },
  };
}

async function candidateHosts(root: string) {
  const rows = candidateBatchPaths(storage(root)).flatMap(candidateOptionPaths);
  const attached: JobOwnerHost[] = [];
  try {
    for (const row of rows) {
      const binding = candidateHostBinding(row);
      if (!binding) throw Error('Expected a durable candidate host binding');
      const host = await attachCandidateHost(row, binding);
      if (!host) throw Error('Expected a live candidate host');
      attached.push(host);
    }
    return attached;
  } catch (error) {
    for (const host of attached) host.stop();
    throw error;
  }
}

async function collectComment(host: JobOwnerHost, text: string) {
  const act = await finalizeComment(host, text);
  const { jobId, fetchCapability } = host.session.writerGrant();
  const { bytes } = await fetchReviewAct({ actId: act.actId, jobId, fetchCapability, kind: 'comments', origin: host.origin });
  return { act, bytes, text };
}

function expectOrdinaryComment(root: string, evidence: { act: JobCommentOnlyAct; bytes?: string; text: string }) {
  expect(evidence.act.at).toBe(new Date(NOW).toISOString());
  const project = record(root);
  const receipts = objects(project.review_acts).filter(row => row.jobId === evidence.act.jobId && row.actId === evidence.act.actId);
  expect(receipts).toHaveLength(1);
  const receipt = receipts[0]!;
  const bytes = evidence.bytes ?? JSON.stringify(evidence.act);
  expect(receipt).toMatchObject({ schema: 'rig-create/review-act@1', kind: 'comments', bytes, sha256: sha256(Buffer.from(bytes)) });
  const source = `review act ${evidence.act.jobId}/${evidence.act.actId}`;
  const comments = objects(project.comments).filter(row => row.source === source);
  expect(comments).toEqual([objects(project.comments)[Number(receipt.comment)]!]);
  const selector = evidence.act.source.selector;
  if (selector?.kind !== 'candidate') throw Error('Expected attested candidate selector');
  expect(comments[0]).toMatchObject({
    source, at: evidence.act.at, by: 'user', comments: [{ text: evidence.text }], record: null,
    subject: {
      kind: 'candidate', set_sha256: selector.setSha256, ask_id: selector.askId, option_id: selector.optionId,
      receipt_sha256: selector.receipt.sha256,
    },
  });
  const actSource = evidence.act.source;
  const { model, direction } = actSource;
  if (!model || !direction || !('files' in actSource) || !actSource.files) {
    throw Error('Expected a candidate package act with playback files and publication seals');
  }
  const playback = [model, direction].map(({ path, sha256 }) => ({ path, sha256 }));
  const receiptSeal = { path: 'candidate.json', sha256: selector.receipt.sha256 };
  const digest = /^[a-f0-9]{64}$/;
  expect(actSource.files).toEqual([
    playback[0],
    { path: 'build/skeleton.png', sha256: expect.stringMatching(digest) },
    receiptSeal,
    { path: 'review.json', sha256: expect.stringMatching(digest) },
    playback[1],
  ]);
  const [, atlasSeal, , reviewSeal] = actSource.files.map(({ path, sha256 }) => ({ path, sha256 }));
  expect(comments[0]?.saw).toEqual([...playback, atlasSeal, receiptSeal, reviewSeal]);
}

function standingSnapshot(root: string, standing: JobOwnerHost) {
  return {
    url: standing.ownerUrl,
    declaration: record(root).review_job,
    status: standing.session.status(),
    files: treeDigest(jobPrivateRoot(root)),
  };
}

async function expectStanding(root: string, standing: JobOwnerHost, before: ReturnType<typeof standingSnapshot>) {
  expect(standingSnapshot(root, standing)).toEqual(before);
  const response = await fetch(standing.ownerUrl, { signal: AbortSignal.timeout(1000) });
  expect(response.status).toBe(200);
  await response.body?.cancel();
}

async function expectListenerClosed(origin: string, jobId: string) {
  let status: number | undefined;
  try {
    const response = await fetch(`${origin}/jobs/${jobId}/`, { signal: AbortSignal.timeout(1000) });
    status = response.status;
    await response.body?.cancel();
  } catch (error) {
    expect(error).toMatchObject({ code: 'ECONNREFUSED' });
    return;
  }
  expect(status).toBe(404);
}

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

const actions = [
  ['pick', '#1171 candidate pick drains finalized comments and leaves the question host untouched'],
  ['set replacement', '#1171 candidate set replacement drains finalized comments and leaves the question host untouched'],
  ['close', '#1171 candidate close drains finalized comments and leaves the question host untouched'],
] as const;

for (const [action, name] of actions) {
  test(name, async () => {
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
  }, TIMEOUT_MS);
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

test('#1264 candidate pick refuses before writing, then a finalized same-host resend clears and drains', async () => {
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
}, TIMEOUT_MS);

test('#1264 explicit discard records the refused candidate submit on the stored answer', async () => {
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
}, TIMEOUT_MS);

test('#1264 candidate pick warns and keeps the listener when a submit is refused after preflight', async () => {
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
}, TIMEOUT_MS);

test('#1171 candidate close retries a stale generation and drains the late finalized comment', async () => {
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
}, TIMEOUT_MS);

const sourceChanges = [
  ['rig', 'model', '#1171 record rig retires candidates bound to the replaced model and retains finalized comments'],
  ['rig', 'rig-check', '#1171 record rig retires candidates when a sealed rig input changes with the same model'],
  ['motion', 'frames', '#1171 record motion retires candidates bound to the replaced frame set and retains finalized comments'],
] as const;

for (const [kind, change, name] of sourceChanges) {
  test(name, async () => {
    const f = retirementProject();
    const { root } = f;
    const standing = await standingQuestion(root);
    let batch: Awaited<ReturnType<typeof startBatch>> | undefined;
    const hosts: JobOwnerHost[] = [];
    try {
      const before = standingSnapshot(root, standing);
      const projectBefore = record(root);
      const model = 'check/build/skeleton.model.json';
      const pending = question(root, CANDIDATE_QUESTION);
      batch = await startBatch(root, join(root, 'open-trace'));
      hosts.push(...await candidateHosts(root));
      const comments = [];
      for (const [i, host] of hosts.entries()) comments.push(await collectComment(host, NOTES[i]!));
      expect(comments).toHaveLength(2);

      const args = stageRecord(root, kind, change);
      const stagedTrace = join(root, 'staged-trace');
      expect(await runCli(root, openArgs(root), 'prepared', stagedTrace)).toEqual({ exit: 0, stdout: batch.stdout, stderr: '' });
      expect(existsSync(stagedTrace)).toBe(false);
      expect(record(root)).toEqual(projectBefore);

      if (kind === 'rig') {
        const staged = treeDigest(join(root, 'outputs/rig.next'));
        expect(await runCli(root, args)).toEqual({ exit: 1, stdout: '', stderr: expect.stringContaining('INTERVIEW_OPTIONS_STALE') });
        expect(record(root)).toEqual(projectBefore);
        expect(treeDigest(join(root, 'outputs/rig.next'))).toEqual(staged);
        expect(candidateBatchPaths(storage(root))).toHaveLength(1);

        // Exercise the successful writer with the stale context already carried.
        // The pending option binding and the published candidate proofs stay byte-identical.
        const carried = structuredClone(projectBefore);
        obj(obj(carried.current).rig).at = new Date(NOW - 1).toISOString();
        f.write('project.json', carried);
        expect(checkProject(root, undefined, { now: NOW }).refusals
          .filter(finding => finding.code === 'INTERVIEW_OPTIONS_STALE')).toHaveLength(2);
      }
      const result = await runCli(root, args);
      expect(result.exit).toBe(0);
      expect(result.stderr).toMatch(/^rig-create: WARN PROJECT_NOT_IN_GIT:[^\n]+\n?$/);
      const projectAfter = record(root);
      const output = obj(projectAfter.current)[kind]!;
      expect(output).toEqual(JSON.parse(result.stdout));
      expect(obj(output).files_sha256).not.toBe(obj(obj(projectBefore.current)[kind]).files_sha256);
      const beforeModel = currentRigFileBinding(projectBefore, model);
      const afterModel = currentRigFileBinding(projectAfter, model);
      if (change === 'model') expect(afterModel?.sha256).not.toBe(beforeModel?.sha256);
      else expect(afterModel).toEqual(beforeModel);
      expect(question(root, CANDIDATE_QUESTION)).toEqual(pending);
      expect(candidateBatchPaths(storage(root))).toEqual([]);
      for (const host of hosts) await expectListenerClosed(host.origin, host.session.jobId);
      for (const comment of comments) expectOrdinaryComment(root, comment);
      expect(objects(projectAfter.comments)).toHaveLength(2);
      expect(objects(projectAfter.review_acts)).toHaveLength(2);
      await expectStanding(root, standing, before);
      if (kind === 'rig') {
        const reopen = await runCli(root, openArgs(root), 'prepared', join(root, 'stale-reopen-trace'));
        expect(reopen).toEqual({ exit: 1, stdout: '', stderr: expect.stringContaining('INTERVIEW_OPTIONS_STALE') });
      } else {
        const fresh = await startBatch(root, join(root, 'fresh-motion-trace'));
        try {
          expect(fresh.stdout).not.toEqual(batch.stdout);
          const rows = candidateBatchPaths(storage(root)).flatMap(candidateOptionPaths);
          expect(rows).toHaveLength(2);
          for (const row of rows) expect(JSON.parse(readFileSync(join(row, CANDIDATE_PROOF_FILE), 'utf8')))
            .toMatchObject({ motionSha256: obj(output).files_sha256 });
        } finally { await fresh.stop(); }
      }
    } finally {
      for (const host of hosts) host.stop();
      await batch?.stop();
      standing.stop();
    }
  }, TIMEOUT_MS);
}

test('#1171 identical rig and motion re-records preserve live candidate links and finalized comments', async () => {
  const { root } = retirementProject();
  const batch = await startBatch(root, join(root, 'open-trace'));
  const hosts: JobOwnerHost[] = [];
  try {
    const [path] = candidateBatchPaths(storage(root));
    expect(traceRows(join(root, 'open-trace')).filter(row => row.event === 'opened')).toHaveLength(2);
    hosts.push(...await candidateHosts(root));
    const comment = await collectComment(hosts[0]!, NOTES[0]!);
    const digest = treeDigest(path!);
    for (const kind of ['rig', 'motion'] as const) {
      const before = obj(obj(record(root).current)[kind]);
      // Live post options also bind the rig record's provenance, so replay it exactly.
      const by = kind === 'rig' ? String(before.built_by) : 'synthetic-rerecord';
      const now = kind === 'rig' ? Date.parse(String(before.at)) : NOW;
      const result = await runCli(root, stageRecord(root, kind, undefined, by), undefined, undefined, now);
      expect(result.stderr).toContain('PROJECT_NOT_IN_GIT');
      expect(result.exit).toBe(0);
      const output = JSON.parse(result.stdout);
      if (kind === 'rig') expect(output).toEqual(before);
      else expect(output).toMatchObject({ files_sha256: before.files_sha256, built_by: by });
      expect(candidateBatchPaths(storage(root))).toEqual([path]);
      expect(treeDigest(path!)).toEqual(digest);
      expect(record(root).review_acts).toBeUndefined();
    }
    const trace = join(root, 'reuse-trace');
    expect(await runCli(root, openArgs(root), 'prepared', trace)).toEqual({ exit: 0, stdout: batch.stdout, stderr: '' });
    expect(existsSync(trace)).toBe(false);
    expect(await runCli(root, closeArgs(root))).toEqual({ exit: 0, stdout: '', stderr: '' });
    expectOrdinaryComment(root, comment);
  } finally {
    for (const host of hosts) host.stop();
    await batch.stop();
  }
}, TIMEOUT_MS);

test('an identical re-record keeps an unstamped earlier-release rig node and its signoff', async () => {
  const { root } = candidateFixture({ legacyTiming: true });
  const before = obj(obj(record(root).current).rig);
  expect(Object.hasOwn(before, 'parts_publication_required')).toBe(false);
  const at = Date.parse(String(before.at));
  const findings = () => {
    const { refusals, warnings } = checkProject(root, undefined, { now: at });
    return { refusals, warnings };
  };
  const checked = findings();
  const result = await runCli(root, stageRecord(root, 'rig', undefined, String(before.built_by)), undefined, undefined, at);
  expect(result.exit, result.stderr).toBe(0);
  const after = obj(obj(record(root).current).rig);
  expect(JSON.stringify(after)).toBe(JSON.stringify(before));
  expect(findings()).toEqual(checked);
}, TIMEOUT_MS);

test('a changed re-record of an unstamped earlier-release rig still stales its signoff', async () => {
  const { root } = candidateFixture({ legacyTiming: true });
  const before = obj(obj(record(root).current).rig);
  expect(Object.hasOwn(before, 'parts_publication_required')).toBe(false);
  const bytes = readFileSync(join(root, 'project.json'));
  const result = await runCli(root, stageRecord(root, 'rig', 'model', String(before.built_by)), undefined, undefined, Date.parse(String(before.at)));
  expect(result.exit).not.toBe(0);
  expect(result.stderr).toContain('SIGNOFF_TARGET_STALE');
  expect(readFileSync(join(root, 'project.json'))).toEqual(bytes);
}, TIMEOUT_MS);

test('an identical re-record of an unstamped earlier-release rig a minute later is a new stamped node and its signoff stays valid', async () => {
  const { root } = candidateFixture({ legacyTiming: true });
  const before = obj(obj(record(root).current).rig);
  expect(Object.hasOwn(before, 'parts_publication_required')).toBe(false);
  const rigSignoffs = () => arr(record(root).signoffs).map(obj)
    .filter(row => (row.target as { subject?: unknown } | null)?.subject === 'current.rig');
  const signed = rigSignoffs();
  expect(signed).toHaveLength(1);
  const later = Date.parse(String(before.at)) + 60_000;
  const result = await runCli(root, stageRecord(root, 'rig', undefined, String(before.built_by)), undefined, undefined, later);
  expect(result.exit, result.stderr).toBe(0);
  // As on main and in 3.0.0, a later identical write is a new record with the new time; this release stamps it.
  const after = obj(obj(record(root).current).rig);
  expect(after.at).toBe(new Date(later).toISOString());
  expect(after.parts_publication_required).toBe(true);
  expect(after.files_sha256).toBe(before.files_sha256);
  expect(rigSignoffs()).toEqual(signed);
  const { refusals, warnings } = checkProject(root, undefined, { now: later });
  expect([...refusals, ...warnings].map(finding => finding.code)).not.toContain('SIGNOFF_TARGET_STALE');
}, TIMEOUT_MS);

test('#1171 record motion refuses during candidate compose and retry drains both live batches', async () => {
  const f = retirementProject(true);
  const { root } = f;
  const standing = await standingQuestion(root);
  let first: Awaited<ReturnType<typeof startBatch>> | undefined;
  let waiting: Promise<Awaited<ReturnType<typeof startBatch>> | undefined> | undefined;
  let openError: unknown;
  const trace = join(root, 'held-trace');
  const hosts: JobOwnerHost[] = [];
  try {
    const before = standingSnapshot(root, standing);
    first = await startBatch(root, join(root, 'open-trace'));
    const args = stageRecord(root, 'motion', 'frames');
    const original = readFileSync(join(root, 'project.json'));
    const current = treeDigest(join(root, 'outputs/motion'));
    const staged = treeDigest(join(root, 'outputs/motion.next'));
    waiting = startBatch(root, trace, 1, openArgs(root, TIMING, String(f.timing.id)), 'hold-compose')
      .catch(error => { openError = error; return undefined; });
    const deadline = performance.now() + 4000;
    while (!existsSync(trace) && !openError && performance.now() < deadline) await Bun.sleep(20);
    expect(traceRows(trace).map(row => row.event)).toEqual(['compose']);

    expect(await runCli(root, args)).toEqual({ exit: 1, stdout: '', stderr: expect.stringContaining('JOB_WRITE_BUSY') });
    expect(readFileSync(join(root, 'project.json'))).toEqual(original);
    expect(treeDigest(join(root, 'outputs/motion'))).toEqual(current);
    expect(treeDigest(join(root, 'outputs/motion.next'))).toEqual(staged);

    writeFileSync(`${trace}.release`, '');
    if (!(await waiting)) throw openError;
    hosts.push(...await candidateHosts(root));
    expect(hosts).toHaveLength(3);
    const comments = [];
    for (const host of hosts) comments.push(await collectComment(host, NOTES[0]!));
    const result = await runCli(root, args);
    expect(result.exit).toBe(0);
    expect(result.stderr).toMatch(/^rig-create: WARN PROJECT_NOT_IN_GIT:[^\n]+\n?$/);
    expect(candidateBatchPaths(storage(root))).toEqual([]);
    for (const host of hosts) await expectListenerClosed(host.origin, host.session.jobId);
    for (const comment of comments) expectOrdinaryComment(root, comment);
    expect(objects(record(root).review_acts)).toHaveLength(3);
    await expectStanding(root, standing, before);
  } finally {
    for (const host of hosts) host.stop();
    writeFileSync(`${trace}.release`, '');
    await (await waiting)?.stop();
    await first?.stop();
    standing.stop();
  }
}, TIMEOUT_MS);

test('#1171 candidate open reuses the same links and a partial publish failure exposes none', async () => {
  const f = retirementProject(true);
  const { root } = f;
  const standing = await standingQuestion(root);
  const batches: Awaited<ReturnType<typeof startBatch>>[] = [];
  try {
    const before = standingSnapshot(root, standing);
    const projectBytes = readFileSync(join(root, 'project.json'));
    const retained = await startBatch(root, join(root, 'timing-trace'), 1, openArgs(root, TIMING, String(f.timing.id)));
    batches.push(retained);
    const [retainedBatch] = candidateBatchPaths(storage(root));
    const retainedDigest = treeDigest(retainedBatch!);
    const [retainedJob] = traceRows(join(root, 'timing-trace')).filter(row => row.event === 'opened');

    const failedTrace = join(root, 'failed-trace');
    const failed = await runCli(root, openArgs(root), 'reject-second', failedTrace);
    expect(failed).toMatchObject({ exit: 1, stdout: '', stderr: expect.stringContaining('JOB_CANDIDATE_RECEIPT_MISMATCH') });
    const effects = traceRows(failedTrace);
    const opened = effects.filter(row => row.event === 'opened');
    expect(opened).toHaveLength(2);
    const [first, second] = opened.map(row => row.jobId);
    expect(new Set([first, second, retainedJob!.jobId, standing.session.jobId]).size).toBe(4);
    expect(effects.filter(row => row.event === 'publish').map(row => [row.jobId, row.code])).toEqual([
      [first, 'ok'], [second, 'JOB_CANDIDATE_RECEIPT_MISMATCH'],
    ]);
    expect(effects.filter(row => row.event === 'close').map(row => [row.jobId, row.code]).sort()).toEqual([
      [first, 'ok'], [second, 'ok'],
    ].sort());
    expect(candidateBatchPaths(storage(root))).toEqual([retainedBatch]);
    expect(treeDigest(retainedBatch!)).toEqual(retainedDigest);
    for (const row of opened) await expectListenerClosed(row.origin!, row.jobId!);
    const live = await fetch(new URL(retained.stdout.trim().split(' ').at(-1)!), { signal: AbortSignal.timeout(1000) });
    expect(live.status).toBe(200);
    await live.body?.cancel();
    expect(readFileSync(join(root, 'project.json'))).toEqual(projectBytes);
    await expectStanding(root, standing, before);

    const trace = join(root, 'fresh-trace');
    const fresh = await startBatch(root, trace);
    batches.push(fresh);
    expect(traceRows(trace).filter(row => row.event === 'publish').map(row => row.code)).toEqual(['ok', 'ok']);
    const urls = fresh.stdout.trim().split('\n').map(line => new URL(line.split(' ').at(-1)!));
    expect(urls).toHaveLength(2);
    for (const url of urls) {
      expect(url.search).toBe('?lang=en');
      expect(url.hash).toMatch(/^#cap=.+$/);
      const response = await fetch(url, { signal: AbortSignal.timeout(1000) });
      expect(response.status).toBe(200);
      await response.body?.cancel();
    }
    const publicationRows = candidateBatchPaths(storage(root)).find(path => path !== retainedBatch)!;
    const digest = treeDigest(publicationRows);
    const replayTrace = join(root, 'replay-trace');
    const next = await runCli(root, ['next', root, '--json']);
    expect(next.exit, next.stderr).toBe(0);
    const offered = (JSON.parse(next.stdout) as NextReport).moves.find(move => move.command?.startsWith('rig-create candidate open '));
    const args = openArgs(root);
    expect(offered?.command?.replace("'<reviewer>'", shellWord(args[8]!))).toBe(`rig-create ${args.map(shellWord).join(' ')}`);
    expect(await runCli(root, args, 'prepared', replayTrace)).toEqual({ exit: 0, stdout: fresh.stdout, stderr: '' });
    expect(existsSync(replayTrace)).toBe(false);
    expect(treeDigest(publicationRows)).toEqual(digest);
    expect(readFileSync(join(root, 'project.json'))).toEqual(projectBytes);
    await expectStanding(root, standing, before);
  } finally {
    for (const batch of batches.reverse()) await batch.stop();
    standing.stop();
  }
}, TIMEOUT_MS);

test('#1171 candidate open verifies a check retained only in adopted rig registration', async () => {
  const root = join(tempDir(), 'project');
  cpSync(join(import.meta.dir, '../templates/example-remesh'), root, { recursive: true });
  repinNumberedCopy(root);
  const recordPath = join(root, 'project.json');
  const original = record(root);
  delete original.amendments;
  writeFileSync(recordPath, JSON.stringify(original));
  for (const kind of ['rig', 'motion']) {
    expect(recordCommand([kind, root, '--adopt'], NOW).exit).toBe(0);
  }
  const project = record(root);
  expect(obj(obj(project.current).rig)).toMatchObject({ adopted: { version: 3 } });
  expect(obj(obj(project.current).rig)).not.toHaveProperty('report');
  expect(currentRigFileBinding(project, 'check/check.json')).toBeUndefined();
  expect(stageAdoptedCompose([root]).exit).toBe(0);

  const path = 'evidence/interview/adopted-candidate.json';
  const set = candidateFixture().read(CANDIDATE_SET_PATH);
  set.context = optionContext(project, 'post-interview', NOW, root);
  set.drafted_at = new Date(NOW).toISOString();
  const option = objects(objects(set.asks)[0]!.options).find(option => option.id === 'alternative')!;
  // Keep a second answer choice without a preview, so the report can change after the only compose.
  delete obj(option.fragment).compose;
  const bytes = JSON.stringify(set);
  writeFileSync(join(root, path), bytes);
  const item = objects(obj(obj(project.interview).post).items).find(item => item.id === CANDIDATE_QUESTION)!;
  item.pending_options = { path, sha256: sha256(bytes) };
  writeFileSync(recordPath, JSON.stringify(project));
  const before = readFileSync(recordPath);
  const checkOutput = join(root, 'outputs/direction/check');
  mkdirSync(join(root, 'outputs/direction'), { recursive: true });
  cpSync(join(import.meta.dir, '../templates/example-current/outputs/direction/check'), checkOutput, { recursive: true });

  const trace = join(root, 'adopted-open.trace');
  const batch = await startBatch(root, trace, 1);
  try {
    expect(traceRows(trace).filter(row => row.event === 'publish').map(row => row.code)).toEqual(['ok']);
    expect(batch.stdout).toMatch(/http:\/\/127\.0\.0\.1:/);
    expect(readFileSync(recordPath)).toEqual(before);
    expect(await runCli(root, closeArgs(root))).toEqual({ exit: 0, stdout: '', stderr: '' });
  } finally { await batch.stop(); }

  const refusalTrace = join(root, 'adopted-refusal.trace');
  const refused = await runCli(root, openArgs(root), 'change-adopted-check', refusalTrace);
  expect(refused.exit).toBe(1);
  expect(refused.stderr).toMatch(/^rig-create: CANDIDATE_RECEIPT_MISMATCH:/m);
  expect(refused.stdout).toBe('');
  expect(traceRows(refusalTrace).map(row => row.event)).toEqual(['compose']);
  expect(readFileSync(recordPath)).toEqual(before);
}, TIMEOUT_MS);

test('#1171 next shows a recorded candidate comment while its package is live', async () => {
  const { root } = retirementProject();
  const project = record(root);
  const interview = obj(project.interview);
  interview.step_plans = objects(interview.step_plans).filter(plan => plan.step !== 'direction');
  writeFileSync(join(root, 'project.json'), JSON.stringify(project));
  const batch = await startBatch(root, join(root, 'comment-status-trace'));
  const hosts: JobOwnerHost[] = [];
  try {
    hosts.push(...await candidateHosts(root));
    expect(hosts).toHaveLength(2);
    const { act } = await collectComment(hosts[0]!, 'The head is cut off.');
    const now = Date.parse(act.at) + 1;
    const run = (args: string[]) => runCli(root, args, undefined, undefined, now);
    const next = async (): Promise<NextReport> => {
      const result = await run(['next', root, '--json']);
      expect(result).toMatchObject({ exit: 0, stderr: '' });
      const report = JSON.parse(result.stdout) as NextReport;
      expect(report.refusals).toEqual([expect.objectContaining({ code: 'INTERVIEW_INCOMPLETE',
        field: 'interview.post.items[post_composition].guide' })]);
      return report;
    };

    const beforeComment = await next();
    const ingestCommand = `rig-create comment --from-review ${act.actId} ${shellWord(root)} --candidate-job ${act.jobId}`;
    expect(beforeComment.moves).toContainEqual(expect.objectContaining({ field: 'comments', runnable_command: ingestCommand }));
    const ingest = await run(['comment', root, '--candidate-job', act.jobId, '--from-review', act.actId, '--json']);
    expect(ingest).toMatchObject({ exit: 0, stderr: '' });
    const field = (JSON.parse(ingest.stdout) as { comment: string }).comment;
    const live = await next();
    expect(live.comments).toEqual([expect.objectContaining({ status: 'current', closed: false })]);
    expect(live.moves.filter(move => move.field !== field)).toEqual(beforeComment.moves.filter(move => move.field !== 'comments'));

    const row = candidateBatchPaths(storage(root)).flatMap(candidateOptionPaths)
      .find(path => candidateHostBinding(path)?.jobId === act.jobId)!;
    for (const { path } of live.comments![0]!.saw) {
      const shadow = join(root, path);
      mkdirSync(dirname(shadow), { recursive: true });
      cpSync(join(row, 'package', path), shadow, { errorOnExist: true, force: false });
    }

    // #1630: the printed closure must be runnable for the candidate Review act.
    const moves = live.moves.filter(move => move.field === field);
    const close = ['comment', '--close', '0', root, '--act-sha256', live.comments![0]!.act_sha256!];
    const command = `rig-create ${close.map(shellWord).join(' ')}`;
    const changed = moves.find(move => move.command?.includes(' --after '));
    if (changed) {
      // A same-named project file is unrelated to the published package.
      const { path } = act.source.model!;
      const file = join(root, path);
      const bytes = Buffer.concat([readFileSync(file), Buffer.from('\n')]);
      writeFileSync(file, bytes);
      const binding = `${path}=${sha256(bytes)}`;
      expect(changed.command?.replace("'<path>=<sha256>'", shellWord(binding)))
        .toBe(`${command} --after ${shellWord(binding)}`);
      const before = readFileSync(join(root, 'project.json'));
      const printed = await run([...close, '--after', binding]);
      expect(readFileSync(join(root, 'project.json'))).toEqual(before);
      throw Error(`next offered --after for a candidate: exit ${printed.exit}, ${printed.stderr.trim()}`);
    }
    expect(moves.map(move => move.command)).toEqual([`${command} --no-change --reason '<reason>'`]);
    expect(moves[0]!.act).toBe('If the comment asks for no change, record why the output was kept.'
      + ' An owner reply can be added with --answers-comment <act-sha256> --by <owner> --owner-chat <file> --said-at <ISO> --relayed-by <operator>.'
      + " If the comment asks for a change, relay the owner's words as the Other answer for that question with rig-create interview-answer <question> … --pick '<question>=other' --other …, then run next for the redraft."
      + ' Answering retires this candidate and marks this comment earlier.');

    expect(await run(closeArgs(root))).toEqual({ exit: 0, stdout: '', stderr: '' });
    const retired = await next();
    expect(retired.comments).toEqual([expect.objectContaining({ status: 'earlier', closed: false })]);
    expect(retired.moves.some(move => move.field === field)).toBe(false);

    const closed = await run([...close, '--no-change', '--reason', 'The published preview was kept for comparison.']);
    expect(closed).toMatchObject({ exit: 0, stderr: '' });
    expect((await next()).comments).toEqual([expect.objectContaining({ status: 'earlier', closed: true })]);
  } finally {
    for (const host of hosts) host.stop();
    await batch.stop();
  }
}, TIMEOUT_MS);

async function ingestGeneralReviewComment(root: string, target: string[], words: string, sourceBinding: object) {
  const host = await openCreateJob(root, REVIEWER, NOW, undefined, target[0] === '--question');
  try {
    const opened = await runCli(root, ['job', 'open', root, '--reviewer', REVIEWER.id, '--role', REVIEWER.role, ...target]);
    expect(opened).toMatchObject({ exit: 0, stderr: '' });
    const { publication, generation } = host.session.status();
    if (!publication) throw Error('Expected a published Review page');
    const { publicationId, source } = publication;
    const pageId = randomUUID();
    const post = async <T>(route: string, body: object): Promise<T> => {
      const response = await fetch(`${host.origin}/jobs/${host.session.jobId}/ui/${route}`, {
        method: 'POST', body: JSON.stringify(body), redirect: 'error', signal: AbortSignal.timeout(5000),
        headers: { Origin: host.origin, 'Content-Type': 'application/json', 'X-Review-Capability': host.session.hostCredentials().ui },
      });
      const reply = await response.json() as JobResult<T>;
      if (!reply.ok) throw Error(`Review ${route} refused: ${response.status} ${reply.error.code}`);
      expect(response.status).toBe(200);
      return reply.value;
    };
    const { displayedNonce } = await post<JobDisplayReceipt>('displayed', { publicationId, pageId, sourceHash: source.sourceHash });
    const act = await post<ActV3>('acts', {
      kind: 'comments', publicationId, pageId, displayedNonce, expectedGeneration: generation,
      submissionId: randomUUID(), value: { comments: [{ text: words }] },
    });
    expect(act).toMatchObject({ kind: 'comments', source: sourceBinding, value: { comments: [{ text: words }] } });
    const now = Math.max(NOW, Date.parse(act.at)) + 1;
    const ingested = await runCli(root, ['comment', root, '--from-review', act.actId, '--json'], undefined, undefined, now);
    expect(ingested).toMatchObject({ exit: 0, stderr: '' });
    expect(JSON.parse(ingested.stdout)).toMatchObject({ comment: 'comments[0]' });
    const next = async () => {
      const result = await runCli(root, ['next', root, '--json'], undefined, undefined, now);
      expect(result.exit, result.stderr).toBe(0);
      return JSON.parse(result.stdout) as NextReport;
    };
    return { act, initial: await next(), next, now };
  } finally {
    host.stop();
  }
}

test('#1635 a general option-set comment records Other and closes using the printed keep move', async () => {
  const scratch = realpathSync(tempDir());
  const root = join(scratch, 'project');
  const seed = join(import.meta.dir, '../templates/example-chain/checkpoints/0a-interview-options');
  const initialized = await runCli(scratch, ['init', root, '--no-install', '--owner-language', 'en',
    '--painting', join(seed, 'inputs/painting.png'), '--origin', 'Synthetic geometric painting.', '--projects-root', scratch]);
  expect(initialized).toMatchObject({ exit: 0, stderr: '' });

  const setPath = 'evidence/interview/rig_type.json';
  mkdirSync(dirname(join(root, setPath)), { recursive: true });
  const set = JSON.parse(readFileSync(join(seed, setPath), 'utf8')) as JsonObject;
  const setBytes = JSON.stringify({ ...set, drafted_at: new Date(NOW).toISOString(), context: optionContext(record(root), 'interview', NOW, root) });
  writeFileSync(join(root, setPath), setBytes);
  const binding = { path: setPath, sha256: sha256(Buffer.from(setBytes)) };
  const registered = await runCli(root, ['interview-options', 'rig_type', root, '--file', setPath]);
  expect(registered).toMatchObject({ exit: 0, stderr: '' });
  expect(JSON.parse(registered.stdout)).toEqual(binding);

  const words = 'Please offer an overhead view of the character.';
  const { act, initial, next, now } = await ingestGeneralReviewComment(root, ['--question', 'rig_type'], words, {
    selection: { kind: 'option-set', questionId: 'rig_type', setId: set.id }, optionSetFile: binding,
  });
  const field = 'comments[0]';
  const expectedOther = `rig-create interview-answer rig_type ${shellWord(root)} --set ${setPath} --sha256 ${binding.sha256}`
    + " --pick 'rig_type=other' --other 'rig_type=<words file>' --by '<owner>' --owner-chat '<words file>' --said-at '<ISO>' --relayed-by '<operator>'";
  expect(initial.comments).toEqual([expect.objectContaining({ comment: 0, closed: false, act_sha256: expect.stringMatching(/^[a-f0-9]{64}$/) })]);
  const keep = `rig-create comment --close 0 ${shellWord(root)} --act-sha256 ${initial.comments![0]!.act_sha256} --no-change --reason '<reason>'`;
  const commentMoves = (report: NextReport) => report.moves.filter(move => move.field === field);
  expect(commentMoves(initial)).toEqual([{ role: 'agent', field, awaits: field, command: keep, act: expect.stringContaining('displayed options') }]);
  const otherCommand = commentMoves(initial)[0]!.act.split('\n').at(-1)!;
  expect(otherCommand).toBe(expectedOther);
  expect(commentMoves(initial)[0]!.act).not.toContain('--after');

  const entry = [process.execPath, SOURCE_CONDITION_FLAG, join(import.meta.dir, 'cli-at.ts'), new Date(now).toISOString()].map(shellWord).join(' ');
  const executePrinted = async (command: string) => {
    const result = await runChild(['bash', '-c', `rig-create() { ${entry} "$@"; }\n${command}`], { cwd: root, timeoutMs: TIMEOUT_MS });
    expect(result).toMatchObject({ code: 0, stderr: '' });
  };
  const wordsFile = 'owner words.txt';
  writeFileSync(join(root, wordsFile), words);
  await executePrinted(otherCommand.replace("'rig_type=<words file>'", shellWord(`rig_type=${wordsFile}`))
    .replace("'<words file>'", shellWord(wordsFile)).replace("'<owner>'", 'owner')
    .replace("'<ISO>'", shellWord(act.at)).replace("'<operator>'", 'operator'));
  expect(question(root, 'rig_type').answer).toMatchObject({ owner_words: words,
    choice: { set: binding, picks: [{ ask: 'rig_type', option_id: 'other', other_text: words }] },
  });

  const followUp = commentMoves(await next());
  expect(followUp).toEqual([{ role: 'agent', field, awaits: field, command: keep,
    act: expect.stringContaining('An Other answer is already recorded for this option set.'),
  }]);
  expect(followUp[0]!.act).not.toContain('rig-create interview-answer');
  const openFindings = () => {
    const { refusals, warnings } = checkProject(root, undefined, { now });
    return [...refusals, ...warnings].filter(finding => finding.code === 'OUTPUT_COMMENT_OPEN');
  };
  expect(openFindings()).toEqual([expect.objectContaining({ path: field })]);
  await executePrinted(followUp[0]!.command!.replace("'<reason>'", shellWord("The owner's words went to Other.")));
  const closed = await next();
  expect(closed.comments).toEqual([expect.objectContaining({ comment: 0, closed: true })]);
  expect(commentMoves(closed)).toEqual([]);
  expect(openFindings()).toEqual([]);
}, TIMEOUT_MS);

test('#1635 a general comment on a recorded rig still offers both output closures', async () => {
  const root = realpathSync(tempDir());
  cpSync(join(import.meta.dir, '../templates/example-current'), root, { recursive: true });
  const { initial: report } = await ingestGeneralReviewComment(root, ['--current', 'rig'], 'Please adjust the torso.', {
    selector: { kind: 'current', output: 'rig' }, optionSet: null,
  });
  const close = `rig-create comment --close 0 ${shellWord(root)} --act-sha256 ${report.comments![0]!.act_sha256}`;
  const moves = report.moves.filter(move => move.field === 'comments[0]');
  expect(moves.map(move => move.command)).toEqual([
    `${close} --after '<path>=<sha256>'`,
    `${close} --no-change --reason '<reason>'`,
  ]);
  expect(moves[1]!.act).toContain('why the output was kept');
}, TIMEOUT_MS);

test('#1209 job acts lists and imports finalized candidate comments after candidate open stops', async () => {
  const { root } = retirementProject();
  const batch = await startBatch(root, join(root, 'stopped-open-trace'));
  const hosts: JobOwnerHost[] = [];
  try {
    expect(readWriterBinding(root)).toBeNull();
    hosts.push(...await candidateHosts(root));
    expect(hosts).toHaveLength(2);
    const comment = await collectComment(hosts[0]!, NOTES[0]!);
    const closedOrigins = hosts.map(host => ({ origin: host.origin, jobId: host.session.jobId }));
    while (hosts.length) hosts.pop()!.stop();
    await batch.stop();

    const rows = candidateBatchPaths(storage(root)).flatMap(candidateOptionPaths);
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      const binding = candidateHostBinding(row)!;
      expect(typeof binding.origin).toBe('string');
      expect(typeof binding.jobId).toBe('string');
      const hostRecord = JSON.parse(readFileSync(join(row, 'state/job-ui', `${binding.jobId}.json`), 'utf8')) as { pid: number };
      expect(() => process.kill(hostRecord.pid, 0)).toThrow(expect.objectContaining({ code: 'ESRCH' }));
    }
    for (const { origin, jobId } of closedOrigins) await expectListenerClosed(origin, jobId);

    const listed = await runCli(root, ['job', 'acts', '.', '--json']);
    const now = Date.parse(comment.act.at) + 1;
    const imported = await runCli(root, [
      'comment', '.', '--candidate-job', comment.act.jobId, '--from-review', comment.act.actId, '--json',
    ], undefined, undefined, now);
    const direct = await listCandidateActs(root, record(root));

    const expectedAct = expect.objectContaining({
      actId: comment.act.actId,
      publicationId: comment.act.publicationId,
      kind: 'comments',
      args: ['comment', root, '--candidate-job', comment.act.jobId, '--from-review', comment.act.actId],
    });
    expect({ exit: listed.exit, stderr: listed.stderr }).toEqual({ exit: 0, stderr: '' });
    expect(JSON.parse(listed.stdout)).toEqual({
      jobId: expect.any(String),
      acts: [expectedAct],
      ingested: [],
      asked: 0,
    });
    expect({ exit: imported.exit, stderr: imported.stderr }).toEqual({ exit: 0, stderr: '' });
    expect(JSON.parse(imported.stdout)).toMatchObject({ comment: 'comments[0]', corrections: 0 });
    expectOrdinaryComment(root, comment);
    expect(direct).toEqual({ jobId: expect.any(String), acts: [] });
  } finally {
    for (const host of hosts) host.stop();
    await batch.stop();
  }
}, TIMEOUT_MS);

test('#1216 job acts reports JOB_HOST_ATTACH_REFUSED when a candidate host binding cannot attach', async () => {
  const { root } = retirementProject();
  const batch = await startBatch(root, join(root, 'mismatched-open-trace'));
  try {
    expect(readWriterBinding(root)).toBeNull();
    const projectBytes = readFileSync(join(root, 'project.json'));
    const rows = candidateBatchPaths(storage(root)).flatMap(candidateOptionPaths);
    expect(rows).toHaveLength(2);
    const binding = candidateHostBinding(rows[0]!)!;
    const hostFile = join(rows[0]!, 'host.json');
    const savedHost = readFileSync(hostFile);
    let mismatched = randomUUID();
    while (mismatched === binding.jobId) mismatched = randomUUID();
    writePrivateJson(hostFile, { ...binding, jobId: mismatched });

    const refused = await runCli(root, ['job', 'acts', '.', '--json']);
    expect(refused.exit).toBe(1);
    expect(refused.stdout).toBe('');
    expect(refused.stderr).toMatch(/^JOB_HOST_ATTACH_REFUSED: scratch\/candidates:/);
    expect(refused.stderr).not.toContain('JOB_PUBLISH_PENDING');
    expect(refused.stderr).toContain('candidate close');
    expect(readFileSync(join(root, 'project.json'))).toEqual(projectBytes);

    const mapped = candidateAttachFailure(
      Object.assign(Error('private producer text'), { code: 'JOB_HOST_ATTACH_REFUSED', reason: 'private-reason', phase: 'private-phase' }),
      'synthetic-project',
    );
    expect(mapped?.code).toBe('JOB_HOST_ATTACH_REFUSED');
    expect(mapped?.message).not.toContain('private producer text');
    expect(mapped?.message).not.toContain('private-reason');
    expect(mapped?.message).not.toContain('private-phase');
    expect(candidateAttachFailure(
      Object.assign(Error('private producer text'), { code: 'JOB_HOST_REUSE_MISMATCH' }),
      'synthetic-project',
    )).toBeUndefined();

    writeFileSync(hostFile, savedHost, { mode: 0o600 });
    expect(await runCli(root, closeArgs(root))).toEqual({ exit: 0, stdout: '', stderr: '' });
  } finally {
    await batch.stop();
  }
}, TIMEOUT_MS);
