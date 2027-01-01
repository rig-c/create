import { join } from 'node:path';
import { finiteFragment } from './choices-fragments.ts';
import { lstatSync } from './check-reads.ts';
import { CorrectionError, correctionBytes, correctionJson } from './corrections-evidence.ts';
import { parseCorrectionOptions, usage } from './correction-writers-options.ts';
import { registrationObject } from './registration-json.ts';
import { refuse } from './refusal.ts';
import type { JsonObject } from './templates.ts';

export function correctionOptions(args: string[], now: number) {
  if (!Array.isArray(args)) usage('expected a list of arguments');
  for (const arg of args) if (typeof arg !== 'string') usage('expected string arguments');
  if (!Number.isFinite(now) || !Number.isFinite(new Date(now).getTime())) usage('expected a valid write time');
  const parsed = parseCorrectionOptions(args);
  const directory = parsed.positional[parsed.action === 'resolve' ? 1 : 0];
  if (directory === '') usage('name a project directory or omit it');
  const paths = ['--parts-file', '--verbatim-file', '--patch-file', '--feedback-file', '--reasoning-file', '--applied-feedback'];
  for (const path of [directory, ...paths.map(flag => parsed.opts[flag])]) {
    if (path !== undefined && /[\0\uD800-\uDFFF]/u.test(path)) usage('use file and directory paths without NUL or unpaired surrogates');
  }
  return parsed;
}

/** Both the mesh APIs and the CLI reserialize the entire project, including unrelated state. */
export function correctionWriteInput(dir: string, bytes: Buffer): JsonObject {
  try { return registrationObject(bytes); }
  catch {
    // Preserve the correction reader's syntax, duplicate-key and non-finite diagnostics.
    const project = correctionJson(bytes);
    const file = join(dir, 'project.json');
    if (!finiteFragment(project)) refuse('PROJECT_JSON_INVALID', `${file}: restore finite JSON numbers before recording corrections`);
    refuse('PROJECT_JSON_INVALID', `${file}: restore safe integer literals before recording corrections`);
  }
}

/** Parse exactly the retained bytes used for the concurrent-write check. */
export function correctionProject(dir: string) {
  const file = join(dir, 'project.json');
  if (!lstatSync(file, { throwIfNoEntry: false })) refuse('PROJECT_JSON_MISSING', `${file} does not exist; run in a project folder or name one`);
  const bytes = correctionBytes(dir, 'project.json');
  try {
    return { file, project: correctionWriteInput(dir, bytes), bytes };
  } catch (error) {
    if (error instanceof CorrectionError) refuse('PROJECT_JSON_INVALID', `${file}: ${error.message}; restore a UTF-8 JSON object with unique keys`);
    throw error;
  }
}
