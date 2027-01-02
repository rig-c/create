import { existsSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { startJobHost, type JobOwnerHost } from '@rig-c/review/job-host';
import type { Finding } from './check-context.ts';
import { refuse, USAGE_EXIT } from './refusal.ts';
import {
  CURRENT_LIVE_MANIFEST, liveManifestPath, draftPackageIdentity, inspectCurrentPublication, inspectDraftPublication,
  prepareLiveManifest, publicationFile, writeCurrentManifest, type RecordPublicationResult,
} from './job-publication.ts';
import {
  acquireJobLock, CURRENT_PUBLICATION_OUTPUTS, enqueuePublication, failPublication, jobHash, pendingPublications,
  publicationVersionHash, readAcknowledgedPublication, readWriterBinding, isRecordResult, type CreateJobSelector,
  type CurrentPublicationOutput, type CurrentPublicationSelector, type PendingPublication,
} from './job-outbox.ts';
import { commitCurrentPublication } from './project-step-commit.ts';
import { refusePendingJobAsks } from './job-close.ts';
import { checkOpenPrivateIgnores, inspectCurrentManifestGit, printJobGitWarning, type JobOpenGitState } from './job-host-git.ts';
import { reconcileOpenPublication, resultLabel, selectorLabel } from './job-host-reconcile.ts';
import { readRecordProject } from './record-project.ts';
import { draftPublicationResult } from './job-writer.ts';
import type { JsonObject } from './templates.ts';
import { requireOwnerLanguage } from './owner-language.ts';
import { isCurrentProject } from './current.ts';
import { assertRequestedDraft, assertRequestedRig } from './job-host-requests.ts';
import { type QuestionSelection, requestedRecordPublication } from './job-host-record.ts';

function selectorResult(root: string, project: JsonObject, selector: CreateJobSelector, rigging = false): PendingPublication['result'] {
  if (selector.kind === 'draft') return draftPublicationResult(selector.id, rigging);
  if (selector.kind === 'current') return { path: CURRENT_LIVE_MANIFEST, selector };
  return { path: liveManifestPath(root, project, selector.version), selector };
}

export async function openRecordPublication(root: string, host: JobOwnerHost, question: QuestionSelection | undefined, plan: boolean, now: number, git: JobOpenGitState = {}): Promise<string[]> {
  const release = acquireJobLock(root)!;
  let publicationId: string;
  let reused = false;
  let others: string[] = [];
  let result: RecordPublicationResult;
  try {
    if (question !== undefined && !plan && question !== true && typeof question !== 'string') {
      // Array.map skips holes. Check each requested slot before selecting the primary set.
      if (!Array.isArray(question) || question.length > 64 || Array.from(question).some(id => typeof id !== 'string')) {
        refuse('JOB_RECORD_SUBJECT_INVALID', 'project.json.interview: select at most 64 sets and supply a question id for each --question');
      }
    }
    // Leave absent and conflicting selectors to the existing request diagnostics.
    if (question === undefined ? plan : !plan) readRecordProject(root, 'job open');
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
  const { project, bytes } = readRecordProject(root, 'job open');
  const rigSelector = assertRequestedRig(root, requestedRig, requested);
  const { bytes: selected, ids, stage, draftId } = assertRequestedDraft(root, requested, now);
  if (!selected.equals(bytes)) refuse('JOB_PUBLICATION_INVALID', 'project.json: record changed during draft selection; retry job open');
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
      const { project: current } = readRecordProject(root, 'job open');
      requireOwnerLanguage(current);
      // A new publication supersedes the job's pending asks: one ask at a time (#737, #740).
      await refusePendingJobAsks(root, binding.jobId, host, targetSelector);
      const rigging = targetSelector.kind === 'draft' && inspectDraftPublication(root, current, targetSelector.id).rigging;
      const result = selectorResult(root, current, targetSelector, rigging);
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
  if (!CURRENT_PUBLICATION_OUTPUTS.includes(output)) {
    refuse('JOB_BINDING_INVALID', 'project.json: job open --current expects parts, rig or direction', USAGE_EXIT);
  }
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
    const { bytes, project } = readRecordProject(root, 'job open');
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
