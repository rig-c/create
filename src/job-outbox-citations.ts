import { realpathSync } from './check-reads.ts';
import { isDeepStrictEqual } from 'node:util';
import { publicationIdentifier, type PublishedInterviewSet } from './interview-publication.ts';
import { type AcknowledgedPublication, readAcknowledgedPublication, retainedReceipts } from './job-outbox-acknowledgment.ts';
import type { PublishedPartsInventory } from './job-outbox-acknowledged.ts';
import { type DirectionPublicationCitation, latestDirectionCitation, isDirectionPublicationCitation } from './job-outbox-direction.ts';
import { isSha256 } from './job-outbox-json.ts';
import { committedPartsInventory } from './job-outbox-parts.ts';
import { publicationVersionHash } from './job-outbox-result.ts';
import { isRecordResult, jobHash, readWriterBinding } from './job-outbox-storage.ts';
import { currentVersionText, hasDirectionSpec } from './job-outbox-version.ts';
import type { JsonObject } from './templates.ts';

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
