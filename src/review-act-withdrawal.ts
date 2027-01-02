import { OWNER_CHAT_SOURCE, ownerChatFinding } from './owner-chat.ts';
import { jobHash } from './job-outbox.ts';
import { refuse } from './refusal.ts';
import type { Finding } from './check-context.ts';
import { type JsonObject } from './templates.ts';
import { object, id, failure } from './review-act-model.ts';

export function isDiscardReceipt(value: unknown): value is JsonObject & { kind: 'discarded' } {
  return object(value) && value.schema === 'rig-create/review-act@1' && value.kind === 'discarded';
}
export function buildDiscardActReceipt(jobId: string, actId: string, evidence: JsonObject): JsonObject {
  return { schema: 'rig-create/review-act@1', kind: 'discarded', jobId, actId, ...evidence };
}

/** Locate token ends in already validated JSON without reserializing the project. */
function recordLedgerOffsets(text: string) {
  let depth = 0;
  let previous = '';
  let end = 0;
  let memberStart = 0;
  let property = '';
  let ledger: { start: number; end: number; entries: number[] } | undefined;
  let readingLedger = false;
  for (const match of text.matchAll(/"(?:[^"\\]|\\[\s\S])*"|[{}[\],:]|[^\s{}[\],:"]+/g)) {
    const [token] = match;
    if (depth === 1 && (previous === '{' || previous === ',') && token.startsWith('"')) property = JSON.parse(token) as string;
    if (depth === 1 && previous === ':' && property === 'review_acts' && token === '[') {
      ledger = { start: memberStart, end: 0, entries: [match.index + 1] };
      readingLedger = true;
    } else if (depth === 2 && readingLedger && (token === ',' || token === ']')) {
      if (previous !== '[') ledger!.entries.push(end);
      if (token === ']') {
        ledger!.end = match.index + 1;
        readingLedger = false;
      }
    }
    if (depth === 1 && token === '}') return { ledger, lastValueEnd: end, empty: previous === '{' };
    if (token === '[' || token === '{') depth++;
    if (token === ']' || token === '}') depth--;
    // Start an appended member before the comma and after the preceding value.
    if (depth === 1 && token === ',') memberStart = end;
    if (depth === 1 && token === '{') memberStart = match.index + 1;
    end = match.index + token.length;
    previous = token;
  }
  throw new Error('expected a JSON project record');
}

/** Single withdrawal preserves the exact bytes from which pending acts were made. */
export function appendWithdrawalReceipt(original: Buffer, receipt: JsonObject): string {
  const text = original.toString('utf8');
  if (!Buffer.from(text).equals(original)) refuse('REVIEW_ACT_LEDGER_INVALID', 'project.json: record is not valid UTF-8; restore its original record before withdrawing the act');
  const { ledger, lastValueEnd, empty } = recordLedgerOffsets(text);
  const entry = JSON.stringify(receipt, null, 2).replaceAll('\n', '\n    ');
  if (!ledger) {
    return `${text.slice(0, lastValueEnd)}${empty ? '' : ','}\n  "review_acts": [\n    ${entry}\n  ]${text.slice(lastValueEnd)}`;
  }
  const offset = ledger.entries.at(-1)!;
  return `${text.slice(0, offset)}${ledger.entries.length > 1 ? ',' : ''}\n    ${entry}${text.slice(offset)}`;
}

/** Bind the exact source, or undo only a trailing sequence of same-job owner withdrawals. */
export function matchesActProjectSource(act: { jobId: string; source: { projectHash: string | null } }, record: Buffer | string): boolean {
  const { source: { projectHash }, jobId } = act;
  if (projectHash === null) return false;
  if (jobHash(record) === projectHash) return true;
  const text = record.toString();
  if (Buffer.isBuffer(record) && !Buffer.from(text).equals(record)) return false;
  let project: unknown;
  try { project = JSON.parse(text); } catch { return false; }
  if (!object(project) || !Array.isArray(project.review_acts) || project.review_acts.length === 0) return false;
  const entries = project.review_acts;
  const { ledger } = recordLedgerOffsets(text);
  if (!ledger || ledger.entries.length !== entries.length + 1) return false;
  const suffixEnd = ledger.entries[entries.length]!;
  for (let index = entries.length - 1; index >= 0; index--) {
    const entry = entries[index];
    if (!isDiscardReceipt(entry) || entry.jobId !== jobId || entry.source !== OWNER_CHAT_SOURCE) return false;
    try { validateDiscardReceipt(entry, `review_acts[${index}]`); } catch { return false; }
    if (jobHash(text.slice(0, ledger.entries[index]!) + text.slice(suffixEnd)) === projectHash) return true;
  }
  // A record that had no ledger can acquire its first one during withdrawal.
  const withoutLedger = text.slice(0, ledger.start) + text.slice(ledger.end);
  if (jobHash(withoutLedger) !== projectHash) return false;
  try {
    const source: unknown = JSON.parse(withoutLedger);
    return object(source) && source.review_acts === undefined;
  } catch { return false; }
}

export const DISCARD_ACT_ACTOR_SINCE = '2026-11-19T00:00:00Z';

export function validateDiscardReceipt(entry: JsonObject, path: string, warnings?: Finding[]): void {
  const { schema: _schema, kind: _kind, jobId, actId, at, reason, by, ...chat } = entry;
  if (!id(jobId) || !id(actId) || typeof at !== 'string'
    || !/^\d{4}-\d\d-\d\dT.*(?:Z|[+-]\d\d:\d\d)$/.test(at) || !Number.isFinite(Date.parse(at))
    || (reason !== undefined && (typeof reason !== 'string' || !reason.trim()))
    || Object.keys(chat).some(key => !['source', 'owner_words', 'said_at', 'relayed_by'].includes(key))) {
    failure('REVIEW_ACT_LEDGER_INVALID', 'discarded act receipt has invalid identity, time, reason or fields');
  }

  // actId identifies the act being discarded. The relay itself has no Review act.
  const invalidChat = ownerChatFinding({ by, at, ...chat }, `project.json.${path}`);
  if (invalidChat) refuse(invalidChat.code, invalidChat.message);
  if (chat.source === OWNER_CHAT_SOURCE) return;
  if (Object.keys(chat).length || reason === undefined) failure('REVIEW_ACT_LEDGER_INVALID', 'discarded act receipt requires a reason or relayed owner words');
  if (by === 'agent') return;
  if (by === undefined && Date.parse(at) < Date.parse(DISCARD_ACT_ACTOR_SINCE)) {
    warnings?.push({ code: 'REVIEW_ACT_DISCARD_ACTOR_LEGACY', path, message: `project.json.${path}: this discard predates actor attribution; preserve the receipt and use --by for future discards` });
    return;
  }
  failure('REVIEW_ACT_LEDGER_INVALID', 'discarded act receipt requires by: agent with a reason, or the owner and their relayed words');
}
