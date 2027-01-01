import { checkNoDuplicateKeys } from './packages-upgrade-json.ts';
import { Refusal } from './refusal.ts';
import type { Json, JsonObject } from './templates.ts';

function checkText(value: string): void {
  if (value.includes('\0') || /[\uD800-\uDFFF]/u.test(value)) {
    throw Error('retained JSON contains a NUL or an unpaired surrogate');
  }
}

function checkValue(value: Json): void {
  if (typeof value === 'number' && !Number.isFinite(value)) throw Error('retained JSON contains a non-finite number');
  if (typeof value === 'string') checkText(value);
  else if (Array.isArray(value)) value.forEach(checkValue);
  else if (value !== null && typeof value === 'object') {
    for (const [key, entry] of Object.entries(value)) {
      checkText(key);
      checkValue(entry);
    }
  }
}

export function readDepthJson(bytes: Buffer): Json {
  let text: string;
  try { text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes); }
  catch { throw Error('retained JSON is not UTF-8'); }
  const value: Json = JSON.parse(text);
  try { checkNoDuplicateKeys(text); }
  catch (error) {
    if (error instanceof Refusal) throw Error('retained JSON contains duplicate keys');
    throw error;
  }
  checkValue(value);
  return value;
}

function isObject(value: Json | undefined): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function distinctNames(value: Json | undefined): value is string[] {
  return Array.isArray(value) && value.every(name => typeof name === 'string' && name !== '')
    && new Set(value).size === value.length;
}

export function depthSelectionLeftOut(selection: Json): string[] {
  if (!isObject(selection) || !distinctNames(selection.groups) || selection.groups.length === 0
    || !distinctNames(selection.leftOut)) throw Error('invalid report selection');
  return selection.leftOut;
}

export function withoutDepth(bytes: Buffer): JsonObject {
  const doc = readDepthJson(bytes);
  if (!isObject(doc) || !Array.isArray(doc.parts) || !doc.parts.every(isObject)) throw Error('invalid parts manifest');
  for (const part of doc.parts) delete part.depth;
  return doc;
}
