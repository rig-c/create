import { basename, join } from 'node:path';
import { readdirSync } from './check-reads.ts';
import { isDeepStrictEqual } from 'node:util';
import { publicationIdentifier } from './interview-publication.ts';
import { type PublicationEvidence, validPartsDisplay, validPublicationEvidence } from './job-outbox-acknowledged.ts';
import { isSha256 } from './job-outbox-json.ts';
import { privatePublicationDirectory, readReceipt } from './job-outbox-receipt.ts';
import { validPublicationResult } from './job-outbox-result.ts';
import { isRecordResult, jobHash, jobPrivateRoot, writePrivateJson, type PendingPublication, type PublicationSubject } from './job-outbox-storage.ts';
import { refuse } from './refusal.ts';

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
  privatePublicationDirectory(entry.root, 'acknowledged-publications');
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
  if (!privatePublicationDirectory(root, 'acknowledged-publications')) return null;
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
    || typeof value.requestId !== 'string' || !validPublicationResult(result)
    || value.subjects !== undefined && (!Array.isArray(value.subjects) || Array.from(value.subjects).some(subject => subject === null || typeof subject !== 'object' || typeof subject.kind !== 'string'))
    || !validPublicationEvidence(value, {
      draft: selector?.kind === 'draft',
      parts: selector?.kind === 'current' && selector.output === 'parts',
      optionSet: isRecordResult(result) && result.kind === 'option-set',
    })) {
    refuse('JOB_OUTBOX_INVALID', 'project.json: acknowledged publication receipt is malformed; restore its owner-only original');
  }
}

/** Directory entries are untrusted hints. Only the matching private receipt supplies evidence. */
export function* retainedReceipts(root: string, jobId?: string, sorted = false): Iterable<AcknowledgedPublication> {
  const directory = privatePublicationDirectory(root, 'acknowledged-publications');
  if (!directory) return;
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
