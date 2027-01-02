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

function hasEscapedLoneSurrogate(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    if (text[i] !== '\\') continue;
    if (text[i + 1] === 'u') {
      const hex = text.slice(i + 2, i + 6);
      if (/^[0-9a-fA-F]{4}$/.test(hex)) {
        const code = Number.parseInt(hex, 16);
        if (code >= 0xd800 && code <= 0xdbff) {
          const next = text.slice(i + 6, i + 12);
          if (next.startsWith('\\u') && /^[0-9a-fA-F]{4}$/.test(next.slice(2))) {
            const low = Number.parseInt(next.slice(2), 16);
            if (low >= 0xdc00 && low <= 0xdfff) {
              i += 11;
              continue;
            }
          }
          return true;
        }
        if (code >= 0xdc00 && code <= 0xdfff) return true;
        i += 5;
        continue;
      }
    }
    i++;
  }
  return false;
}

/** After decoding, require the retained JSON to represent the exact, unambiguous bytes that were hashed. */
export function unambiguousActJson(bytes: string): boolean {
  // UTF-8 encoding an unpaired surrogate replaces it, changing the retained text.
  if (/[\uD800-\uDFFF]/u.test(bytes)) return false;
  if (hasEscapedLoneSurrogate(bytes)) return false;
  try { checkNoDuplicateKeys(bytes); return true; }
  catch { return false; }
}
