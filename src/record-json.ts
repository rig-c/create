import { checkNoDuplicateKeys } from './packages-upgrade-json.ts';
import type { Json, JsonObject } from './templates.ts';

/** Decode original bytes with fatal UTF-8 and duplicate-key checks before trusting producer JSON. */
export function decodeRecordJson(bytes: Buffer): Json {
  const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  const value: unknown = JSON.parse(text);
  checkNoDuplicateKeys(text);
  return value as Json;
}

/** Decode original bytes before trusting a record. Callers map errors to their own findings. */
export function decodeRecordObject(bytes: Buffer): JsonObject {
  const value = decodeRecordJson(bytes);
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('expected a JSON object');
  return value as JsonObject;
}

/** Quoted text is skipped. Finite decimal and exponent literals retain their existing representation. */
export function hasRoundedInteger(text: string): boolean {
  for (const [token] of text.matchAll(/"(?:\\.|[^"\\])*"|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/g)) {
    if (!/^-?\d+$/.test(token)) continue;
    const value = Number(token);
    if (Number.isFinite(value) && !Number.isSafeInteger(value) && BigInt(value) !== BigInt(token)) return true;
  }
  return false;
}
