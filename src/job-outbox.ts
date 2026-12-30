import { closeSync, constants, fsyncSync, openSync, rmSync, writeFileSync } from 'node:fs';
import { existsSync, readFileSync, readdirSync, realpathSync } from './check-reads.ts';
import { basename, join, posix } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { spawnGitSync } from './git-spawn.ts';
import { type JobModelSourceBinding } from '@rig-c/review/job-host';
import { refuse } from './refusal.ts';
import { requireOwnerLanguage } from './owner-language.ts';
import {
  isInterviewPublication, publicationIdentifier, type InterviewPublication, type PublishedInterviewSet,
} from './interview-publication.ts';
import { type Json, type JsonObject } from './templates.ts';
import {
  type PublicationSubject, jobHash, type WriterBinding, type PublicationResult,
  isRecordResult, type PendingPublication, acquireJobLock, jobPrivateRoot, ensureJobPrivateIgnores,
  privateDirectory, assertPrivateDirectory, assertPrivateFile, privateJson, syncDirectory,
  writePrivateJson, readWriterBinding,
} from './job-outbox-storage.ts';

export {
  type PublicationSubject, CURRENT_PUBLICATION_OUTPUTS, type CurrentPublicationOutput,
  type CurrentPublicationSelector, type NumberedPublicationSelector, type CreateJobSelector,
  type PackagePublicationResult, JOB_BINDING_FILE, JOB_OUTBOX_DIRECTORY, jobHash, type JobIdentity,
  type WriterBinding, type PublicationResult, isRecordResult, type PendingPublication, acquireJobLock,
  tryJobDirectoryLock, jobPrivateRoot, jobHostStateRoot, ensureJobPrivateIgnores, privateDirectory,
  privateJson, writePrivateJson, readWriterBinding, refuseJobIdentityMismatch, assertJobIdentity,
} from './job-outbox-storage.ts';

const DIRECTION_SPEC_PATH = 'specs/direction/direction.json';

export function enqueuePublication<R extends PublicationResult>(
  root: string, binding: WriterBinding, result: R, intentBytes?: Buffer, commit?: string,
  options: { privateIgnoresChecked?: boolean } = {},
): PendingPublication & { result: R } {
  const bytes = intentBytes ?? readFileSync(join(root, 'project.json'));
  requireOwnerLanguage(JSON.parse(bytes.toString('utf8')) as JsonObject);
  const recordHash = jobHash(bytes);
  const versionHash = publicationVersionHash(bytes, result);
  if (versionHash === null) refuse('JOB_PUBLICATION_INVALID', 'project.json: publication version is absent; restore the recorded rig/post before publishing');
  const id = jobHash(JSON.stringify([binding.jobId, versionHash, result]));
  const pending: PendingPublication & { result: R } = {
    schema: 'rig-create/job-pending@1', root: realpathSync(root), id, jobId: binding.jobId, origin: binding.origin,
    identity: binding.identity, recordHash, versionHash,
    ...(commit !== undefined ? { commit } : {}),
    ...(intentBytes && publicationVersionHash(readFileSync(join(root, 'project.json')), result) !== versionHash
      ? { previousVersionHash: publicationVersionHash(readFileSync(join(root, 'project.json')), result) ?? undefined } : {}),
    result, failure: null, phase: intentBytes ? 'intent' : 'pending',
  };
  if (!options.privateIgnoresChecked) ensureJobPrivateIgnores(root);
  const path = pendingPath(root, id);
  if (existsSync(path)) return privateJson(path) as PendingPublication & { result: R };
  writePrivateJson(path, pending);
  return pending;
}

/** The writers use the same two-space JSON serialization for version entries.
 * Whole-record bytes are retained only for Review's current freeze/attempt.
 */
export function publicationVersionHash(bytes: Buffer, result: PublicationResult): string | null {
  if (isRecordResult(result)) return jobHash(bytes);
  const selector = result.selector;
  if (!selector) refuse('JOB_PUBLICATION_INVALID', 'project.json: publication requires a result selector; restore the writer result');
  if (selector.kind === 'current') {
    const project = JSON.parse(bytes.toString('utf8')) as {
      current?: Record<string, { files?: unknown; built_from?: unknown }>;
    };
    const node = project.current?.[selector.output];
    if (!node || typeof node !== 'object' || !Array.isArray(node.files) || node.files.length === 0) return null;
    if (selector.output === 'direction') {
      const directionSpec = Array.isArray(node.built_from)
        ? node.built_from.find(
            (entry): entry is { path: string; sha256?: unknown } =>
              entry !== null && typeof entry === 'object' && (entry as { path?: unknown }).path === DIRECTION_SPEC_PATH,
          )
        : undefined;
      return jobHash(JSON.stringify([selector.output, node.files, directionSpec ?? null]));
    }
    return jobHash(JSON.stringify([selector.output, node.files]));
  }
  if (selector.kind === 'draft') {
    const project = JSON.parse(bytes.toString('utf8')) as { drafts?: { id: string }[] };
    const found = project.drafts?.filter(draft => draft.id === selector.id) ?? [];
    if (!found.length) return null;
    if (found.length !== 1) refuse('JOB_PUBLICATION_INVALID', 'project.json: draft identity is ambiguous; restore its unique entry');
    return jobHash(`${JSON.stringify(found[0], null, 2)}\n`);
  }
  const project = JSON.parse(bytes.toString('utf8')) as { versions?: { n: number; kind: string }[] };
  if (!Array.isArray(project.versions)) refuse('JOB_PUBLICATION_INVALID', 'project.json: versions must be an array; restore the recorded rig/post');
  const found = project.versions.filter(version => version.n === selector.version);
  if (!found.length) return null;
  if (found.length !== 1) refuse('JOB_PUBLICATION_INVALID', 'project.json: publication version is ambiguous; restore its unique rig/post entry');
  return jobHash(`${JSON.stringify(found[0], null, 2)}\n`);
}

function currentVersionHash(root: string, entry: PendingPublication): string | null {
  return publicationVersionHash(readFileSync(join(root, 'project.json')), entry.result);
}

function pendingPath(root: string, id: string): string {
  if (!/^[a-f0-9]{64}$/.test(id)) refuse('JOB_OUTBOX_INVALID', 'project.json: invalid pending identity; restore the writer-owned outbox');
  return join(jobPrivateRoot(root), 'outbox', `${id}.json`);
}

export function pendingPublications(root: string, recoverIntents = false): PendingPublication[] {
  const directory = join(jobPrivateRoot(root), 'outbox');
  if (!existsSync(directory)) return [];
  privateDirectory(directory);
  return readdirSync(directory).filter(name => name.endsWith('.json')).sort().flatMap(name => {
    const entry = privateJson(join(directory, name)) as PendingPublication;
    if (entry?.schema !== 'rig-create/job-pending@1' || !isSha256(entry.id) || `${entry.id}.json` !== name
      || entry.phase !== undefined && entry.phase !== 'intent' && entry.phase !== 'pending'
      || entry.root !== realpathSync(root) || !/^[a-f0-9]{64}$/.test(entry.recordHash)
      || entry.versionHash !== undefined && !/^[a-f0-9]{64}$/.test(entry.versionHash)
      || entry.previousVersionHash !== undefined && !/^[a-f0-9]{64}$/.test(entry.previousVersionHash)
      || entry.commit !== undefined && !/^[a-f0-9]{40}$/.test(entry.commit)
      || !entry.result || !entry.identity
      || entry.generationKeyed !== undefined && (entry.generationKeyed !== true || entry.result.selector?.kind !== 'current')) {
      refuse('JOB_OUTBOX_INVALID', 'project.json: malformed pending publication; restore the writer-owned outbox before reconciling');
    }
    if (!entry.versionHash) {
      if (jobHash(readFileSync(join(root, 'project.json'))) !== entry.recordHash) refuse('JOB_OUTBOX_INVALID', 'project.json: legacy receipt cannot identify its version after later edits; restore its original receipt/source before reconciling');
      entry.versionHash = currentVersionHash(root, entry) ?? undefined;
    }
    if (entry.phase === 'intent' && (currentVersionHash(root, entry) === null || entry.previousVersionHash !== undefined && currentVersionHash(root, entry) === entry.previousVersionHash)) {
      if (recoverIntents) discardIntent(root, entry);
      return [];
    }
    return [entry];
  });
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
  if (entry && existsSync(pendingPath(root, entry.id)) && (currentVersionHash(root, entry) === null || entry.previousVersionHash !== undefined && currentVersionHash(root, entry) === entry.previousVersionHash)) discardIntent(root, entry);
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
    if (existsSync(path) && JSON.stringify(privateJson(path)) !== receipt) {
      path = join(directory, `${entry.id}-${jobHash(receipt)}.json`);
    }
    if (!existsSync(path)) writePrivateJson(path, entry);
    else if (JSON.stringify(privateJson(path)) !== receipt) {
      refuse('JOB_OUTBOX_INVALID', 'project.json: retirement identity conflicts with a retained receipt; restore the original writer-owned archive');
    }
    rmSync(pending);
    syncDirectory(join(jobPrivateRoot(root), 'outbox'));
  }
}

export async function reconcilePublication(root: string, entry: PendingPublication,
  publish: (entry: PendingPublication) => Promise<unknown>): Promise<void> {
  if (currentVersionHash(root, entry) !== entry.versionHash) {
    refuse('JOB_PUBLICATION_STALE', 'project.json: the pending version entry is absent or changed; restore that retained version and its files before rig-create job reconcile');
  }
  const recordHash = jobHash(readFileSync(join(root, 'project.json')));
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
    if (!existsSync(root) || !existsSync(join(jobPrivateRoot(root), 'outbox'))) return [];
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

export interface AcknowledgedPublication {
  schema: 'rig-create/job-acknowledged@1';
  jobId: string;
  publicationId: string;
  generation: number;
  requestId: string;
  result: PendingPublication['result'];
  versionHash: string;
  /** The subjects the published context declared. Receipts written before they were retained omit it. */
  subjects?: readonly PublicationSubject[];
  /** Review's joined source and record hashes for a rigging draft publication. */
  draftSource?: { sourceHash: string; projectHash: string };
  draftReview?: { projectHash: string; sourceHash: string; model: { path: string; sha256: string }; painting: { path: string; sha256: string } };
  /** Exact set bindings and optional producer clock returned by Review. */
  interview?: InterviewPublication;
  partsDisplay?: AcknowledgedPartsDisplay;
  seeded?: true;
}

export interface AcknowledgedPartsDisplay {
  sourceHash: string;
  parts: NonNullable<JobModelSourceBinding['parts']>;
  observedAt: string;
  publishedAt?: string;
  /** Local observation preceding a verified generation change, when this reply proved a fresh publication. */
  beforePublishAt?: string;
}

export type PublishedPartsInventory = Pick<AcknowledgedPartsDisplay['parts'], 'manifest' | 'images'>;

export function isPublicationTime(value: unknown): value is string {
  return typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z$/.test(value) && Number.isFinite(Date.parse(value));
}

export function validPartsDisplay(value: unknown): value is AcknowledgedPartsDisplay {
  if (!value || typeof value !== 'object') return false;
  const display = value as Partial<AcknowledgedPartsDisplay>;
  const digest = /^[a-f0-9]{64}$/;
  return typeof display.sourceHash === 'string' && digest.test(display.sourceHash) && isPublicationTime(display.observedAt)
    && (display.publishedAt === undefined || isPublicationTime(display.publishedAt))
    && (display.beforePublishAt === undefined || isPublicationTime(display.beforePublishAt)
      && Date.parse(display.beforePublishAt) <= Date.parse(display.observedAt))
    && typeof display.parts?.enumeratorVersion === 'string' && typeof display.parts?.manifest?.path === 'string'
    && typeof display.parts.manifest.sha256 === 'string' && digest.test(display.parts.manifest.sha256)
    && Array.isArray(display.parts.images) && display.parts.images.length > 0
    && display.parts.images.every(image => image && typeof image.path === 'string' && typeof image.role === 'string'
      && typeof image.sha256 === 'string' && digest.test(image.sha256));
}

function acknowledgedPath(root: string, jobId: string, publicationId: string): string {
  return join(jobPrivateRoot(root), 'acknowledged-publications', `${jobHash(JSON.stringify([jobId, publicationId]))}.json`);
}

/** Persist the version identity before the pending publication is removed. */
export function acknowledgePublication(entry: PendingPublication, publicationId: string, generation: number, requestId: string, subjects?: readonly PublicationSubject[], draftSource?: AcknowledgedPublication['draftSource'], draftReview?: AcknowledgedPublication['draftReview'],
  evidence: Pick<AcknowledgedPublication, 'interview' | 'partsDisplay' | 'seeded'> = {},
): void {
  const { interview, partsDisplay, seeded } = evidence;
  if (!publicationIdentifier(publicationId) || !Number.isSafeInteger(generation) || generation < 0 || !entry.versionHash) {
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
  const path = acknowledgedPath(entry.root, entry.jobId, publicationId);
  let existing: unknown;
  try { existing = privateJson(path); }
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
  try { value = privateJson(acknowledgedPath(root, jobId, publicationId)) as AcknowledgedPublication; }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw error; }
  const review = value?.draftReview;
  if (value?.schema !== 'rig-create/job-acknowledged@1' || value.jobId !== jobId || value.publicationId !== publicationId
    || !/^[a-f0-9]{64}$/.test(value.versionHash) || !Number.isSafeInteger(value.generation) || value.generation < 0
    || typeof value.requestId !== 'string' || !value.result || (!isRecordResult(value.result) && !value.result.selector)
    || Object.hasOwn(value, 'seeded') && value.seeded !== true
    || value.interview !== undefined && (!isRecordResult(value.result) || value.result.kind !== 'option-set' || !isInterviewPublication(value.interview))
    || value.subjects !== undefined && (!Array.isArray(value.subjects) || value.subjects.some(subject => subject === null || typeof subject !== 'object' || typeof subject.kind !== 'string'))
    || value.partsDisplay !== undefined && (value.result.selector?.kind !== 'current' || value.result.selector.output !== 'parts' || !validPartsDisplay(value.partsDisplay))
    || value.draftSource !== undefined && (value.result.selector?.kind !== 'draft'
      || !/^[a-f0-9]{64}$/.test(value.draftSource?.sourceHash) || !/^[a-f0-9]{64}$/.test(value.draftSource?.projectHash))
    || review !== undefined && (value.result.selector?.kind !== 'draft' || !review
      || !/^[a-f0-9]{64}$/.test(review.sourceHash) || !/^[a-f0-9]{64}$/.test(review.projectHash)
      || [review.model, review.painting].some(file => typeof file?.path !== 'string' || !/^[a-f0-9]{64}$/.test(file.sha256)))) {
    refuse('JOB_OUTBOX_INVALID', 'project.json: acknowledged publication receipt is malformed; restore its owner-only original');
  }
  return value;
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

function isJsonObject(value: Json | undefined): value is JsonObject {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function currentDirectionPublicationVersion(project: JsonObject): string | null {
  const direction = isJsonObject(project.current) ? project.current.direction : undefined;
  if (!isJsonObject(direction) || !Array.isArray(direction.built_from)) return null;
  const spec = direction.built_from.filter(isJsonObject).find(entry => entry.path === DIRECTION_SPEC_PATH);
  if (!isSha256(spec?.sha256)) return null;
  return publicationVersionHash(Buffer.from(JSON.stringify({ current: { direction } })), {
    path: 'review-live.json', selector: { kind: 'current', output: 'direction', record: '' },
  });
}

function isSha256(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
}

type DirectionPublicationCitation = JsonObject & { publication_id: string; generation: number; version_sha256: string; seeded?: true };

export function isDirectionPublicationCitation(value: Json | undefined): value is DirectionPublicationCitation {
  return isJsonObject(value) && value.subject === 'current.direction'
    && (Object.hasOwn(value, 'seeded') ? Object.keys(value).length === 8 && value.seeded === true : Object.keys(value).length === 7)
    && publicationIdentifier(value.job_id) && publicationIdentifier(value.publication_id)
    && typeof value.generation === 'number' && Number.isSafeInteger(value.generation) && value.generation >= 0
    && isSha256(value.request_sha256) && isSha256(value.record_sha256) && isSha256(value.version_sha256);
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

    const citationFor = (id: string): DirectionPublicationCitation | undefined => {
      const receipt = readAcknowledgedPublication(root, jobId, id);
      const selector = receipt?.result.selector;
      if (!receipt || isRecordResult(receipt.result) || receipt.result.path !== 'review-live.json'
        || selector?.kind !== 'current' || selector.output !== 'direction' || Object.keys(selector).length !== 3
        || receipt.versionHash !== version) return;
      const citation = { subject: 'current.direction', job_id: jobId, publication_id: id,
        generation: receipt.generation, request_sha256: receipt.requestId,
        record_sha256: selector.record, version_sha256: receipt.versionHash,
        ...(receipt.seeded === true ? { seeded: receipt.seeded } : {}) };
      return isDirectionPublicationCitation(citation) ? citation : undefined;
    };
    if (publicationId !== undefined) return publicationIdentifier(publicationId) ? citationFor(publicationId) : undefined;

    let latest: DirectionPublicationCitation | undefined;
    for (const name of readdirSync(directory).sort()) {
      if (!/^[a-f0-9]{64}\.json$/.test(name)) continue;
      try {
        const stub = privateJson(join(directory, name)) as Partial<AcknowledgedPublication> | null;
        if (stub?.jobId !== jobId || !publicationIdentifier(stub.publicationId)
          || basename(acknowledgedPath(root, jobId, stub.publicationId)) !== name) continue;
        const citation = citationFor(stub.publicationId);
        if (citation && (!latest || citation.generation > latest.generation)) latest = citation;
      } catch { /* An unreadable receipt cannot establish a publication. */ }
    }
    return latest;
  } catch { return undefined; }
}

/** Retained current Parts publications, including older receipts that lack source evidence. */
export function currentPartsPublicationVersion(project: JsonObject): string | null {
  return publicationVersionHash(Buffer.from(JSON.stringify(project)), {
    path: 'review-live.json', selector: { kind: 'current', output: 'parts', record: '' },
  });
}

export function currentPartsPublications(root: string, project: JsonObject): AcknowledgedPublication[] {
  const versionHash = currentPartsPublicationVersion(project);
  if (versionHash === null) return [];
  return retainedPartsPublications(root).filter(receipt => receipt.versionHash === versionHash);
}

/** Read across output versions so a later publication cannot erase the previous display. */
export function retainedPartsPublications(root: string): AcknowledgedPublication[] {
  const directory = join(jobPrivateRoot(root), 'acknowledged-publications');
  try {
    return readdirSync(directory).flatMap(name => {
      if (!/^[a-f0-9]{64}\.json$/.test(name)) return [];
      try {
        const stub = privateJson(join(directory, name)) as AcknowledgedPublication;
        if (!publicationIdentifier(stub?.jobId) || !publicationIdentifier(stub.publicationId)
          || basename(acknowledgedPath(root, stub.jobId, stub.publicationId)) !== name) return [];
        const receipt = readAcknowledgedPublication(root, stub.jobId, stub.publicationId);
        return receipt?.result.selector?.kind === 'current' && receipt.result.selector.output === 'parts'
          ? [receipt] : [];
      } catch { return []; }
    });
  } catch { return []; }
}

/** Recover the exact published Parts node and its sealed PNG inventory. */
export function committedPartsPublication(
  root: string, receipt: AcknowledgedPublication, manifestPath: string,
): { node: JsonObject; inventory: PublishedPartsInventory } | undefined {
  const { result, versionHash } = receipt;
  const selector = result.selector;
  if (selector?.kind !== 'current' || selector.output !== 'parts'
    || !/^[a-f0-9]{64}$/.test(selector.record) || result.path !== 'review-live.json') return;
  const subject = `publish: current parts ${selector.record.slice(0, 12)}`;
  const history = spawnGitSync(['log', '--no-show-signature', '--format=%H%x09%s', '--fixed-strings', `--grep=${subject}`, '--', result.path],
    { cwd: root, encoding: 'utf8', optionalLocks: false, replaceObjects: false });
  if (history.status !== 0) return;
  const directory = posix.dirname(manifestPath);
  for (const row of history.stdout.trimEnd().split('\n')) {
    const [commit, title] = row.split('\t');
    if (!commit || !/^[a-f0-9]{40}$/.test(commit) || title !== subject) continue;
    const blob = (path: string): Buffer | undefined => {
      const shown = spawnGitSync(['show', `${commit}:./${path}`], { cwd: root, optionalLocks: false, replaceObjects: false });
      if (shown.status === 0) return shown.stdout;
    };
    const record = blob('project.json');
    if (!record || jobHash(record) !== selector.record) continue;
    try {
      if (publicationVersionHash(record, result) !== versionHash) continue;
      const project = JSON.parse(record.toString('utf8')) as {
        current?: { parts?: JsonObject & { files?: { path: string; sha256: string }[] } };
      };
      const node = project.current?.parts;
      if (!node || !Array.isArray(node.files)) continue;
      const files = node.files;
      const hashes = new Map(files.map(file => [file.path, file.sha256]));
      const packageBytes = blob(result.path);
      if (!packageBytes || hashes.size !== files.length) continue;
      const pack = JSON.parse(packageBytes.toString('utf8')) as {
        schema?: string; id?: string; title?: string; revision?: string; references?: { type: string; path: string; label: string }[];
        producer?: { parts?: string };
      };
      if (pack.schema !== 'rig-review/1' || pack.id !== 'create' || pack.title !== 'current parts'
        || pack.revision !== selector.record.slice(0, 12) || !Array.isArray(pack.references)
        || (pack.producer !== undefined && pack.producer?.parts !== directory)) continue;
      const verifyFile = (path: string): string | undefined => {
        const sha256 = hashes.get(path);
        if (!sha256 || !/^[a-f0-9]{64}$/.test(sha256)) return;
        const bytes = blob(path);
        if (bytes && jobHash(bytes) === sha256) return sha256;
      };
      const manifestSha = verifyFile(manifestPath);
      if (!manifestSha) continue;
      const leafRoot = `${directory}/parts/`;
      const leaves = pack.references.filter(reference => typeof reference?.path === 'string' && reference.path.startsWith(leafRoot));
      const seen = new Set<string>();
      const images: PublishedPartsInventory['images'][number][] = [];
      for (const { type, path, label } of leaves) {
        const relative = path.slice(directory.length + 1);
        const role = label === `part ${relative}` ? 'part' : label === `alternate ${relative}` ? 'alternate' : undefined;
        if (type !== 'image' || !role || !/^parts\/[^/\\\0\r\n]+\.png$/.test(relative) || seen.has(path)) break;
        const sha256 = verifyFile(path);
        if (!sha256) break;
        seen.add(path);
        images.push({ path: relative, role, sha256 });
      }
      if (!images.length || images.length !== leaves.length || files.some(file => file.path.startsWith(leafRoot)
        && file.path.endsWith('.png') && !seen.has(file.path))) continue;
      return { node, inventory: { manifest: { path: manifestPath, sha256: manifestSha }, images } };
    } catch { /* Incomplete or malformed historical bytes do not establish a display. */ }
  }
}

/** A later, acknowledged Parts display can supersede the manifest on an older act. */
export function laterAcknowledgedPartsDisplay(
  root: string, jobId: string, previousId: string, project: Record<string, unknown>,
): boolean {
  try {
    const previous = readAcknowledgedPublication(root, jobId, previousId);
    if (previous?.result.selector?.kind !== 'current' || previous.result.selector.output !== 'parts') return false;
    const directory = join(jobPrivateRoot(root), 'acknowledged-publications');
    const version = publicationVersionHash(Buffer.from(JSON.stringify(project)), previous.result);
    if (version === null) return false;
    return readdirSync(directory).some(name => {
      if (!/^[a-f0-9]{64}\.json$/.test(name)) return false;
      try {
        const stub = privateJson(join(directory, name)) as AcknowledgedPublication;
        if (stub?.jobId !== jobId || typeof stub.publicationId !== 'string'
          || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(stub.publicationId)
          || basename(acknowledgedPath(root, jobId, stub.publicationId)) !== name) return false;
        const receipt = readAcknowledgedPublication(root, jobId, stub.publicationId);
        return !!receipt && receipt.generation > previous.generation && receipt.versionHash === version
          && receipt.result.selector?.kind === 'current' && receipt.result.selector.output === 'parts';
      } catch { return false; }
    });
  } catch { return false; }
}
