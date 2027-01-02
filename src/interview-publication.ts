import { isAbsolute, win32 } from 'node:path';
import type { JobPublicationV3 } from '@rig-c/review/job-host';
import { isStrictUtcInstant } from './iso-clock.ts';
import type { Json, JsonObject } from './templates.ts';

export interface PublishedInterviewSet {
  questionId: string;
  setId: string;
  path: string;
  sha256: string;
}

export interface InterviewPublication {
  publishedAt?: string;
  sets: readonly PublishedInterviewSet[];
}

export const publicationIdentifier = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(value);
const sha256 = (value: unknown): boolean => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const isObject = (value: Json | undefined): value is JsonObject => value !== null && typeof value === 'object' && !Array.isArray(value);
const utcInstant = isStrictUtcInstant;
const literalPublicationPath = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.trim() === value
  && !value.includes('\0') && !value.includes('\\') && !/[\uD800-\uDFFF]/u.test(value)
  && !isAbsolute(value) && !win32.isAbsolute(value)
  && value.split('/').every(piece => piece && piece !== '.' && piece !== '..');

export function isInterviewPublication(value: InterviewPublication | undefined): value is InterviewPublication {
  if (value === undefined || value === null || (value.publishedAt !== undefined && !utcInstant(value.publishedAt))
    || !Array.isArray(value.sets) || value.sets.length === 0) return false;
  for (let i = 0; i < value.sets.length; i++) {
    if (!Object.hasOwn(value.sets, i)) return false;
    const set = value.sets[i];
    if (!set || !publicationIdentifier(set.questionId) || !publicationIdentifier(set.setId)
      || !literalPublicationPath(set.path) || !sha256(set.sha256)) return false;
  }
  return true;
}

/** Copy Review's declared source identities, using the entire grouped publication when present. */
export function reviewInterviewPublication(value: Pick<JobPublicationV3, 'source' | 'publishedAt'>, recordHash: string): InterviewPublication | null {
  const source = value.source;
  if (!source || !Object.hasOwn(source, 'subject') || source.subject !== 'option-set' || source.projectHash !== recordHash) return null;
  const rows = source.optionSets ?? [{ questionId: source.selection.questionId, setId: source.selection.setId,
    optionSet: source.optionSet, optionSetFile: source.optionSetFile }];
  const sets = rows.flatMap(({ questionId, setId, optionSet, optionSetFile }) => optionSet.id === setId && optionSet.sha256 === optionSetFile.sha256
    ? [{ questionId, setId, path: optionSetFile.path, sha256: optionSetFile.sha256 }] : []);
  const publication = { sets, ...(value.publishedAt === undefined ? {} : { publishedAt: value.publishedAt }) };
  return sets.length === rows.length && isInterviewPublication(publication) ? publication : null;
}

export function matchesInterviewPublication(value: Json, question: string, setId: Json | undefined, binding: Json | undefined): value is JsonObject {
  return isObject(value) && publicationIdentifier(value.job_id) && publicationIdentifier(value.publication_id)
    && value.question === question && value.set_id === setId && isObject(binding) && isObject(value.option_set)
    && value.option_set.path === binding.path && value.option_set.sha256 === binding.sha256
    && (value.published_at === undefined || utcInstant(value.published_at));
}
