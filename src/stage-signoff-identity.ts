import type { Json, JsonObject } from './templates.ts';

/** Stable approval identity survives insertion and reordering of signoffs[]. */
export function signoffIdentity(record: JsonObject): JsonObject {
  return { stage: record.stage!, checkpoint: record.checkpoint ?? null, at: record.at! };
}

export function isSignoffIdentity(value: Json | undefined): value is JsonObject {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).length === 3 && typeof value.stage === 'string'
    && (value.checkpoint === null || typeof value.checkpoint === 'string')
    && typeof value.at === 'string' && Number.isFinite(Date.parse(value.at));
}

export function matchesSignoff(identity: Json | undefined, record: JsonObject): boolean {
  return isSignoffIdentity(identity) && identity.stage === record.stage
    && identity.checkpoint === (record.checkpoint ?? null) && identity.at === record.at;
}

export function resolveSignoff(project: JsonObject, identity: Json | undefined): JsonObject | undefined {
  if (!Array.isArray(project.signoffs)) return undefined;
  const matches = project.signoffs.filter((raw): raw is JsonObject =>
    raw !== null && typeof raw === 'object' && !Array.isArray(raw) && matchesSignoff(identity, raw));
  return matches.length === 1 ? matches[0] : undefined;
}
