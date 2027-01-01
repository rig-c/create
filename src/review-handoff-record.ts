import { projectSource } from './check-project-record.ts';
import { readFileSync } from './check-reads.ts';
import { checkNoDuplicateKeys } from './packages-upgrade-json.ts';
import { refuse } from './refusal.ts';
import { isObject } from './review-versions.ts';
import type { Json, JsonObject } from './templates.ts';

/** Read the same regular, unique-key UTF-8 record that check accepts. */
export function readHandoffRecord(dir: string): JsonObject {
  const source = projectSource(dir, undefined);
  if ('failure' in source) {
    const { code, path, message } = source.failure;
    refuse(code, code === 'PROJECT_JSON_MISSING' ? `${path} does not exist; run in a project folder or name one` : message);
  }
  if ('candidate' in source) return source.candidate;
  const { file } = source;
  let bytes: Buffer;
  try { bytes = readFileSync(file); }
  catch (error) { refuse('PROJECT_JSON_INVALID', `${file}: ${error instanceof Error ? error.message : String(error)}`); }
  const malformed = () => refuse('PROJECT_JSON_INVALID', `${file}: restore a UTF-8 JSON object with unique keys`);
  let text: string;
  try { text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes); }
  catch { return malformed(); }
  let project: Json;
  try { project = JSON.parse(text) as Json; }
  catch (error) { refuse('PROJECT_JSON_INVALID', `${file}: ${error instanceof Error ? error.message : String(error)}`); }
  if (!isObject(project)) refuse('PROJECT_JSON_INVALID', `${file}: not a JSON object`);
  try { checkNoDuplicateKeys(text); }
  catch { return malformed(); }
  return project;
}
