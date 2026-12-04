import type { JobPublicationV3 } from '@rig-c/review/job-host';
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
const utcInstant = (value: unknown): value is string => typeof value === 'string'
  && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z$/.test(value) && Number.isFinite(Date.parse(value));

export function isInterviewPublication(value: InterviewPublication | undefined): value is InterviewPublication {
  return value !== undefined && value !== null && (value.publishedAt === undefined || utcInstant(value.publishedAt))
    && Array.isArray(value.sets) && value.sets.length > 0 && value.sets.every(set => set && publicationIdentifier(set.questionId)
      && publicationIdentifier(set.setId) && typeof set.path === 'string' && set.path !== '' && sha256(set.sha256));
}

/** Copy Review's declared source identities, using the entire grouped publication when present. */
export function reviewInterviewPublication(value: Pick<JobPublicationV3, 'source' | 'publishedAt'>, recordHash: string): InterviewPublication | null {
  const source = value.source;
  if (!source || !('subject' in source) || source.subject !== 'option-set' || source.projectHash !== recordHash) return null;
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
