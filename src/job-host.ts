import { existsSync, lstatSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { startJobHost, waitForJobAct, type JobHostOptions, type JobOwnerHost, type JobReviewerBinding } from '@rig-c/review/job-host';
import { checkProject, isObject, type Finding } from './check.ts';
import { baselineOf, newFindings } from './refusal-baseline.ts';
import { Refusal, refuse } from './refusal.ts';
import { CURRENT_LIVE_MANIFEST, liveManifestPath, draftPackageIdentity, inspectCurrentPublication, inspectDraftPublication, currentJobIdentity, prepareLiveManifest, publicationFile, writeCurrentManifest, type RecordPublicationResult } from './job-publication.ts';
import { acquireJobLock, assertJobIdentity, enqueuePublication, ensureJobPrivateIgnores, failPublication, JOB_BINDING_FILE, jobHash, jobHostStateRoot, pendingPublications, privateDirectory, publicationVersionHash, readAcknowledgedPublication, readWriterBinding, writePrivateJson, isRecordResult, type CreateJobSelector, type CurrentPublicationOutput, type CurrentPublicationSelector, type JobIdentity, type PendingPublication, type WriterBinding } from './job-outbox.ts';
import { assertCleanProjectStep, commitCurrentPublication, commitKeptToolWrite, projectStepDirtyPaths, trackedProjectStepPaths } from './project-step-commit.ts';
import { shortHistoryId, toolSubject } from './history-subjects.ts';
import { draftPublicationResult } from './job-writer.ts';
import { attachCreateJobForClose, refusePendingJobAsks } from './job-close.ts';
import { actionablePendingAct, ingestedJobActs, ingestedSummary, pendingJobActs, readHostActsAndAsks, type IngestedJobAct, type PendingJobAct } from './job-acts.ts';
import type { JsonObject } from './templates.ts';
import { recoverReplacedJobHostState, replacedRootRefusal } from './job-host-state.ts';
import { requireOwnerLanguage } from './owner-language.ts';
import { isCurrentProject } from './current.ts';
import type { StandingReviewComment } from './check-review-comments.ts';
import { assertRequestedDraft, assertRequestedRig } from './job-host-requests.ts';
import { type QuestionSelection, requestedRecordPublication } from './job-host-record.ts';
import { checkNoDuplicateKeys } from './packages-upgrade-json.ts';
import { attachCreateJob as attach, options, type WriterGrant } from './job-host-attachment.ts';
import { publishPending as publish, reconcileLocked, reconcileOpenPublication, resultLabel, selectorLabel } from './job-host-reconcile.ts';

export { assertRequestedDraft, assertRequestedRig, assertRequestedCurrent } from './job-host-requests.ts';
export { requestedRecordResult } from './job-host-record.ts';

/** Shared for the binding and publication phases of one job open. */
export interface JobOpenGitState {
  current?: CurrentPublicationOutput;
  /** Internal seeded-example mode: keep the locator and source commit out of the publication. */
  privateBindingOnly?: true;
  warning?: Finding;
  privateIgnoresChecked?: true;
  bindingCommitFailed?: true;
}

function inspectJobGit<T>(git: JobOpenGitState, path: string, inspect: () => T): T | undefined {
  try {
    return inspect();
  } catch (error) {
    if (!(error instanceof Refusal) || error.code !== 'PROJECT_COMMIT_FAILED') throw error;
    const message = path === 'project.json' ? error.message : `${path}: ${error.message}`;
    git.warning ??= { code: error.code, path, message };
  }
}

function inspectCurrentManifestGit(root: string, git: JobOpenGitState): boolean | undefined {
  return inspectJobGit(git, CURRENT_LIVE_MANIFEST, () =>
    trackedProjectStepPaths(root, [CURRENT_LIVE_MANIFEST]).length > 0
    && projectStepDirtyPaths(root, [CURRENT_LIVE_MANIFEST]).length > 0);
}

function checkOpenPrivateIgnores(root: string, git: JobOpenGitState): void {
  if (git.privateIgnoresChecked) return;
  const warning = ensureJobPrivateIgnores(root);
  if (git.privateBindingOnly && warning) refuse(warning.code, warning.message);
  git.privateIgnoresChecked = true;
  git.warning ??= warning;
}

function printJobGitWarning(warning: Finding): void {
  process.stderr.write(`rig-create: WARN ${warning.code}: ${warning.message}\n`);
}

function installBinding(root: string, binding: WriterBinding, git: JobOpenGitState): void {
  checkOpenPrivateIgnores(root, git);
  writePrivateJson(join(root, JOB_BINDING_FILE), binding, true);
}

function readBindingProject(file: string): JsonObject {
  try {
    if (!lstatSync(file).isFile()) throw Error('expected a regular file');
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(readFileSync(file));
    const project = JSON.parse(text);
    checkNoDuplicateKeys(text);
    if (isObject(project)) return project;
  } catch { /* Refuse before rewriting the binding. */ }
  refuse('PROJECT_JSON_INVALID', 'project.json: restore a regular UTF-8 JSON object with unique keys before job open');
}

export async function openCreateJob(
  root: string,
  reviewer: JobReviewerBinding,
  now: number,
  startHost: (options: JobHostOptions) => Promise<JobOwnerHost> = startJobHost,
  recordMode = false,
  git: JobOpenGitState = {},
): Promise<JobOwnerHost> {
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
      const project = readBindingProject(file);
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
  try { root = realpathSync(root); }
  catch { refuse('JOB_HOST_ATTACH_REFUSED', 'project.json: project has no bound live host; open it with job open before job acts'); }
  const binding = readWriterBinding(root);
  if (!binding) refuse('JOB_HOST_ATTACH_REFUSED', 'project.json: no bound live host; open it with job open before job acts');
  const host = await attachCreateJobForClose(root, binding, startHost);
  try {
    const list = async () => {
      const { acts, asks, cursor } = await readHostActsAndAsks(host);
      const project: JsonObject = JSON.parse(readFileSync(join(root, 'project.json'), 'utf8'));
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

function selectorResult(root: string, selector: CreateJobSelector, rigging = false): PendingPublication['result'] {
  if (selector.kind === 'draft') return draftPublicationResult(selector.id, rigging);
  if (selector.kind === 'current') return { path: CURRENT_LIVE_MANIFEST, selector };
  return { path: liveManifestPath(root, JSON.parse(readFileSync(join(root, 'project.json'), 'utf8')), selector.version), selector };
}

export async function openRecordPublication(root: string, host: JobOwnerHost, question: QuestionSelection | undefined, plan: boolean, now: number, git: JobOpenGitState = {}): Promise<string[]> {
  const release = acquireJobLock(root)!;
  let publicationId: string;
  let reused = false;
  let others: string[] = [];
  let result: RecordPublicationResult;
  try {
    const publication = requestedRecordPublication(root, question, plan, now);
    if (!publication) refuse('JOB_PUBLICATION_INVALID', 'project.json: expected a record subject; choose --question, --questions or --plan');
    result = publication.result;
    const head = host.session.status().publication;
    const ack = head ? readAcknowledgedPublication(root, host.session.jobId, head.publicationId) : null;
    if (head && ack && isDeepStrictEqual(ack.result, result) && ack.versionHash === publication.recordHash
      && isDeepStrictEqual(ack.subjects, publication.subjects)) {
      reused = true;
      publicationId = head.publicationId;
    } else {
      const binding = readWriterBinding(root);
      if (!binding || binding.jobId !== host.session.jobId) refuse('JOB_BINDING_INVALID', 'project.json: open the writer-owned job before publishing');
      // A new publication supersedes the job's pending asks (#737).
      const generation = host.session.status().generation;
      await refusePendingJobAsks(root, binding.jobId, host, result);
      const priorWarning = git.warning;
      checkOpenPrivateIgnores(root, git);
      if (git.warning && git.warning !== priorWarning) printJobGitWarning(git.warning);
      const pending = enqueuePublication(root, binding, result, undefined, undefined, { privateIgnoresChecked: true });
      if (pending.generation === undefined) {
        pending.generation = generation;
        failPublication(root, pending, pending.failure);
      }
      ({ publicationId, others } = await reconcileOpenPublication(root, pending.id, now));
    }
  } finally { release(); }
  return [`job: ${resultLabel(result)} ${reused ? 'already published' : 'published'} (publication ${publicationId})`, ...others];
}

/**
 * After `job open`: show or refresh the record's current publication on the owner's page.
 * The latest recorded draft (or `--draft <id>`), or the head's `rig` / `post` selector at
 * later stages, is published unless the job's head publication already covers that selector
 * over the current record bytes. Returns the lines `job open` prints.
 */
export async function openDraftPublication(root: string, host: JobOwnerHost, now: number, requested?: string, requestedRig?: string, git: JobOpenGitState = {}): Promise<string[]> {
  root = realpathSync(root);
  const rigSelector = assertRequestedRig(root, requestedRig, requested);
  const { bytes, ids, stage, draftId } = assertRequestedDraft(root, requested, now);
  const head = host.session.status().publication;
  const source = head?.source as { selector?: CreateJobSelector; projectHash?: unknown; package?: { id: string } } | undefined;
  const acknowledged = head ? readAcknowledgedPublication(root, host.session.jobId, head.publicationId) : null;
  const headSelector = (acknowledged?.result.selector ?? source?.selector ?? null) as CreateJobSelector | null;
  const targetSelector: Exclude<CreateJobSelector, CurrentPublicationSelector> | undefined = rigSelector ?? (draftId !== undefined
    ? { kind: 'draft', id: draftId }
    : headSelector && headSelector.kind !== 'draft' && headSelector.kind !== 'current'
      ? headSelector
      : undefined);
  const warnings: Finding[] = [];
  const project = JSON.parse(bytes.toString('utf8')) as JsonObject;
  const viewOnly = isCurrentProject(project) && (targetSelector?.kind === 'rig' || targetSelector?.kind === 'post');
  const draft = targetSelector?.kind === 'draft'
    ? inspectDraftPublication(root, project, targetSelector.id, warnings, stage)
    : undefined;
  const currentSubjects = draft?.context.subjects ?? (targetSelector && targetSelector.kind !== 'draft'
    ? []
    : undefined);
  const sameDraftPackage = targetSelector?.kind !== 'draft'
    || Boolean(draft?.rigging) === (source?.package?.id === draftPackageIdentity(targetSelector.id, true).id);
  const reuseHead = Boolean(head && headSelector && headSelector.kind !== 'current' && sameDraftPackage && source?.projectHash === jobHash(bytes) && (
    targetSelector === undefined || isDeepStrictEqual(headSelector, targetSelector)
  ) && (viewOnly && acknowledged !== null || currentSubjects === undefined || isDeepStrictEqual(acknowledged?.subjects, currentSubjects)));
  let selector: CreateJobSelector;
  let publicationId: string;
  let published: boolean;
  let others: string[] = [];
  if (reuseHead && head && headSelector) {
    publicationId = head.publicationId;
    selector = headSelector;
    published = false;
  } else {
    if (targetSelector === undefined) {
      return ids.length === 0 ? ['job: no recorded draft to publish'] : [`job: stage ${stage} shows no draft; name one with --draft <id>`];
    }
    const release = acquireJobLock(root)!;
    try {
      const binding = readWriterBinding(root);
      if (!binding || binding.jobId !== host.session.jobId) refuse('JOB_BINDING_INVALID', 'project.json: the open job has no matching writer-owned binding; restore the writer-owned binding and retry rig-create job open to publish into the existing job');
      if (targetSelector.kind === 'draft' && pendingPublications(root, true).some(entry => isRecordResult(entry.result))) {
        refuse('JOB_PUBLISH_PENDING', 'project.json: a record publication is pending; run rig-create job reconcile before opening the draft');
      }
      const current = JSON.parse(readFileSync(join(root, 'project.json'), 'utf8')) as JsonObject;
      requireOwnerLanguage(current);
      // A new publication supersedes the job's pending asks: one ask at a time (#737, #740).
      await refusePendingJobAsks(root, binding.jobId, host, targetSelector);
      const rigging = targetSelector.kind === 'draft' && inspectDraftPublication(root, current, targetSelector.id).rigging;
      const result = selectorResult(root, targetSelector, rigging);
      if (rigSelector) prepareLiveManifest(root, current, rigSelector.version, warnings);
      const priorWarning = git.warning;
      checkOpenPrivateIgnores(root, git);
      if (git.warning && git.warning !== priorWarning) warnings.push(git.warning);
      const pending = enqueuePublication(root, binding, result, undefined, undefined, { privateIgnoresChecked: true });
      // A named --rig or --draft ends as the head; a republished head yields to newer pending versions (#849).
      const named = rigSelector !== undefined || requested !== undefined;
      ({ publicationId, others } = await reconcileOpenPublication(root, pending.id, now, named ? pending.id : undefined));
    } finally { release(); }
    selector = targetSelector;
    published = true;
  }
  return [...warnings.map(finding => `WARN ${finding.code}: ${finding.message}`),
    `job: ${selectorLabel(selector)} ${published ? 'published' : 'already published'} (publication ${publicationId})`, ...others];
}

function canReuseCurrentHead(
  root: string,
  project: JsonObject,
  output: CurrentPublicationOutput,
  headRecordHash: string,
  warnings: Finding[],
  hasChestLandmarks: boolean,
  sealedFiles?: readonly { path: string; sha256: string }[],
): boolean {
  if (!existsSync(join(root, CURRENT_LIVE_MANIFEST))) return false;
  const { manifestBytes, closureFiles, chestLandmarks } = inspectCurrentPublication(root, project, output, headRecordHash, warnings);
  if (Boolean(chestLandmarks?.length) !== hasChestLandmarks) return false;
  const manifestDisk = publicationFile(root, CURRENT_LIVE_MANIFEST);
  if (!manifestDisk.equals(manifestBytes)) return false;
  if (!sealedFiles) return true;
  const expected = new Map<string, string>([
    ...closureFiles.map(file => [file.path, file.sha256] as const),
    [CURRENT_LIVE_MANIFEST, jobHash(manifestDisk)],
  ]);
  for (const [path, sha256] of expected) {
    const match = sealedFiles.find(file => file.path === path);
    if (!match || match.sha256 !== sha256) return false;
  }
  return sealedFiles.filter(file => file.path !== 'project.json').every(file => {
    try { return jobHash(publicationFile(root, file.path)) === file.sha256; }
    catch { return false; }
  });
}

/**
 * Publish `current.<output>` to Review as `review-live.json` with `{ kind: 'current', output, record }`.
 * Per Contract §5a, agent writes to `project.json` alone do not republish an already-open `current`
 * head whose own output files and manifest seals are unchanged on disk.
 */
export async function openCurrentPublication(
  root: string,
  host: JobOwnerHost,
  output: CurrentPublicationOutput,
  now: number,
  git: JobOpenGitState = {},
  startHost: typeof startJobHost = startJobHost,
): Promise<string[]> {
  root = realpathSync(root);
  const release = acquireJobLock(root)!;
  let publicationId: string;
  let published = false;
  let others: string[] = [];
  const warnings: Finding[] = [];
  try {
    const binding = readWriterBinding(root);
    if (!binding || binding.jobId !== host.session.jobId) {
      refuse('JOB_BINDING_INVALID', 'project.json: the open job has no matching writer-owned binding; restore the writer-owned binding and retry rig-create job open to publish into the existing job');
    }
    const bytes = readFileSync(join(root, 'project.json'));
    const project = JSON.parse(bytes.toString('utf8')) as JsonObject;
    requireOwnerLanguage(project);
    const recordHash = jobHash(bytes);
    const candidateSelector: CurrentPublicationSelector = { kind: 'current', output, record: recordHash };
    const outputHash = publicationVersionHash(bytes, { path: CURRENT_LIVE_MANIFEST, selector: candidateSelector });
    const head = host.session.status().publication;
    const source = head?.source as { selector?: CreateJobSelector; files?: readonly { path: string; sha256: string }[] } | undefined;
    const acknowledged = head ? readAcknowledgedPublication(root, host.session.jobId, head.publicationId) : null;
    const headSelector = (acknowledged?.result.selector ?? source?.selector ?? null) as CreateJobSelector | null;
    const reuseWarnings: Finding[] = [];
    if (head && acknowledged && headSelector?.kind === 'current' && headSelector.output === output
      && (output !== 'parts' || acknowledged.partsDisplay?.publishedAt !== undefined || acknowledged.partsDisplay?.beforePublishAt !== undefined)
      && outputHash !== null && acknowledged.versionHash === outputHash
      && pendingPublications(root, true).length === 0
      && canReuseCurrentHead(root, project, output, headSelector.record, reuseWarnings, Boolean(head.chestLandmarks?.length), source?.files)) {
      warnings.push(...reuseWarnings);
      publicationId = head.publicationId;
    } else {
      if (pendingPublications(root, true).some(entry => isRecordResult(entry.result))) {
        refuse('JOB_PUBLISH_PENDING', 'project.json: a record publication is pending; run rig-create job reconcile before opening the current output');
      }
      await refusePendingJobAsks(root, binding.jobId, host, candidateSelector);
      const inspection = inspectCurrentPublication(root, project, output, recordHash, warnings, bytes.length);
      const priorWarning = git.warning;
      checkOpenPrivateIgnores(root, git);
      const manifestWasDirty = git.warning || git.bindingCommitFailed ? undefined : inspectCurrentManifestGit(root, git);
      if (git.warning && git.warning !== priorWarning) warnings.push(git.warning);
      const { closurePaths } = writeCurrentManifest(root, inspection);
      const committed = manifestWasDirty === undefined ? undefined
        : commitCurrentPublication(root, output, recordHash, closurePaths, !manifestWasDirty);
      if (committed?.warning) warnings.push(committed.warning);
      // The current reader only declares a commit from the matching pending entry.
      const commit = git.privateBindingOnly ? undefined : committed?.commit;
      const pending = enqueuePublication(root, binding, { path: CURRENT_LIVE_MANIFEST, selector: candidateSelector }, undefined, commit, { privateIgnoresChecked: true });
      ({ publicationId, others } = await reconcileOpenPublication(root, pending.id, now, pending.id, startHost));
      published = true;
    }
  } finally { release(); }
  return [
    ...warnings.map(finding => `WARN ${finding.code}: ${finding.message}`),
    `job: current ${output} ${published ? 'published' : 'already published'} (publication ${publicationId})`,
    ...others,
  ];
}

export { closeCreateJob, withdrawCreateJobAct } from './job-close.ts';
