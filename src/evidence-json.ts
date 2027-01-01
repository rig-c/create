import { checkNoDuplicateKeys } from './packages-upgrade-json.ts';
import type { Json } from './templates.ts';

/** A digest binds bytes. Reject ambiguous or lossy decoding before trusting their values. */
export function parseEvidenceJson(bytes: Uint8Array): Json {
  const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  const value: Json = JSON.parse(text, (_key, item: Json) => {
    if (typeof item === 'number' && !Number.isFinite(item)) throw Error('JSON number out of range');
    return item;
  });
  try { checkNoDuplicateKeys(text); }
  catch { throw Error('expected unique JSON object keys'); }
  return value;
}
