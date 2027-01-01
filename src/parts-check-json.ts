import { decodeRecordObject } from './record-json.ts';
import type { JsonObject } from './templates.ts';

/** Report text that can be copied or used as a filesystem path without loss. */
export function isReportText(value: unknown): value is string {
  return typeof value === 'string' && !/[\0\p{Surrogate}]/u.test(value);
}

export function hasOrderedKeys(value: JsonObject, expected: readonly string[]): boolean {
  const keys = Object.keys(value);
  return keys.length === expected.length && keys.every((key, index) => key === expected[index]);
}

export function isJsonObject(value: unknown): value is JsonObject {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** Match number tokens in already parsed JSON, skipping quoted strings and keys. */
function hasRepresentableNumbers(text: string): boolean {
  for (const [, mantissa, exponent] of text.matchAll(/"(?:[^"\\]|\\.)*"|(-?(?:0|[1-9]\d*)(?:\.\d+)?)([eE][+-]?\d+)?/g)) {
    if (mantissa === undefined) continue;
    const number = Number(mantissa + (exponent ?? ''));
    if (!Number.isFinite(number) || (number === 0 && /[1-9]/.test(mantissa))) return false;
  }
  return true;
}

export function parsePartsCheckReport(bytes: Buffer): JsonObject | null {
  try {
    const value = decodeRecordObject(bytes);
    return hasRepresentableNumbers(bytes.toString('utf8')) ? value : null;
  } catch {
    return null;
  }
}
