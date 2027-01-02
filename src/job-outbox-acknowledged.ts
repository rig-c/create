import type { JobModelSourceBinding } from '@rig-c/review/job-host';
import { isInterviewPublication, type InterviewPublication } from './interview-publication.ts';
import { isSha256 } from './job-outbox-json.ts';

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
  if (typeof value !== 'string') return false;
  const match = /^(\d{4})-(\d\d)-(\d\d)T(\d\d):(\d\d):(\d\d)(?:\.\d+)?Z$/.exec(value);
  if (!match) return false;
  const [year, month, day, hour, minute, second] = match.slice(1).map(Number);
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) return false;
  const check = new Date(Date.UTC(year!, month! - 1, day!, hour!, minute!, second!));
  return check.getUTCFullYear() === year && check.getUTCMonth() === month! - 1 && check.getUTCDate() === day
    && check.getUTCHours() === hour && check.getUTCMinutes() === minute && check.getUTCSeconds() === second;
}

export function validPartsDisplay(value: unknown): value is AcknowledgedPartsDisplay {
  if (!value || typeof value !== 'object') return false;
  const display = value as Partial<AcknowledgedPartsDisplay>;
  return isSha256(display.sourceHash) && isPublicationTime(display.observedAt)
    && (display.publishedAt === undefined || isPublicationTime(display.publishedAt))
    && (display.beforePublishAt === undefined || isPublicationTime(display.beforePublishAt)
      && Date.parse(display.beforePublishAt) <= Date.parse(display.observedAt))
    && typeof display.parts?.enumeratorVersion === 'string' && typeof display.parts?.manifest?.path === 'string'
    && isSha256(display.parts.manifest.sha256)
    && Array.isArray(display.parts.images) && display.parts.images.length > 0
    && Array.from(display.parts.images).every(image => image && typeof image.path === 'string' && typeof image.role === 'string'
      && isSha256(image.sha256));
}

export interface PublicationEvidence {
  /** Review's joined source and record hashes for a rigging draft publication. */
  draftSource?: { sourceHash: string; projectHash: string };
  draftReview?: { projectHash: string; sourceHash: string; model: { path: string; sha256: string }; painting: { path: string; sha256: string } };
  /** Exact set bindings and optional producer clock returned by Review. */
  interview?: InterviewPublication;
  partsDisplay?: AcknowledgedPartsDisplay;
  seeded?: true;
}

export function validPublicationEvidence(
  value: PublicationEvidence, { draft, parts, optionSet }: { draft: boolean; parts: boolean; optionSet: boolean },
): boolean {
  if (Object.hasOwn(value, 'seeded') && value.seeded !== true) return false;
  if (value.interview !== undefined && (!optionSet || !isInterviewPublication(value.interview)
    || Array.from(value.interview.sets).some(set => set === undefined))) return false;
  if (value.partsDisplay !== undefined && (!parts || !validPartsDisplay(value.partsDisplay))) return false;
  const { draftSource, draftReview } = value;
  if (draftSource !== undefined && (!draft || !isSha256(draftSource?.sourceHash) || !isSha256(draftSource?.projectHash))) return false;
  return draftReview === undefined || (draft && !!draftReview
    && isSha256(draftReview.sourceHash) && isSha256(draftReview.projectHash)
    && [draftReview.model, draftReview.painting].every(file => typeof file?.path === 'string' && isSha256(file.sha256)));
}
