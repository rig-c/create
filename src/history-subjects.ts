const MAX_HISTORY_SUBJECT = 72;
const UUID_OR_HEX_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{8,})$/i;

export function cleanHistoryToken(text: string): string {
  return text.replace(/[\r\n\t\0]+/g, ' ').replace(/\s+/g, ' ').trim();
}

function clampText(text: string, max: number): string {
  if (text.length <= max) return text;
  if (max <= 3) return text.slice(0, Math.max(0, max));
  let cut = text.slice(0, max - 3);
  const last = cut.charCodeAt(cut.length - 1);
  if (last >= 0xd800 && last <= 0xdbff) cut = cut.slice(0, -1);
  return `${cut}...`;
}

export function shortHistoryId(id: string): string {
  const cleaned = cleanHistoryToken(id);
  if (UUID_OR_HEX_ID.test(cleaned)) return cleaned.slice(0, 8);
  return clampText(cleaned, 16);
}

function clampWithSuffix(prefix: string, body: string, suffix = '', max = MAX_HISTORY_SUBJECT): string {
  const full = `${prefix}${body}${suffix}`;
  if (full.length <= max) return full;
  if (prefix.length + suffix.length + 4 <= max) {
    return `${prefix}${clampText(body, max - prefix.length - suffix.length)}${suffix}`;
  }
  return clampText(full, max);
}

export function toolSubject(command: string, detail: string, suffix = ''): string {
  const prefix = `${command}: `;
  const body = cleanHistoryToken(detail);
  if (!body) throw new Error(`missing history subject detail for ${command}`);
  return clampWithSuffix(prefix, body, suffix);
}

export function toolListSubject(command: string, lead: string, items: readonly string[], suffix = ''): string {
  const cleaned = items.map(cleanHistoryToken).filter(Boolean);
  if (!cleaned.length) return toolSubject(command, lead, suffix);
  const prefix = `${command}: ${lead}`;
  const full = `${prefix}${cleaned.join(', ')}${suffix}`;
  if (full.length <= MAX_HISTORY_SUBJECT) return full;
  for (let count = cleaned.length - 1; count >= 1; count--) {
    const more = ` (+${cleaned.length - count})`;
    const candidate = `${prefix}${cleaned.slice(0, count).join(', ')}${more}${suffix}`;
    if (candidate.length <= MAX_HISTORY_SUBJECT) return candidate;
  }
  const more = cleaned.length > 1 ? ` (+${cleaned.length - 1})` : '';
  return clampWithSuffix(prefix, cleaned[0]!, `${more}${suffix}`);
}
