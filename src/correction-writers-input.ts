import { join } from 'node:path';
import { finiteFragment } from './choices-fragments.ts';
import { lstatSync } from './check-reads.ts';
import { CorrectionError, correctionBytes, correctionJson } from './corrections-evidence.ts';
import { parseCorrectionOptions, usage } from './correction-writers-options.ts';
import { refuse } from './refusal.ts';

export function correctionOptions(args: string[], now: number) {
  if (!Array.isArray(args)) usage('expected a list of arguments');
  for (const arg of args) if (typeof arg !== 'string') usage('expected string arguments');
  if (!Number.isFinite(now) || !Number.isFinite(new Date(now).getTime())) usage('expected a valid write time');
  return parseCorrectionOptions(args);
}

/** Parse exactly the retained bytes used for the concurrent-write check. */
export function correctionProject(dir: string) {
  const file = join(dir, 'project.json');
  if (!lstatSync(file, { throwIfNoEntry: false })) refuse('PROJECT_JSON_MISSING', `${file} does not exist; run in a project folder or name one`);
  const bytes = correctionBytes(dir, 'project.json');
  try {
    const project = correctionJson(bytes);
    if (!finiteFragment(project)) refuse('PROJECT_JSON_INVALID', `${file}: restore finite JSON numbers before recording corrections`);
    return { file, project, bytes };
  } catch (error) {
    if (error instanceof CorrectionError) refuse('PROJECT_JSON_INVALID', `${file}: ${error.message}; restore a UTF-8 JSON object with unique keys`);
    throw error;
  }
}
