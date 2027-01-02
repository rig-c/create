import { readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { waitForJobAct, type ActV3, type JobOwnerHost } from '@rig-c/review/job-host';
import { candidateBatchPaths, CANDIDATE_STORAGE_PATH, candidateOptionPaths } from './candidate-storage.ts';
import { attachCandidateHost, candidateHostBinding } from './candidate-host.ts';
import type { CandidateSelector } from './candidate-proof.ts';
import { ingestReviewComment } from './comment-act.ts';
import { candidateCommentSubject, type CommentOnlyAct } from './comment-record.ts';
import { actionablePendingAct, ingestedSummary, pendingJobActs, readHostActsAndAsks, type PendingJobAct } from './job-acts.ts';
import { privateJson } from './job-outbox.ts';
import { refuse } from './refusal.ts';
import { decodeReviewAct, fetchReviewAct, reviewActFindings, type ReviewActTransport } from './review-act.ts';
import { isObject } from './check-context.ts';
import { isDeepStrictEqual as equal } from 'node:util';
import type { JsonObject } from './templates.ts';

interface CandidateLink {
  url: string;
  selector: CandidateSelector;
  publicationId: string;
  sourceHash: string;
}

export const readProject = (root: string): JsonObject => JSON.parse(readFileSync(join(root, 'project.json'), 'utf8')) as JsonObject;
export const asRelative = (root: string, path: string) => relative(root, path).replaceAll('\\', '/');

export function readLink(path: string): CandidateLink | undefined {
  try { return privateJson(join(path, 'link.json')) as CandidateLink; }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw error;
  }
}

function assertCandidateAct(act: CommentOnlyAct, link: CandidateLink, transport: ReviewActTransport): void {
  if (act.jobId !== transport.jobId || act.actId !== transport.actId || act.publicationId !== link.publicationId
    || act.source.sourceHash !== link.sourceHash || !equal(act.source.selector, link.selector)
    || act.value.carriers?.length) {
    refuse('REVIEW_ACT_SOURCE_STALE', 'project.json.comments: the comment differs from its candidate publication; reopen the candidate and send the comment again');
  }
}

function commentTransport(host: JobOwnerHost, actId: string): ReviewActTransport {
  const { jobId, fetchCapability } = host.session.writerGrant();
  return { jobId, origin: host.origin, fetchCapability, actId, kind: 'comments' };
}

export async function ingestFromCandidate(root: string, host: JobOwnerHost, link: CandidateLink, actId: string, now: number, json = true) {
  const transport = commentTransport(host, actId);
  const fetched = await fetchReviewAct(transport);
  return ingestReviewComment(root, { actId, json }, now, {
    fetch: () => ({ bytes: fetched.bytes }),
  }, { transport: () => transport, verify: act => assertCandidateAct(act, link, transport) });
}

type CandidateActWait = { timeoutMs: number; signal?: AbortSignal };

async function waitForCandidateAct(cursors: ReadonlyMap<JobOwnerHost, string | null>, deadlineMs: number,
  detachClosed: (host: JobOwnerHost) => void, signal?: AbortSignal) {
  const controller = new AbortController();
  const waitSignal = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
  const waits = new Map([...cursors].map(([host, after]) => [host,
    waitForJobAct(host, { after, deadlineMs, signal: waitSignal }).then(({ kind }) => {
      if (kind === 'closed') detachClosed(host);
      return { host, kind };
    }),
  ]));
  const pending = [...waits.values()];
  try {
    while (waits.size) {
      const { host, kind } = await Promise.race(waits.values());
      if (kind !== 'closed') return kind;
      waits.delete(host);
    }
    return 'closed' as const;
  } finally {
    controller.abort();
    await Promise.allSettled(pending);
  }
}

export async function listCandidateActs(root: string, project: JsonObject, wait?: CandidateActWait): Promise<{ jobId?: string; acts: PendingJobAct[] }> {
  const hosts = new Set<JobOwnerHost>();
  const detach = (host: JobOwnerHost) => { hosts.delete(host); host.stop(); };
  const read = async (host: JobOwnerHost, snapshot: { found: ActV3[]; cursors: Map<JobOwnerHost, string | null> }) => {
    const { acts, cursor } = await readHostActsAndAsks(host);
    if (wait) snapshot.cursors.set(host, cursor);
    snapshot.found.push(...acts.filter(act => act.kind === 'comments'));
  };
  const snapshot = () => ({ found: [] as ActV3[], cursors: new Map<JobOwnerHost, string | null>() });
  try {
    let jobId: string | undefined;
    let listed = snapshot();
    for (const batch of candidateBatchPaths(join(root, CANDIDATE_STORAGE_PATH))) {
      for (const row of candidateOptionPaths(batch)) {
        wait?.signal?.throwIfAborted();
        const link = readLink(row);
        const binding = link ? candidateHostBinding(row) : undefined;
        if (!binding) continue;
        const host = await attachCandidateHost(row, binding, true);
        if (!host) continue;
        jobId ??= binding.jobId;
        if (wait) hosts.add(host);
        try { await read(host, listed); }
        finally { if (!wait) host.stop(); }
      }
    }
    let acts = pendingJobActs(wait ? readProject(root) : project, listed.found, root);
    if (!wait || !jobId || acts.some(actionablePendingAct)) return { jobId, acts };

    const deadline = performance.now() + wait.timeoutMs;
    for (;;) {
      wait.signal?.throwIfAborted();
      const remaining = Math.min(wait.timeoutMs, Math.ceil(deadline - performance.now()));
      if (remaining <= 0) break;
      const outcome = await waitForCandidateAct(listed.cursors, remaining, detach, wait.signal).catch((error: unknown) => {
        if (wait.signal?.aborted) throw error;
        refuse('JOB_ACTS_READ_REFUSED', 'scratch/candidates: live candidate act wait failed; restore the candidate job and retry job acts');
      });
      if (outcome === 'timeout') break;
      if (outcome === 'closed') {
        refuse('JOB_ACTS_READ_REFUSED', 'scratch/candidates: all candidate jobs closed during the act wait; reopen a candidate before retrying job acts');
      }
      listed = snapshot();
      for (const host of hosts) await read(host, listed);
      // A writer may have recorded the comment between the wake and this scan.
      acts = pendingJobActs(readProject(root), listed.found, root);
      if (acts.some(actionablePendingAct)) return { jobId: hosts.values().next().value?.session.jobId, acts };
    }
    return refuse('JOB_NEXT_TIMEOUT', `project.json: no finalized un-ingested act arrived before the deadline; ${ingestedSummary({})}; an ingested act needs no ingest, otherwise retry job acts --wait`, 3);
  } finally {
    for (const host of hosts) host.stop();
  }
}

export async function importComment(root: string, jobId: string, actId: string, now: number, json: boolean) {
  const project = readProject(root);
  const existing = Array.isArray(project.review_acts) ? project.review_acts.find(row => isObject(row)
    && row.kind === 'comments' && row.jobId === jobId && row.actId === actId) : undefined;
  if (isObject(existing) && typeof existing.bytes === 'string') {
    const finding = reviewActFindings(project)[0];
    if (finding) refuse(finding.code, finding.message);
    if (candidateCommentSubject(decodeReviewAct(existing.bytes, 'comments'))) {
      const result = { comment: `comments[${String(existing.comment)}]`, replayed: true };
      return { stdout: json ? JSON.stringify(result, null, 2)
        : `comment: ${actId} already recorded at ${result.comment}`, exit: 0 };
    }
  }
  for (const batch of candidateBatchPaths(join(root, CANDIDATE_STORAGE_PATH))) {
    for (const row of candidateOptionPaths(batch)) {
      const binding = candidateHostBinding(row);
      const link = readLink(row);
      if (binding?.jobId !== jobId || !link) continue;
      const host = await attachCandidateHost(row, binding, true);
      if (!host) continue;
      try { return await ingestFromCandidate(root, host, link, actId, now, json); }
      finally { host.stop(); }
    }
  }
  refuse('JOB_BINDING_INVALID', 'scratch/candidates: restore the live candidate job before fetching its comment');
}
