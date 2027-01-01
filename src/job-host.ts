import { realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { startJobHost, waitForJobAct, type JobHostOptions, type JobOwnerHost, type JobReviewerBinding } from '@rig-c/review/job-host';
import { checkProject } from './check.ts';
import { baselineOf, newFindings } from './refusal-baseline.ts';
import { refuse, USAGE_EXIT } from './refusal.ts';
import { inspectCurrentPublication, currentJobIdentity } from './job-publication.ts';
import {
  acquireJobLock, assertJobIdentity, jobHash, jobHostStateRoot, privateDirectory, readWriterBinding,
  type JobIdentity, type PendingPublication,
} from './job-outbox.ts';
import { assertCleanProjectStep, commitKeptToolWrite } from './project-step-commit.ts';
import { shortHistoryId, toolSubject } from './history-subjects.ts';
import { attachCreateJobForClose } from './job-close.ts';
import { actionablePendingAct, ingestedJobActs, ingestedSummary, pendingJobActs, readHostActsAndAsks, type IngestedJobAct, type PendingJobAct } from './job-acts.ts';
import { recoverReplacedJobHostState, replacedRootRefusal } from './job-host-state.ts';
import type { StandingReviewComment } from './check-review-comments.ts';
import { attachCreateJob as attach, options, type WriterGrant } from './job-host-attachment.ts';
import { publishPending as publish, reconcileLocked } from './job-host-reconcile.ts';
import {
  checkOpenPrivateIgnores, inspectCurrentManifestGit, inspectJobGit, installBinding, printJobGitWarning, type JobOpenGitState,
} from './job-host-git.ts';
import { readRecordProject } from './record-project.ts';

export type { JobOpenGitState } from './job-host-git.ts';
export { openRecordPublication, openDraftPublication, openCurrentPublication } from './job-host-publications.ts';
export { assertRequestedDraft, assertRequestedRig, assertRequestedCurrent } from './job-host-requests.ts';
export { requestedRecordResult } from './job-host-record.ts';

export async function openCreateJob(
  root: string,
  reviewer: JobReviewerBinding,
  now: number,
  startHost: (options: JobHostOptions) => Promise<JobOwnerHost> = startJobHost,
  recordMode = false,
  git: JobOpenGitState = {},
): Promise<JobOwnerHost> {
  if (typeof reviewer?.id !== 'string' || !reviewer.id || (reviewer.role !== 'owner' && reviewer.role !== 'delegate')) {
    refuse('JOB_BINDING_INVALID', 'project.json: job open needs --reviewer <id> --role owner|delegate', USAGE_EXIT);
  }
  root = realpathSync(root);
  const release = acquireJobLock(root)!;
  try {
    // A binding whose root is another directory was copied with the project (a clone or a
    // move). Its host state and port belong to that other root, so this open never reads that
    // state or connects to that port: it starts this root's own job and replaces the copy.
    const found = readWriterBinding(root);
    const existing = found && found.identity.root === root ? found : null;
    if (!existing) inspectJobGit(git, 'project.json', () => assertCleanProjectStep(root, ['project.json']));
    if (recordMode && existing && !existing.identity.publicationMode) {
      refuse('JOB_HOST_REUSE_MISMATCH', 'project.json: publicationMode expected=record-and-package found=package-only; finish and ingest pending acts, then run job close once and retry job open');
    }
    const publicationMode = existing ? existing.identity.publicationMode : 'record-and-package';
    const identity = currentJobIdentity({
      root, stateDir: existing?.identity.stateDir ?? join(jobHostStateRoot(root), 'host'),
      fingerprint: 'rig-create/live-review/1', reviewer, ...(publicationMode ? { publicationMode } : {}),
    }, root);
    if (existing) assertJobIdentity(existing.identity, identity);
    privateDirectory(identity.stateDir);
    let writerGrant: WriterGrant | undefined;
    const start = () => startHost({
      ...options(identity, true, undefined, grant => { writerGrant = grant; }),
      ...(existing ? { port: Number(new URL(existing.origin).port) } : {}),
    });
    let host: JobOwnerHost;
    try {
      host = await start();
    } catch (error) {
      if (typeof error !== 'object' || error === null || (error as { code?: unknown }).code !== 'JOB_ROOT_REPLACED') throw error;
      if (identity.stateDir !== join(jobHostStateRoot(root), 'host') || !await recoverReplacedJobHostState(root, now)) replacedRootRefusal(root);
      privateDirectory(identity.stateDir);
      try { host = await start(); }
      catch (retryError) {
        if (typeof retryError === 'object' && retryError !== null && (retryError as { code?: unknown }).code === 'JOB_ROOT_REPLACED') replacedRootRefusal(root);
        throw retryError;
      }
    }
    const file = join(root, 'project.json');
    const temporary = join(root, '.rig-create-job-record.tmp');
    let createdTemporary = false;
    try {
      const { project } = readRecordProject(root, 'job open');
      const next = git.privateBindingOnly ? project : { ...project, review_job: { jobId: host.session.jobId, origin: host.origin } };
      const changed = !git.privateBindingOnly && !isDeepStrictEqual(project.review_job, next.review_job);
      const nextBytes = changed ? Buffer.from(`${JSON.stringify(next, null, 2)}\n`) : undefined;
      // The first open can change the exact project bytes Review will retain.
      if (nextBytes && git.current === 'direction') {
        inspectCurrentPublication(root, next, 'direction', jobHash(nextBytes), [], nextBytes.length);
      }
      if (changed) inspectJobGit(git, 'project.json', () => assertCleanProjectStep(root, ['project.json']));
      if (!git.privateBindingOnly) {
        const failure = newFindings(baselineOf(checkProject(root, project, { now })), checkProject(root, next, { now }).refusals);
        if (failure[0]) refuse(failure[0].code, failure[0].message);
      }
      // The first current publication can write two commits. Inspect both scopes
      // before the binding commit, then recheck the manifest under its own lock.
      if (changed && git.current && !git.warning) inspectCurrentManifestGit(root, git);
      if (host.attachment && writerGrant) {
        // A new listener for the same job keeps the original clock, including its absence.
        const createdAt = existing?.jobId === host.session.jobId
          ? existing.createdAt
          : host.reused ? undefined : new Date(now).toISOString();
        installBinding(identity.root, {
          schema: 'rig-create/job-binding@1',
          identity,
          ...writerGrant,
          listenerIncarnation: host.attachment.listenerIncarnation,
          ...(createdAt === undefined ? {} : { createdAt }),
        }, git);
      } else if (git.privateBindingOnly) {
        refuse('JOB_BINDING_INVALID', 'project.json: seeded example host did not supply its private writer binding; open it with the seeded Review host');
      } else if (changed) {
        checkOpenPrivateIgnores(root, git);
      }
      if (nextBytes) {
        try { writeFileSync(temporary, nextBytes, { flag: 'wx' }); }
        catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
          refuse('JOB_BINDING_INVALID', 'project.json: .rig-create-job-record.tmp is occupied; inspect the pending file before retrying job open');
        }
        createdTemporary = true;
        renameSync(temporary, file);
        createdTemporary = false;
        if (!git.warning) {
          const warning = commitKeptToolWrite(
            root,
            'job open',
            ['project.json'],
            'the live Review job binding is already open',
            toolSubject('job open', `bind job ${shortHistoryId(host.session.jobId)}`),
          );
          if (warning) {
            git.bindingCommitFailed = true;
            process.stderr.write(`${warning}\n`);
          }
        }
      }
      if (git.warning) printJobGitWarning(git.warning);
      return host;
    } catch (error) { host.stop(); throw error; }
    finally { if (createdTemporary) rmSync(temporary, { force: true }); }
  } finally { release(); }
}

/** One attachment boundary, using Review's strict reuse-only operation. */
export async function attachCreateJob(
  entry: PendingPublication,
  requested = currentJobIdentity(entry.identity, entry.root),
  beforeAttach?: () => void | Promise<void>,
  startHost: (options: JobHostOptions) => Promise<JobOwnerHost> = startJobHost,
  now?: number,
): Promise<JobOwnerHost> {
  return attach(entry, requested, beforeAttach, startHost, now);
}

export async function publishPending(
  entry: PendingPublication,
  requested?: JobIdentity,
  beforeAttach?: () => void | Promise<void>,
  startHost: (options: JobHostOptions) => Promise<JobOwnerHost> = startJobHost,
  onPublished?: (publication: { publicationId: string; replaced: boolean }) => void,
  now?: number,
): Promise<void> {
  return publish(entry, requested, beforeAttach, startHost, onPublished, now);
}

/** Read through the official strict attachment; never bootstrap, publish or install a writer binding. */
export async function listCreateJobActs(
  root: string,
  startHost: (options: JobHostOptions) => Promise<JobOwnerHost> = startJobHost,
  wait?: { timeoutMs: number; signal?: AbortSignal },
  standing?: { projectHash?: string },
): Promise<{ jobId: string; acts: (PendingJobAct & Pick<StandingReviewComment, 'recordedOutput'>)[]; ingested: IngestedJobAct[]; asked: number }> {
  if (wait && (!Number.isInteger(wait.timeoutMs) || wait.timeoutMs < 1 || wait.timeoutMs > 600_000)) {
    refuse('JOB_BINDING_INVALID', 'project.json: job acts --timeout-ms requires an integer from 1 to 600000', USAGE_EXIT);
  }
  try { root = realpathSync(root); }
  catch { refuse('JOB_HOST_ATTACH_REFUSED', 'project.json: project has no bound live host; open it with job open before job acts'); }
  const binding = readWriterBinding(root);
  if (!binding) refuse('JOB_HOST_ATTACH_REFUSED', 'project.json: no bound live host; open it with job open before job acts');
  // The close attachment also reads the locator. Check the file before it can follow a link.
  readRecordProject(root, 'job acts');
  const host = await attachCreateJobForClose(root, binding, startHost);
  try {
    const list = async () => {
      const { acts, asks, cursor } = await readHostActsAndAsks(host);
      const { project } = readRecordProject(root, 'job acts');
      if (standing) {
        // Grade the same record the caller checked, even if an ingestion writer raced this read.
        if (standing.projectHash !== undefined && jobHash(JSON.stringify(project)) !== standing.projectHash) {
          refuse('JOB_ACTS_READ_REFUSED', 'project.json: the record changed while reading Review comments; retry the check');
        }
        const comments = acts.filter(act => act.kind === 'comments');
        const outputs = new Map(comments.flatMap(act => act.source.selector?.kind === 'current'
          ? [[act.actId, act.source.selector.output] as const] : []));
        const pending = pendingJobActs(project, comments, root).map(act => ({ ...act, recordedOutput: outputs.get(act.actId) }));
        return { acts: pending, ingested: [], asked: 0, cursor };
      }
      return { acts: pendingJobActs(project, acts, root), ingested: ingestedJobActs(project, asks, acts, root), asked: asks.length, cursor };
    };
    let listed = await list();
    const result = () => ({ jobId: binding.jobId, acts: listed.acts, ingested: listed.ingested, asked: listed.asked });
    if (!wait || listed.acts.some(actionablePendingAct)) return result();

    const deadline = performance.now() + wait.timeoutMs;
    for (;;) {
      const remaining = Math.min(wait.timeoutMs, Math.ceil(deadline - performance.now()));
      if (remaining <= 0) break;
      const outcome = await waitForJobAct(host, { after: listed.cursor, deadlineMs: remaining, signal: wait.signal }).catch((error: unknown) => {
        if (wait.signal?.aborted) throw error;
        refuse('JOB_ACTS_READ_REFUSED', 'project.json: live job act wait failed; restore the bound host and retry job acts');
      });
      if (outcome.kind === 'timeout') break;
      listed = await list();
      if (listed.acts.some(actionablePendingAct)) return result();
      if (outcome.kind === 'closed') {
        refuse('JOB_ACTS_READ_REFUSED', 'project.json: live job closed during the act wait; reopen it with job open before retrying job acts');
      }
      // Another writer may already have ingested the act that woke the waiter.
    }
    const waiting = listed.acts.find(act => act.waiting)?.waiting;
    if (waiting) {
      refuse('JOB_NEXT_TIMEOUT', `project.json: a grouped interview page is still waiting for ${waiting.received}/${waiting.total} sets before the deadline; ingest nothing yet, have the owner submit the remaining sets, then retry job acts --wait`, 3);
    }
    refuse('JOB_NEXT_TIMEOUT', `project.json: no finalized un-ingested act arrived before the deadline; ${ingestedSummary(listed)}; an ingested act needs no ingest, otherwise retry job acts --wait`, 3);
  } finally { host.stop(); }
}

export async function reconcileCreateJob(root: string, publish?: (entry: PendingPublication) => Promise<unknown>, now?: number): Promise<number> {
  root = realpathSync(root);
  const release = acquireJobLock(root)!;
  try {
    const binding = readWriterBinding(root);
    if (!binding || binding.identity.stateDir === join(jobHostStateRoot(root), 'host')) await recoverReplacedJobHostState(root, now);
    return (await reconcileLocked(root, publish, now)).count;
  }
  finally { release(); }
}

export { closeCreateJob, withdrawCreateJobAct } from './job-close.ts';
