import { checkNoDuplicateKeys } from './packages-upgrade-json.ts';
import type { Json, JsonObject } from './templates.ts';

/** A registration rewrites the whole record. Never silently replace a number with null or a rounded integer. */
export function registrationJson(bytes: Buffer): Json {
  const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  const value: Json = JSON.parse(text, (_key, item: Json, context?: { source?: string }) => {
    if (typeof item === 'number') {
      if (!Number.isFinite(item)) throw new Error('number outside the finite JSON range');
      const token = context?.source;
      if (!Number.isSafeInteger(item) && token && /^-?\d+$/.test(token) && String(item) !== token) {
        throw new Error('integer would change during registration');
      }
    }
    return item;
  });
  try { checkNoDuplicateKeys(text); }
  catch { throw new Error('duplicate JSON keys'); }
  return value;
}

export function registrationObject(bytes: Buffer): JsonObject {
  const value = registrationJson(bytes);
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('not a JSON object');
  return value;
}
