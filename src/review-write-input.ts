import { join } from 'node:path';
import { lstatSync, readFileSync } from './check-reads.ts';
import { readProject } from './feedback-io.ts';
import { checkNoDuplicateKeys } from './packages-upgrade-json.ts';
import { refuse } from './refusal.ts';
import type { Json } from './templates.ts';

function representable(value: Json): boolean {
  if (typeof value === 'number') return Number.isFinite(value) && (!Number.isInteger(value) || Number.isSafeInteger(value));
  return value === null || typeof value !== 'object' || Object.values(value).every(representable);
}

/** A comment or signature rewrites the whole record, including fields the writer never interprets. */
export function readReviewWriteInput(dir: string) {
  const path = join(dir, 'project.json');
  const before = lstatSync(path, { throwIfNoEntry: false, bigint: true });
  if (before && !before.isFile()) refuse('PROJECT_JSON_INVALID', `${path}: restore project.json as a regular file, not a symlink`);
  const record = readProject(dir);
  try {
    // readProject already checked JSON syntax. Check the original spelling before a rewrite can lose data.
    checkNoDuplicateKeys(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(record.bytes));
  } catch {
    refuse('PROJECT_JSON_INVALID', `${path}: restore UTF-8 JSON with unique keys before writing`);
  }
  if (!representable(record.project)) refuse('PROJECT_JSON_INVALID', `${path}: restore finite numbers and safe integers before writing`);

  function assertUnchanged(operation: 'comment' | 'comment closure' | 'signoff'): void {
    try {
      const current = lstatSync(path, { bigint: true });
      if (before && current.isFile() && current.dev === before.dev && current.ino === before.ino
        && readFileSync(path).equals(record.bytes)) return;
    } catch { /* A removed or unreadable destination no longer matches either. */ }
    refuse('REVIEW_ACT_SOURCE_STALE', `project.json: record changed during ${operation} validation; retry against the current record`);
  }
  return { ...record, assertUnchanged };
}
