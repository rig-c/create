import { expect } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { JobCommentOnlyAct, JobOwnerHost } from '@rig-c/review/job-host';
import { attachCandidateHost, candidateHostBinding } from '../src/candidate-host.ts';
import { candidateBatchPaths, candidateOptionPaths, CANDIDATE_STORAGE_PATH } from '../src/candidate-storage.ts';
import { sha256 } from '../src/current.ts';
import { objects } from '../src/direction.ts';
import { jobPrivateRoot } from '../src/job-outbox.ts';
import { fetchReviewAct } from '../src/review-act.ts';
import { CANDIDATE_QUESTION } from './candidate-fixture.ts';
import { finalizeComment, NOW, openArgs, record, startCli, TIMEOUT_MS, type TraceRow } from './candidate-retirement-fixture.ts';
import { treeDigest } from './helpers.ts';

export const NOTES = ['Keep the baseline framing.', 'Compare this framing against the baseline.'];
export const closeArgs = (root: string) => ['candidate', 'close', root, '--question', CANDIDATE_QUESTION];
export const traceRows = (path: string) => readFileSync(path, 'utf8').trim().split('\n').map(line => JSON.parse(line) as TraceRow);
export const storage = (root: string) => join(root, CANDIDATE_STORAGE_PATH);

export async function startBatch(root: string, trace: string, count = 2, args = openArgs(root), mode: 'prepared' | 'hold-compose' = 'prepared') {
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

export async function candidateHosts(root: string) {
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

export async function collectComment(host: JobOwnerHost, text: string) {
  const act = await finalizeComment(host, text);
  const { jobId, fetchCapability } = host.session.writerGrant();
  const { bytes } = await fetchReviewAct({ actId: act.actId, jobId, fetchCapability, kind: 'comments', origin: host.origin });
  return { act, bytes, text };
}

export function expectOrdinaryComment(root: string, evidence: { act: JobCommentOnlyAct; bytes?: string; text: string }) {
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

export function standingSnapshot(root: string, standing: JobOwnerHost) {
  return {
    url: standing.ownerUrl,
    declaration: record(root).review_job,
    status: standing.session.status(),
    files: treeDigest(jobPrivateRoot(root)),
  };
}

export async function expectStanding(root: string, standing: JobOwnerHost, before: ReturnType<typeof standingSnapshot>) {
  expect(standingSnapshot(root, standing)).toEqual(before);
  const response = await fetch(standing.ownerUrl, { signal: AbortSignal.timeout(1000) });
  expect(response.status).toBe(200);
  await response.body?.cancel();
}

export async function expectListenerClosed(origin: string, jobId: string) {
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
