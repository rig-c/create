import { checkNoDuplicateKeys } from './packages-upgrade-json.ts';

export function receiptKind(kind: unknown) {
  switch (kind) {
    case 'review-verdict':
    case 'parts-verdict':
    case 'interview-picks':
    case 'checkpoint':
    case 'signoff':
    case 'reopen':
    case 'comments':
      return kind;
  }
}

/** After decoding, require the retained JSON to represent the exact, unambiguous bytes that were hashed. */
export function unambiguousActJson(bytes: string): boolean {
  // UTF-8 encoding an unpaired surrogate replaces it, changing the retained text.
  // Escaped \uD800 sequences are pure ASCII bytes and must remain preserved for historical words.
  if (/[\uD800-\uDFFF]/u.test(bytes)) return false;
  try { checkNoDuplicateKeys(bytes); return true; }
  catch { return false; }
}
