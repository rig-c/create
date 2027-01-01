import { publicationIdentifier } from './interview-publication.ts';
import { isSha256 } from './job-outbox-json.ts';
import { isJsonObject } from './job-outbox-version.ts';
import type { Json, JsonObject } from './templates.ts';

export type DirectionPublicationCitation = JsonObject & { publication_id: string; generation: number; version_sha256: string; seeded?: true };

export function isDirectionPublicationCitation(value: Json | undefined): value is DirectionPublicationCitation {
  return isJsonObject(value) && value.subject === 'current.direction'
    && (Object.hasOwn(value, 'seeded') ? Object.keys(value).length === 8 && value.seeded === true : Object.keys(value).length === 7)
    && publicationIdentifier(value.job_id) && publicationIdentifier(value.publication_id)
    && typeof value.generation === 'number' && Number.isSafeInteger(value.generation) && value.generation >= 0
    && isSha256(value.request_sha256) && isSha256(value.record_sha256) && isSha256(value.version_sha256);
}

export function latestDirectionCitation<T>(
  receipts: Iterable<T>, citationFor: (receipt: T) => DirectionPublicationCitation | undefined,
): DirectionPublicationCitation | undefined {
  let latest: DirectionPublicationCitation | undefined;
  for (const receipt of receipts) {
    const citation = citationFor(receipt);
    if (citation && (!latest || citation.generation > latest.generation)) latest = citation;
  }
  return latest;
}
