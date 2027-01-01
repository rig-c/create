import { isObject, publicationObject } from './job-publication-json.ts';
import { refuse } from './refusal.ts';
import { stepHash } from './step-hash.ts';
import type { JsonObject } from './templates.ts';

export function publicationPartIds(bytes: Buffer, path: string): string[] {
  const { parts } = publicationObject(bytes, path);
  if (!Array.isArray(parts) || !parts.length) {
    refuse('JOB_PUBLICATION_INVALID', `project.json: ${path} must declare a non-empty parts list; restore the recorded parts manifest`);
  }
  return parts.map(part => {
    if (!isObject(part) || typeof part.name !== 'string' || !part.name) {
      refuse('JOB_PUBLICATION_INVALID', `project.json: ${path} needs named parts; restore the recorded parts manifest`);
    }
    return part.name;
  });
}

/** Keep plan order and reject missing rows or ids that would change on string conversion. */
export function publicationSteps(project: JsonObject) {
  const steps = isObject(project.plan) ? project.plan.steps : undefined;
  if (steps === undefined) return [];
  if (!Array.isArray(steps)) refuse('JOB_PUBLICATION_INVALID', 'project.json.plan.steps: restore the recorded list of steps');
  return Array.from(steps, step => {
    if (!isObject(step) || typeof step.id !== 'string' || !step.id) {
      refuse('JOB_PUBLICATION_INVALID', 'project.json.plan.steps: restore a string id for each recorded step');
    }
    return { id: step.id, hash: stepHash(step) };
  });
}
