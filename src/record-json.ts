import { checkNoDuplicateKeys } from './packages-upgrade-json.ts';
import type { JsonObject } from './templates.ts';

/** Decode original bytes before trusting a record. Callers map errors to their own findings. */
export function decodeRecordObject(bytes: Buffer): JsonObject {
  const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  const value: unknown = JSON.parse(text);
  checkNoDuplicateKeys(text);
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('expected a JSON object');
  return value as JsonObject;
}
