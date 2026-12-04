import type { JsonObject } from './templates.ts';

export const GENERATOR_PROVENANCE_SPEC = 'rig-create/generator-provenance@1';
export const CURRENT_EXAMPLE_GENERATOR = 'current-example';

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** Validate the provenance against the input registered at project.painting. */
export function hasValidGeneratorProvenance(project: JsonObject): boolean {
  const provenance = project.generator_provenance;
  if (!isObject(provenance) || Reflect.ownKeys(provenance).length !== 3
    || !Object.hasOwn(provenance, 'spec') || provenance.spec !== GENERATOR_PROVENANCE_SPEC
    || !Object.hasOwn(provenance, 'generator') || provenance.generator !== CURRENT_EXAMPLE_GENERATOR
    || !Object.hasOwn(provenance, 'painting_sha256') || typeof provenance.painting_sha256 !== 'string'
    || !/^[a-f0-9]{64}$/.test(provenance.painting_sha256)) return false;

  const { painting, inputs } = project;
  if (typeof painting !== 'string' || painting.trim() === '' || !Array.isArray(inputs)) return false;
  const registrations = inputs.filter(input => isObject(input) && input.path === painting);
  const [registration] = registrations;
  return registrations.length === 1 && isObject(registration) && registration.sha256 === provenance.painting_sha256;
}

export function generatorProvenanceNotice(project: JsonObject): string | undefined {
  return Object.hasOwn(project, 'generator_provenance') ? 'generated example: publications are seeded' : undefined;
}
