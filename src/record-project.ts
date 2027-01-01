import { join } from 'node:path';
import { lstatSync, readFileSync } from './check-reads.ts';
import { finiteFragment } from './choices-fragments.ts';
import { checkNoDuplicateKeys } from './packages-upgrade-json.ts';
import { Refusal, refuse } from './refusal.ts';
import type { Json, JsonObject } from './templates.ts';

/** Keep the bytes and their unambiguous JSON interpretation together across a writer or publication check. */
export function readRecordProject(dir: string, command: 'record' | 'job open' | 'job acts'): {
  file: string; bytes: Buffer; project: JsonObject;
} {
  const file = join(dir, 'project.json');
  try {
    const entry = lstatSync(file, { throwIfNoEntry: false });
    if (!entry && command === 'record') refuse('PROJECT_JSON_MISSING', `${file} does not exist; run in a project folder or name one`);
    if (!entry?.isFile()) throw Error('expected a regular file');
    const bytes = readFileSync(file);
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
    const project: Json = JSON.parse(text);
    checkNoDuplicateKeys(text);
    // An overflowing JSON number would turn into null on the next write or standing-record hash.
    if (project !== null && typeof project === 'object' && !Array.isArray(project) && finiteFragment(project)) {
      return { file, bytes, project };
    }
  } catch (error) {
    if (error instanceof Refusal && error.code === 'PROJECT_JSON_MISSING') throw error;
  }
  refuse('PROJECT_JSON_INVALID', `project.json: restore a regular UTF-8 JSON object with unique keys and finite numbers before ${command}`);
}
