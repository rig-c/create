import { isSha256 } from './job-outbox-json.ts';
import { refuse } from './refusal.ts';
import type { Json, JsonObject } from './templates.ts';

const DIRECTION_SPEC_PATH = 'specs/direction/direction.json';

export function isJsonObject(value: Json | undefined): value is JsonObject {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function directionSpec(node: JsonObject): JsonObject | undefined {
  return Array.isArray(node.built_from)
    ? node.built_from.filter(isJsonObject).find(entry => entry.path === DIRECTION_SPEC_PATH)
    : undefined;
}

export function hasDirectionSpec(project: JsonObject): boolean {
  const node = isJsonObject(project.current) ? project.current.direction : undefined;
  return isJsonObject(node) && isSha256(directionSpec(node)?.sha256);
}

/** Current versions bind the recorded files, plus the authored spec for direction. */
export function currentVersionText(project: JsonObject, output: string): string | null {
  const node = isJsonObject(project.current) ? project.current[output] : undefined;
  if (!isJsonObject(node) || !Array.isArray(node.files) || node.files.length === 0) return null;
  return JSON.stringify(output === 'direction' ? [output, node.files, directionSpec(node) ?? null] : [output, node.files]);
}

/** Match the writers' two-space serialization, including the trailing newline. */
export function draftVersionText(project: JsonObject, id: string): string | null {
  if (project.drafts === undefined) return null;
  const drafts = project.drafts;
  if (!Array.isArray(drafts) || !drafts.every(isJsonObject)
    || drafts.some(row => typeof row.id !== 'string' || !row.id.trim())) {
    refuse('JOB_PUBLICATION_INVALID', 'project.json: drafts must be an array of records; restore the retained draft list');
  }
  const found = drafts.filter(draft => draft.id === id);
  if (!found.length) return null;
  if (found.length !== 1) refuse('JOB_PUBLICATION_INVALID', 'project.json: draft identity is ambiguous; restore its unique entry');
  return `${JSON.stringify(found[0], null, 2)}\n`;
}

export function numberedVersionText(project: JsonObject, versionNumber: number): string | null {
  const { versions } = project;
  if (!Array.isArray(versions)) refuse('JOB_PUBLICATION_INVALID', 'project.json: versions must be an array; restore the recorded rig/post');
  if (!versions.every(isJsonObject) || versions.some(row => !Number.isSafeInteger(row.n) || Number(row.n) < 1)) {
    refuse('JOB_PUBLICATION_INVALID', 'project.json: restore the complete rig/post version records');
  }
  const found = versions.filter(version => version.n === versionNumber);
  if (!found.length) return null;
  if (found.length !== 1) refuse('JOB_PUBLICATION_INVALID', 'project.json: publication version is ambiguous; restore its unique rig/post entry');
  return `${JSON.stringify(found[0], null, 2)}\n`;
}
