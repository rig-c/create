import { join } from 'node:path';
import { lstatSync, readFileSync } from './check-reads.ts';
import { registrationObject } from './registration-json.ts';
import { refuse } from './refusal.ts';
import type { JsonObject } from './templates.ts';

export function isSha256(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
}

export function decodeReceipt(bytes: Buffer): unknown {
  try { return registrationObject(bytes); }
  catch { refuse('JOB_OUTBOX_INVALID', 'project.json: malformed private receipt; restore its unique-key UTF-8 JSON before reconciling'); }
}

export function readProjectBytes(root: string): Buffer {
  const path = join(root, 'project.json');
  if (!lstatSync(path).isFile()) refuse('PROJECT_JSON_INVALID', 'project.json: restore a regular project file before publishing');
  return readFileSync(path);
}

export function publicationProject(bytes: Buffer): JsonObject {
  try { return registrationObject(bytes); }
  catch { refuse('PROJECT_JSON_INVALID', 'project.json: restore a UTF-8 JSON object with unique keys before publishing'); }
}
