/** Identity and replacement links remain binding even when newer evidence supersedes a row. */
import { clock, hex64, invalid, nonblank, replacesClosure } from './comment-closures-bindings.ts';
import { isObject, ownerReplyFields } from './comment-closure-reply.ts';
import { checkNoDuplicateKeys } from './packages-upgrade-json.ts';
import type { Json, JsonObject } from './templates.ts';

export function closureHistory(raw: Json[]) {
  const latest = new Map<number, number>();
  const previous = new Map<number, number>();
  const superseded = new Set<number>();
  for (const [index, row] of raw.entries()) {
    if (!isObject(row) || typeof row.comment !== 'number' || !Number.isSafeInteger(row.comment)) continue;
    const prior = latest.get(row.comment);
    if (prior !== undefined) {
      previous.set(index, prior);
      if (replacesClosure(row, raw[prior], prior)) superseded.add(prior);
    }
    latest.set(row.comment, index);
  }
  return { latest, previous, superseded };
}

type IdentifiedClosure = JsonObject & { comment: number; act_sha256: string };

export function assertClosureIdentity(row: Json, path: string, now: number): asserts row is IdentifiedClosure {
  if (!isObject(row)) invalid(path, 'expected a closure object');
  const allowed = new Set(['comment', 'act_sha256', 'by', 'at', 'after', 'reason', 'no_change', 'response_scope_required', 'replaces', ...ownerReplyFields]);
  if (Object.keys(row).some(key => !allowed.has(key))
    || typeof row.comment !== 'number' || !Number.isSafeInteger(row.comment) || row.comment < 0
    || !hex64(row.act_sha256) || !Number.isFinite(now) || !(clock(row.at) <= now)
    || ('response_scope_required' in row && (row.response_scope_required !== true || row.no_change !== undefined))
    || (row.no_change === undefined && (row.by !== 'agent' || ownerReplyFields.some(key => key in row)))
    || (row.no_change === undefined && row.reason !== undefined && !nonblank(row.reason))) {
    invalid(path, 'invalid closure identity, actor, reason or clock');
  }
}

// A matching hash pins the bytes but cannot disambiguate repeated selector keys.
// The Review ledger owns the act grammar and write-time projection check.
export function unambiguousReceipt(bytes: Json): boolean {
  if (typeof bytes !== 'string' || /[\uD800-\uDFFF]/u.test(bytes)) return false;
  try {
    if (!isObject(JSON.parse(bytes))) return false;
    checkNoDuplicateKeys(bytes);
    return true;
  } catch { return false; }
}

export function checkClosureLink(
  row: IdentifiedClosure, entry: JsonObject, path: string, raw: Json[], prior: number | undefined,
): void {
  if (!(clock(entry.at) <= clock(row.at))) {
    invalid(path, 'closure must not predate its source comment');
  }
  if ((prior !== undefined || 'replaces' in row) && !replacesClosure(row, prior === undefined ? undefined : raw[prior], prior)) {
    invalid(path, `comments[${row.comment}] already has a closure or the replacement does not name its preceding stamped closure`);
  }
  if (prior !== undefined && row.no_change === undefined && row.response_scope_required !== true) {
    invalid(path, 'a changed-file replacement must carry response_scope_required: true');
  }
}
