import { publicationIdentifier } from './interview-publication.ts';
import { publicationProject, isSha256 } from './job-outbox-json.ts';
import { CURRENT_PUBLICATION_OUTPUTS, isRecordResult, jobHash, type PublicationResult } from './job-outbox-storage.ts';
import { currentVersionText, draftVersionText, isJsonObject, numberedVersionText } from './job-outbox-version.ts';
import { isPublicationPath } from './job-publication-files.ts';
import { refuse } from './refusal.ts';
import type { JsonObject } from './templates.ts';

function hasOwnFields(value: unknown, ...fields: string[]): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    && fields.every(field => Object.hasOwn(value, field));
}

function positiveVersion(value: unknown): boolean {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function literalPublicationPath(value: unknown): value is string {
  return typeof value === 'string' && isPublicationPath(value) && !/[\uD800-\uDFFF]/u.test(value);
}

function validSelector(value: unknown): boolean {
  if (!hasOwnFields(value, 'kind')) return false;
  switch (value.kind) {
    case 'current': return Object.keys(value).length === 3 && hasOwnFields(value, 'output', 'record')
      && CURRENT_PUBLICATION_OUTPUTS.some(output => output === value.output) && isSha256(value.record);
    case 'draft': return Object.keys(value).length === 2 && hasOwnFields(value, 'id') && publicationIdentifier(value.id);
    case 'rig': return Object.keys(value).length === 2 && hasOwnFields(value, 'version') && positiveVersion(value.version);
    case 'post': return Object.keys(value).length === 3 && hasOwnFields(value, 'version', 'rigVersion')
      && positiveVersion(value.version) && positiveVersion(value.rigVersion);
    default: return false;
  }
}

function optionSetKey(value: unknown): string | undefined {
  if (hasOwnFields(value, 'questionId', 'setId') && publicationIdentifier(value.questionId) && publicationIdentifier(value.setId)) {
    return JSON.stringify([value.questionId, value.setId]);
  }
}

export function validPublicationResult(value: unknown): value is PublicationResult {
  if (!hasOwnFields(value)) return false;
  if (value.kind === 'option-set' || value.kind === 'plan') {
    if (!Object.hasOwn(value, 'kind') || value.selector !== undefined || value.path !== undefined) return false;
    if (value.kind === 'plan') return Object.keys(value).length === 1;
    const first = optionSetKey(value);
    if (!first) return false;
    if (value.sets === undefined) return Object.keys(value).length === 3;
    if (Object.keys(value).length !== 4 || !Object.hasOwn(value, 'sets') || !Array.isArray(value.sets) || value.sets.length < 2 || value.sets.length > 64) return false;
    const keys = Array.from(value.sets, row => hasOwnFields(row) && Object.keys(row).length === 2 ? optionSetKey(row) : undefined);
    return keys[0] === first && !keys.includes(undefined) && new Set(keys).size === keys.length;
  }
  if (value.kind !== undefined && value.kind !== 'package') return false;
  const expectedKeys = Object.hasOwn(value, 'kind') ? 3 : 2;
  return Object.keys(value).length === expectedKeys
    && hasOwnFields(value, 'path', 'selector') && literalPublicationPath(value.path) && validSelector(value.selector);
}

// A changed selection during reconciliation is stale work. At enqueue time it
// cannot identify the requested package, even if a row with the same n exists.
export function assertPublicationSelection(project: JsonObject, result: PublicationResult): void {
  if (!validPublicationResult(result)) {
    refuse('JOB_PUBLICATION_INVALID', 'project.json: malformed publication result or selector; restore the writer result');
  }
  const selector = result.selector;
  if (selector?.kind !== 'rig' && selector?.kind !== 'post') return;
  const version = Array.isArray(project.versions) && project.versions.find(row => isJsonObject(row) && row.n === selector.version);
  if (!isJsonObject(version) || version.kind !== selector.kind || selector.kind === 'post' && version.rig_version !== selector.rigVersion) {
    refuse('JOB_PUBLICATION_INVALID', 'project.json: publication result differs from its recorded version; restore the writer result');
  }
}

/** The writers use the same two-space JSON serialization for version entries.
 * Whole-record bytes are retained only for Review's current freeze/attempt.
 */
export function publicationVersionHash(bytes: Buffer, result: PublicationResult): string | null {
  return resultVersionHash(publicationProject(bytes), result, bytes);
}

export function resultVersionHash(project: JsonObject, result: PublicationResult, record: Buffer | string): string | null {
  const selector = result?.selector;
  const recordResult = result && typeof result === 'object' && isRecordResult(result);
  if (recordResult && validPublicationResult(result)) return typeof record === 'string' ? record : jobHash(record);
  if (selector?.kind === 'current' && !CURRENT_PUBLICATION_OUTPUTS.includes(selector.output)) {
    refuse('JOB_PUBLICATION_INVALID', 'project.json: unknown current output; restore the writer selector for parts, rig or direction');
  }
  if (!selector && result && typeof result === 'object' && !recordResult) {
    refuse('JOB_PUBLICATION_INVALID', 'project.json: publication requires a result selector; restore the writer result');
  }
  // Act readers hash a recorded version using only its selector; no package path is needed.
  if (!selector || recordResult || !validSelector(selector)) {
    refuse('JOB_PUBLICATION_INVALID', 'project.json: malformed publication result or selector; restore the writer result');
  }
  const text = selector.kind === 'current' ? currentVersionText(project, selector.output)
    : selector.kind === 'draft' ? draftVersionText(project, selector.id)
    : numberedVersionText(project, selector.version);
  return text === null ? null : jobHash(text);
}
