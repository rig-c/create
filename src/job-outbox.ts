import { closeSync, constants, fsyncSync, openSync, rmSync, writeFileSync } from 'node:fs';
import { existsSync, lstatSync, readFileSync, readdirSync, realpathSync } from './check-reads.ts';
import { basename, join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { publicationIdentifier, type PublishedInterviewSet } from './interview-publication.ts';
import {
  type AcknowledgedPartsDisplay, type PublishedPartsInventory, type PublicationEvidence,
  validPartsDisplay, validPublicationEvidence,
} from './job-outbox-acknowledged.ts';
import { type DirectionPublicationCitation, latestDirectionCitation, isDirectionPublicationCitation } from './job-outbox-direction.ts';
import { decodeReceipt, isSha256, publicationProject, readProjectBytes } from './job-outbox-json.ts';
import { committedPartsInventory } from './job-outbox-parts.ts';
import {
  CURRENT_PUBLICATION_OUTPUTS, type PublicationSubject, jobHash, type WriterBinding, type PublicationResult,
  isRecordResult, type PendingPublication, acquireJobLock, jobPrivateRoot, ensureJobPrivateIgnores,
  privateDirectory, assertPrivateDirectory, assertPrivateFile, syncDirectory,
  writePrivateJson, readWriterBinding,
} from './job-outbox-storage.ts';
import { currentVersionText, draftVersionText, hasDirectionSpec, numberedVersionText } from './job-outbox-version.ts';
import { refuse } from './refusal.ts';
import { requireOwnerLanguage } from './owner-language.ts';
import type { JsonObject } from './templates.ts';

export {
  type PublicationSubject, CURRENT_PUBLICATION_OUTPUTS, type CurrentPublicationOutput,
  type CurrentPublicationSelector, type NumberedPublicationSelector, type CreateJobSelector,
  type PackagePublicationResult, JOB_BINDING_FILE, JOB_OUTBOX_DIRECTORY, jobHash, type JobIdentity,
  type WriterBinding, type PublicationResult, isRecordResult, type PendingPublication, acquireJobLock,
  tryJobDirectoryLock, jobPrivateRoot, jobHostStateRoot, ensureJobPrivateIgnores, privateDirectory,
  privateJson, writePrivateJson, readWriterBinding, refuseJobIdentityMismatch, assertJobIdentity,
} from './job-outbox-storage.ts';
export type { AcknowledgedPartsDisplay, PublishedPartsInventory };
export { isPublicationTime, validPartsDisplay } from './job-outbox-acknowledged.ts';
export { isDirectionPublicationCitation } from './job-outbox-direction.ts';

/** Keep missing and unsafe file errors distinct from malformed receipt bytes. */
function readReceipt(path: string): unknown {
  assertPrivateFile(path);
  return decodeReceipt(readFileSync(path));
}

export function enqueuePublication<R extends PublicationResult>(
  root: string, binding: WriterBinding, result: R, intentBytes?: Buffer, commit?: string,
  options: { privateIgnoresChecked?: boolean } = {},
): PendingPublication & { result: R } {
  const bytes = intentBytes ?? readProjectBytes(root);
  const project = publicationProject(bytes);
  requireOwnerLanguage(project);
  const recordHash = jobHash(bytes);
  const versionHash = isRecordResult(result) ? recordHash : selectedVersionHash(project, result);
  if (versionHash === null) refuse('JOB_PUBLICATION_INVALID', 'project.json: publication version is absent; restore the recorded rig/post before publishing');
  const id = jobHash(JSON.stringify([binding.jobId, versionHash, result]));
  const previous = intentBytes ? publicationVersionHash(readProjectBytes(root), result) : null;
  const pending: PendingPublication & { result: R } = {
    schema: 'rig-create/job-pending@1', root: realpathSync(root), id, jobId: binding.jobId, origin: binding.origin,
    identity: binding.identity, recordHash, versionHash,
    ...(commit !== undefined ? { commit } : {}),
    ...(intentBytes && previous !== versionHash ? { previousVersionHash: previous ?? undefined } : {}),
    result, failure: null, phase: intentBytes ? 'intent' : 'pending',
  };
  assertPending(pending, pending.root, id);
  const path = pendingPath(root, id);
  const existing = existsSync(path) ? readReceipt(path) as PendingPublication & { result: R } : undefined;
  if (existing) assertPending(existing, pending.root, id);
  if (!options.privateIgnoresChecked) ensureJobPrivateIgnores(root);
  if (existing) return existing;
  writePrivateJson(path, pending);
  return pending;
}

function currentVersionHash(root: string, entry: PendingPublication): string | null {
  return publicationVersionHash(readProjectBytes(root), entry.result);
}

function pendingPath(root: string, id: string): string {
  if (!isSha256(id)) refuse('JOB_OUTBOX_INVALID', 'project.json: invalid pending identity; restore the writer-owned outbox');
  return join(jobPrivateRoot(root), 'outbox', `${id}.json`);
}

function assertPending(entry: PendingPublication, canonicalRoot: string, id: string): void {
  if (entry?.schema !== 'rig-create/job-pending@1' || !isSha256(entry.id) || entry.id !== id
    || entry.phase !== undefined && entry.phase !== 'intent' && entry.phase !== 'pending'
    || entry.root !== canonicalRoot || !isSha256(entry.recordHash)
    || entry.versionHash !== undefined && !isSha256(entry.versionHash)
    || entry.previousVersionHash !== undefined && !isSha256(entry.previousVersionHash)
    || entry.commit !== undefined && (typeof entry.commit !== 'string' || !/^[a-f0-9]{40}$/.test(entry.commit))
    || entry.generation !== undefined && (!Number.isSafeInteger(entry.generation) || entry.generation < 0)
    || !entry.result || typeof entry.result !== 'object' || !entry.identity
    || entry.generationKeyed !== undefined && (entry.generationKeyed !== true || entry.result.selector?.kind !== 'current')) {
    refuse('JOB_OUTBOX_INVALID', 'project.json: malformed pending publication; restore the writer-owned outbox before reconciling');
  }
}

/** A dangling link is an unsafe outbox, even when the target does not exist. */
function pendingDirectory(root: string): string | undefined {
  const directory = join(jobPrivateRoot(root), 'outbox');
  if (!lstatSync(directory, { throwIfNoEntry: false })) return;
  assertPrivateDirectory(directory);
  return directory;
}

export function pendingPublications(root: string, recoverIntents = false): PendingPublication[] {
  const directory = pendingDirectory(root);
  if (!directory) return [];
  const canonicalRoot = realpathSync(root);
  const entries = readdirSync(directory).filter(name => name.endsWith('.json')).sort().map(name => {
    const entry = readReceipt(join(directory, name)) as PendingPublication;
    assertPending(entry, canonicalRoot, name.slice(0, -'.json'.length));
    return entry;
  });
  return entries.flatMap(entry => {
    if (!entry.versionHash) {
      if (jobHash(readProjectBytes(root)) !== entry.recordHash) refuse('JOB_OUTBOX_INVALID', 'project.json: legacy receipt cannot identify its version after later edits; restore its original receipt/source before reconciling');
      entry.versionHash = currentVersionHash(root, entry) ?? undefined;
    }
    if (entry.phase === 'intent' && uncommitted(root, entry)) {
      if (recoverIntents) discardIntent(root, entry);
      return [];
    }
    return [entry];
  });
}

function uncommitted(root: string, entry: PendingPublication): boolean {
  const current = currentVersionHash(root, entry);
  return current === null || current === entry.previousVersionHash;
}

function discardIntent(root: string, entry: PendingPublication): void {
  const log = join(jobPrivateRoot(root), 'discarded-intents.jsonl');
  if (existsSync(log)) assertPrivateFile(log);
  const fd = openSync(log, constants.O_WRONLY | constants.O_CREAT | constants.O_APPEND | constants.O_NOFOLLOW, 0o600);
  try {
    writeFileSync(fd, `${JSON.stringify({ id: entry.id, versionHash: entry.versionHash, event: 'intent-not-committed' })}\n`);
    fsyncSync(fd);
  } finally { closeSync(fd); }
  rmSync(pendingPath(root, entry.id), { force: true });
  syncDirectory(join(jobPrivateRoot(root), 'outbox'));
}

export function cancelUncommittedIntent(root: string, entry: PendingPublication | null): void {
  if (entry && existsSync(pendingPath(root, entry.id)) && uncommitted(root, entry)) discardIntent(root, entry);
}

/** Receipt updates and reconciliation never rewrite the published project. */
export function failPublication(root: string, entry: PendingPublication, failure: PendingPublication['failure']): void {
  writePrivateJson(pendingPath(root, entry.id), { ...entry, failure });
}

/** Explicit close recovery retains the complete failed receipt; it never acknowledges publication. */
export function retireRefusedPublications(root: string, entries: PendingPublication[]): void {
  for (const entry of entries) {
    if (!entry.failure) refuse('JOB_PUBLISH_PENDING', 'project.json: an unfailed publication cannot be retired; run rig-create job reconcile first');
    const directory = join(jobPrivateRoot(root), 'retired-publications');
    privateDirectory(directory);
    const pending = pendingPath(root, entry.id);
    const receipt = JSON.stringify(entry);
    // The active ID deduplicates pending work. A later retirement of that ID
    // may carry a different generation or failure. Keep the first path readable.
    let path = join(directory, `${entry.id}.json`);
    if (existsSync(path) && JSON.stringify(readReceipt(path)) !== receipt) {
      path = join(directory, `${entry.id}-${jobHash(receipt)}.json`);
    }
    if (!existsSync(path)) writePrivateJson(path, entry);
    else if (JSON.stringify(readReceipt(path)) !== receipt) {
      refuse('JOB_OUTBOX_INVALID', 'project.json: retirement identity conflicts with a retained receipt; restore the original writer-owned archive');
    }
    rmSync(pending);
    syncDirectory(join(jobPrivateRoot(root), 'outbox'));
  }
}

export async function reconcilePublication(root: string, entry: PendingPublication,
  publish: (entry: PendingPublication) => Promise<unknown>): Promise<void> {
  const bytes = readProjectBytes(root);
  if (publicationVersionHash(bytes, entry.result) !== entry.versionHash) {
    refuse('JOB_PUBLICATION_STALE', 'project.json: the pending version entry is absent or changed; restore that retained version and its files before rig-create job reconcile');
  }
  const recordHash = jobHash(bytes);
  if (recordHash !== entry.recordHash) {
    entry.recordHash = recordHash;
    delete entry.generation;
    delete entry.commit;
    if (!isRecordResult(entry.result) && entry.result.selector?.kind === 'current') {
      entry.result = { ...entry.result, selector: { ...entry.result.selector, record: recordHash } };
    }
  }
  entry.phase = 'pending';
  failPublication(root, entry, entry.failure);
  await publish(entry);
  rmSync(pendingPath(root, entry.id));
  syncDirectory(join(jobPrivateRoot(root), 'outbox'));
}

export function pendingPublicationHoles(root: string, readOnly = false): { code: string; path: string; message: string }[] {
  try {
    if (!existsSync(root) || !pendingDirectory(root)) return [];
    const release = readOnly ? null : acquireJobLock(root, false);
    let entries: PendingPublication[];
    try { entries = pendingPublications(root, release !== null); }
    finally { release?.(); }
    return entries.map(entry => {
      const changed = currentVersionHash(root, entry) !== entry.versionHash;
      return {
        code: changed ? 'JOB_PUBLICATION_STALE' : 'JOB_PUBLISH_PENDING', path: 'project.json',
        message: `project.json: HOLE publication ${entry.id} for version hash ${entry.versionHash} ${changed ? 'has a changed or missing version' : 'is pending'}${entry.failure ? ` (${entry.failure.code}: ${entry.failure.message})` : ''}; restore the retained version/files and run rig-create job reconcile`,
      };
    });
  } catch {
    return [{ code: 'JOB_OUTBOX_INVALID', path: 'project.json', message: 'project.json: HOLE private publication outbox is unreadable; restore its owner-only bytes before rig-create job reconcile' }];
  }
}

/** The writers use the same two-space JSON serialization for version entries.
 * Whole-record bytes are retained only for Review's current freeze/attempt.
 */
export function publicationVersionHash(bytes: Buffer, result: PublicationResult): string | null {
  const project = publicationProject(bytes);
  return isRecordResult(result) ? jobHash(bytes) : selectedVersionHash(project, result);
}

function selectedVersionHash(project: JsonObject, result: PublicationResult): string | null {
  const selector = result.selector;
  if (!selector) refuse('JOB_PUBLICATION_INVALID', 'project.json: publication requires a result selector; restore the writer result');
  if (selector.kind === 'current' && !CURRENT_PUBLICATION_OUTPUTS.includes(selector.output)) {
    refuse('JOB_PUBLICATION_INVALID', 'project.json: unknown current output; restore the writer selector for parts, rig or direction');
  }
  const text = selector.kind === 'current' ? currentVersionText(project, selector.output)
    : selector.kind === 'draft' ? draftVersionText(project, selector.id)
    : numberedVersionText(project, selector.version);
  return text === null ? null : jobHash(text);
}

export interface AcknowledgedPublication extends PublicationEvidence {
  schema: 'rig-create/job-acknowledged@1';
  jobId: string;
  publicationId: string;
  generation: number;
  requestId: string;
  result: PendingPublication['result'];
  versionHash: string;
  /** The subjects the published context declared. Receipts written before they were retained omit it. */
  subjects?: readonly PublicationSubject[];
}

function acknowledgedPath(root: string, jobId: string, publicationId: string): string {
  return join(jobPrivateRoot(root), 'acknowledged-publications', `${jobHash(JSON.stringify([jobId, publicationId]))}.json`);
}

/** Persist the version identity before the pending publication is removed. */
export function acknowledgePublication(entry: PendingPublication, publicationId: string, generation: number, requestId: string, subjects?: readonly PublicationSubject[], draftSource?: AcknowledgedPublication['draftSource'], draftReview?: AcknowledgedPublication['draftReview'],
  evidence: Pick<AcknowledgedPublication, 'interview' | 'partsDisplay' | 'seeded'> = {},
): void {
  const { interview, partsDisplay, seeded } = evidence;
  if (!publicationIdentifier(publicationId) || !Number.isSafeInteger(generation) || generation < 0 || !isSha256(entry.versionHash)) {
    refuse('JOB_OUTBOX_INVALID', 'project.json: publication acknowledgment lacks its identity; reconcile the original pending publication');
  }
  if (Object.hasOwn(evidence, 'seeded') && seeded !== true) {
    refuse('JOB_OUTBOX_INVALID', 'project.json: publication acknowledgment has an invalid seeded marker; reconcile the original pending publication');
  }
  if (partsDisplay !== undefined && (entry.result.selector?.kind !== 'current' || entry.result.selector.output !== 'parts' || !validPartsDisplay(partsDisplay))) {
    refuse('JOB_OUTBOX_INVALID', 'project.json: Review acknowledgment lacks a sealed current Parts display; publish current Parts again');
  }
  const receipt: AcknowledgedPublication = { schema: 'rig-create/job-acknowledged@1', jobId: entry.jobId,
    publicationId, generation, requestId, result: entry.result, versionHash: entry.versionHash,
    ...(subjects === undefined ? {} : { subjects }), ...(draftSource === undefined ? {} : { draftSource }),
    ...(draftReview === undefined ? {} : { draftReview }), ...(interview === undefined ? {} : { interview }),
    ...(partsDisplay === undefined ? {} : { partsDisplay }), ...(seeded === true ? { seeded } : {}) };
  validateAcknowledgment(receipt, entry.jobId, publicationId);
  const path = acknowledgedPath(entry.root, entry.jobId, publicationId);
  let existing: unknown;
  try { existing = readReceipt(path); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  if (existing !== undefined && !isDeepStrictEqual(existing, receipt)) {
    refuse('JOB_OUTBOX_INVALID', 'project.json: acknowledgment identity conflicts with retained receipt; restore the original publication receipt');
  }
  if (existing === undefined) writePrivateJson(path, receipt);
}

export function readAcknowledgedPublication(root: string, jobId: string, publicationId: string): AcknowledgedPublication | null {
  const directory = join(jobPrivateRoot(root), 'acknowledged-publications');
  if (!existsSync(directory)) return null;
  privateDirectory(directory);
  let value: AcknowledgedPublication;
  try { value = readReceipt(acknowledgedPath(root, jobId, publicationId)) as AcknowledgedPublication; }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw error; }
  validateAcknowledgment(value, jobId, publicationId);
  return value;
}

function validateAcknowledgment(value: AcknowledgedPublication, jobId: string, publicationId: string): void {
  const result = value?.result;
  const selector = result?.selector;
  if (value?.schema !== 'rig-create/job-acknowledged@1' || value.jobId !== jobId || value.publicationId !== publicationId
    || !isSha256(value.versionHash) || !Number.isSafeInteger(value.generation) || value.generation < 0
    || typeof value.requestId !== 'string' || !result || typeof result !== 'object' || (!isRecordResult(result) && !selector)
    || value.subjects !== undefined && (!Array.isArray(value.subjects) || Array.from(value.subjects).some(subject => subject === null || typeof subject !== 'object' || typeof subject.kind !== 'string'))
    || !validPublicationEvidence(value, {
      draft: selector?.kind === 'draft',
      parts: selector?.kind === 'current' && selector.output === 'parts',
      optionSet: isRecordResult(result) && result.kind === 'option-set',
    })) {
    refuse('JOB_OUTBOX_INVALID', 'project.json: acknowledged publication receipt is malformed; restore its owner-only original');
  }
}

export function acknowledgedInterviewCitation(root: string, jobId: string, publicationId: string,
  shown: PublishedInterviewSet, projectBytes: Buffer): JsonObject | undefined {
  if (!publicationIdentifier(jobId) || !publicationIdentifier(publicationId)) return;
  const receipt = readAcknowledgedPublication(root, jobId, publicationId);
  if (!receipt || !isRecordResult(receipt.result) || receipt.result.kind !== 'option-set') return;
  const questions = receipt.result.sets ?? [receipt.result];
  if (!questions.some(row => row.questionId === shown.questionId && row.setId === shown.setId)) return;
  const evidence = receipt.interview;
  if (evidence) {
    if (evidence.sets.filter(row => isDeepStrictEqual(row, shown)).length !== 1) return;
  } else if (receipt.versionHash !== jobHash(projectBytes)) {
    // Before exact set rows were retained, only the original published record seals the pending binding.
    return;
  }
  return { job_id: jobId, publication_id: publicationId, question: shown.questionId, set_id: shown.setId,
    option_set: { path: shown.path, sha256: shown.sha256 },
    ...(evidence?.publishedAt === undefined ? {} : { published_at: evidence.publishedAt }) };
}

export function currentDirectionPublicationVersion(project: JsonObject): string | null {
  if (!hasDirectionSpec(project)) return null;
  const text = currentVersionText(project, 'direction');
  return text === null ? null : jobHash(text);
}

/** Resolve an acknowledgment only in the writer-bound job for this canonical project. */
export function acknowledgedDirectionCitation(root: string, project: JsonObject, publicationId?: string): DirectionPublicationCitation | undefined {
  const version = currentDirectionPublicationVersion(project);
  if (version === null) return;
  try {
    root = realpathSync(root);
    const binding = readWriterBinding(root);
    if (!binding || binding.identity.root !== root || !publicationIdentifier(binding.jobId)) return;
    const { jobId } = binding;
    const privateRoot = jobPrivateRoot(root);
    const directory = join(privateRoot, 'acknowledged-publications');
    assertPrivateDirectory(privateRoot);
    assertPrivateDirectory(directory);

    const citationFor = (receipt: AcknowledgedPublication): DirectionPublicationCitation | undefined => {
      const selector = receipt.result.selector;
      if (isRecordResult(receipt.result) || receipt.result.path !== 'review-live.json'
        || selector?.kind !== 'current' || selector.output !== 'direction' || Object.keys(selector).length !== 3
        || receipt.versionHash !== version) return;
      const citation = { subject: 'current.direction', job_id: jobId, publication_id: receipt.publicationId,
        generation: receipt.generation, request_sha256: receipt.requestId,
        record_sha256: selector.record, version_sha256: receipt.versionHash,
        ...(receipt.seeded === true ? { seeded: receipt.seeded } : {}) };
      return isDirectionPublicationCitation(citation) ? citation : undefined;
    };
    if (publicationId === undefined) return latestDirectionCitation(retainedReceipts(root, jobId, true), citationFor);
    const receipt = publicationIdentifier(publicationId) && readAcknowledgedPublication(root, jobId, publicationId);
    return receipt ? citationFor(receipt) : undefined;
  } catch { return undefined; }
}

/** Directory entries are untrusted hints. Only the matching private receipt supplies evidence. */
function* retainedReceipts(root: string, jobId?: string, sorted = false): Iterable<AcknowledgedPublication> {
  const directory = join(jobPrivateRoot(root), 'acknowledged-publications');
  const names = readdirSync(directory);
  for (const name of sorted ? names.sort() : names) {
    if (!/^[a-f0-9]{64}\.json$/.test(name)) continue;
    try {
      const stub = readReceipt(join(directory, name)) as Partial<AcknowledgedPublication>;
      const boundJob = jobId ?? stub.jobId;
      if (boundJob === undefined || stub.jobId !== boundJob || (jobId === undefined && !publicationIdentifier(boundJob))
        || !publicationIdentifier(stub.publicationId)
        || basename(acknowledgedPath(root, boundJob, stub.publicationId)) !== name) continue;
      const receipt = readAcknowledgedPublication(root, boundJob, stub.publicationId);
      if (receipt) yield receipt;
    } catch { /* An unreadable receipt cannot establish a publication. */ }
  }
}

/** Retained current Parts publications, including older receipts that lack source evidence. */
export function currentPartsPublicationVersion(project: JsonObject): string | null {
  const text = currentVersionText(project, 'parts');
  return text === null ? null : jobHash(text);
}

export function currentPartsPublications(root: string, project: JsonObject): AcknowledgedPublication[] {
  const versionHash = currentPartsPublicationVersion(project);
  if (versionHash === null) return [];
  return retainedPartsPublications(root).filter(receipt => receipt.versionHash === versionHash);
}

/** Read across output versions so a later publication cannot erase the previous display. */
export function retainedPartsPublications(root: string): AcknowledgedPublication[] {
  try {
    return Array.from(retainedReceipts(root)).filter(receipt =>
      receipt.result.selector?.kind === 'current' && receipt.result.selector.output === 'parts');
  } catch { return []; }
}

/** Recover the exact published Parts node and its sealed PNG inventory. */
export function committedPartsPublication(
  root: string, receipt: AcknowledgedPublication, manifestPath: string,
): { node: JsonObject; inventory: PublishedPartsInventory } | undefined {
  const { result, versionHash } = receipt;
  const selector = result.selector;
  if (selector?.kind !== 'current' || selector.output !== 'parts'
    || !isSha256(selector.record) || result.path !== 'review-live.json') return;
  return committedPartsInventory(root, selector.record, versionHash, manifestPath, result.path, jobHash);
}

/** A later, acknowledged Parts display can supersede the manifest on an older act. */
export function laterAcknowledgedPartsDisplay(
  root: string, jobId: string, previousId: string, project: Record<string, unknown>,
): boolean {
  try {
    const previous = readAcknowledgedPublication(root, jobId, previousId);
    if (previous?.result.selector?.kind !== 'current' || previous.result.selector.output !== 'parts') return false;
    const version = publicationVersionHash(Buffer.from(JSON.stringify(project)), previous.result);
    if (version === null) return false;
    for (const receipt of retainedReceipts(root, jobId)) {
      if (receipt.generation > previous.generation && receipt.versionHash === version
        && receipt.result.selector?.kind === 'current' && receipt.result.selector.output === 'parts') return true;
    }
    return false;
  } catch { return false; }
}
