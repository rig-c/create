import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { lstatSync, readFileSync } from './check-reads.ts';
import { decodeRecordObject } from './record-json.ts';
import { Refusal } from './refusal.ts';
import type { JsonObject } from './templates.ts';

/** A retained snapshot is reusable only for this exact draft and config.
 * Never overwrite unrelated or invalid bytes: choose the next retained name.
 * The writer can supply a reader that returns undefined for a missing path
 * and refuses unsafe paths before reading them.
 */
export function selectPartsStructureSnapshot(
  root: string, draft: string, valid: (signoff: JsonObject, path: string) => boolean, read?: (path: string) => Buffer | undefined,
): { path: string; valid: boolean } {
  const stem = `evidence/structure-${encodeURIComponent(draft)}`;
  if (!read) {
    // A linked or non-directory evidence root cannot hold a project snapshot.
    // Do not inspect names in its target; report the name to use after repair.
    const evidence = lstatSync(join(root, 'evidence'), { throwIfNoEntry: false });
    if (!evidence?.isDirectory()) return { path: stem + '.json', valid: false };
  }
  for (let suffix = 0; ; suffix++) {
    const path = `${stem}${suffix === 0 ? '' : `-${suffix}`}.json`;
    const file = join(root, path);
    if (!read) {
      // A dangling link still occupies the name. Never follow it to inspect a snapshot.
      const entry = lstatSync(file, { throwIfNoEntry: false });
      if (!entry) return { path, valid: false };
      if (!entry.isFile()) continue;
    }
    try {
      const bytes = read ? read(path) : readFileSync(file);
      if (bytes === undefined) return { path, valid: false };
      // Keep malformed or ambiguous JSON occupied, just like a snapshot that fails its binding check.
      try { decodeRecordObject(bytes); }
      catch { continue; }
      const signoff = { draft_id: draft, structure: { path, sha256: createHash('sha256').update(bytes).digest('hex') } };
      if (valid(signoff, path)) return { path, valid: true };
    } catch (error) {
      if (read && error instanceof Refusal) throw error;
      // Preserve unreadable or invalid existing bytes and select another output path.
    }
  }
}
