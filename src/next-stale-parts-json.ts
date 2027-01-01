import { decodeRecordObject } from './record-json.ts';
import type { Json, JsonObject } from './templates.ts';

/** Keep package-upgrade diagnostics out of Parts recovery advice. */
export function partsRecoveryJson(bytes: Buffer): JsonObject | undefined {
  try {
    const record = decodeRecordObject(bytes);
    if (finiteJson(record)) return record;
  } catch { /* The caller reports the specific evidence path and its existing remedy. */ }
}

function finiteJson(value: Json): boolean {
  if (typeof value === 'number') return Number.isFinite(value);
  if (value !== null && typeof value === 'object') return Object.values(value).every(finiteJson);
  return true;
}
