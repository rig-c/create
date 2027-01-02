/** Agent-only dispositions and the Review comments that require an owner reply. */
import { nonblank, replacesClosure } from './comment-closures-bindings.ts';
import type { Json, JsonObject } from './templates.ts';

export function isObject(value: Json | undefined): value is JsonObject {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function asArray(value: Json | undefined): Json[] {
  return Array.isArray(value) ? value : [];
}

export const ownerReplyFields = ['answers_comment', 'owner_words', 'said_at', 'relayed_by', 'source'];

export function requiresNoChangeOwnerReply(entry: JsonObject): boolean {
  // A Review pin is meaningful even without a carrier or explicit correction.
  // A correction in anchor.context also makes the anchor non-empty.
  return asArray(entry.carriers).length > 0 || asArray(entry.comments).some(row =>
    isObject(row) && isObject(row.anchor) && Object.keys(row.anchor).length > 0);
}

export function isAgentNoChange(row: JsonObject): boolean {
  return row.no_change === true && row.by === 'agent' && ownerReplyFields.every(key => !Object.hasOwn(row, key));
}

/** Text for active agent closures, resolved from the same rows the acceptance references. */
export function agentCommentClosureLines(project: JsonObject): string[] {
  const raw = asArray(project.comment_closures);
  const superseded = new Set<number>();
  const latest = new Map<number, number>();
  for (const [index, row] of raw.entries()) {
    if (!isObject(row) || typeof row.comment !== 'number' || !Number.isSafeInteger(row.comment) || row.comment < 0) continue;
    const previous = latest.get(row.comment);
    if (previous !== undefined && replacesClosure(row, raw[previous], previous)) {
      superseded.add(previous);
    }
    latest.set(row.comment, index);
  }
  return raw.flatMap((row, index) => {
    if (!isObject(row) || !isAgentNoChange(row) || superseded.has(index)
      || typeof row.comment !== 'number' || !Number.isSafeInteger(row.comment) || row.comment < 0) return [];
    const entry = asArray(project.comments)[row.comment];
    if (!isObject(entry) || !nonblank(row.reason) || requiresNoChangeOwnerReply(entry)) return [];
    const words = asArray(entry.comments).filter(isObject)
      .flatMap(comment => typeof comment.text === 'string' ? [JSON.stringify(comment.text)] : []);
    return [`  comments[${row.comment}] closed by agent: ${words.join(', ')} — ${row.reason}`];
  });
}
