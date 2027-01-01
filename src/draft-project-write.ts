import { join } from 'node:path';
import { lstatSync, readFileSync } from './check-reads.ts';
import { decodeRecordObject } from './record-json.ts';
import { refuse } from './refusal.ts';
import type { Json } from './templates.ts';

// JSON.parse can round integer literals or overflow to Infinity. A writer
// would then replace unrelated evidence with a different number or null.
function writableNumbers(value: Json): boolean {
  if (typeof value === 'number') return Number.isFinite(value) && (!Number.isInteger(value) || Number.isSafeInteger(value));
  return value === null || typeof value !== 'object' || Object.values(value).every(writableNumbers);
}

/** Use the same record decoder as check, including for the reload under the writer lock. */
export function readDraftProject(dir: string, derived = false) {
  const file = join(dir, 'project.json');
  let identity;
  try { identity = lstatSync(file, { bigint: true, throwIfNoEntry: false }); }
  catch { refuse('PROJECT_JSON_INVALID', `${file}: restore a readable project.json`); }
  if (!identity && !derived) refuse('PROJECT_JSON_MISSING', `${file} does not exist; run in a project folder or name one`);
  if (!identity?.isFile()) refuse('PROJECT_JSON_INVALID', `${file}: restore project.json as a regular file without a symlink`);
  try {
    const bytes = readFileSync(file);
    const project = decodeRecordObject(bytes);
    if (writableNumbers(project)) return { file, project, bytes, identity };
  } catch (error) {
    // Preserve the ordinary JSON syntax and top-level shape diagnostics.
    if (error instanceof SyntaxError) refuse('PROJECT_JSON_INVALID', `${file}: ${error.message}`);
    if (error instanceof Error && error.message === 'expected a JSON object') {
      refuse('PROJECT_JSON_INVALID', `${file}: not a JSON object`);
    }
  }
  refuse('PROJECT_JSON_INVALID', `${file}: restore a UTF-8 JSON object with unique keys, finite numbers and safe integers`);
}

/** A concurrent replacement can have identical bytes, even through a symlink. */
export function assertDraftDestination(
  { file, identity, bytes }: Pick<ReturnType<typeof readDraftProject>, 'file' | 'identity' | 'bytes'>,
  plan = false,
): void {
  try {
    const current = lstatSync(file, { bigint: true });
    if (current.isFile() && current.dev === identity.dev && current.ino === identity.ino
      && readFileSync(file).equals(bytes)) return;
  } catch { /* A vanished or unreadable destination is a conflict too. */ }
  if (plan) refuse('PLAN_WRITE_CONFLICT', 'project.json: changed while drafting; reload it and retry the plan command');
  refuse('PROJECT_COMMIT_DIRTY', 'project.json: changed during validation; reload the project and retry');
}
