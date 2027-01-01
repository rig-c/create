import { checkNoDuplicateKeys } from './packages-upgrade-json.ts';
import { refuse } from './refusal.ts';
import type { Json, JsonObject } from './templates.ts';

export function isObject(value: Json | undefined): value is JsonObject {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function asArray(value: Json | undefined): Json[] {
  return Array.isArray(value) ? value : [];
}

/** A byte seal must identify one document, including keys spelled with escapes. */
export function publicationObject(bytes: Buffer, path: string): JsonObject {
  try {
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
    const value: Json = JSON.parse(text);
    checkNoDuplicateKeys(text);
    if (isObject(value)) return value;
  } catch { /* Report the publication path, not a parser or package-upgrade error. */ }
  refuse('JOB_PUBLICATION_INVALID', `${path}: restore a UTF-8 JSON object with one value per key before publishing`);
}
