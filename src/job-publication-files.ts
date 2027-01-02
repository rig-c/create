import { lstatSync, readFileSync, realpathSync } from './check-reads.ts';
import { join } from 'node:path';
import { type JobPublishedContext } from '@rig-c/review/job-host';
import { refuse } from './refusal.ts';

/** Mirrors Review's `jobPath` refused-character rule (`src/job-api.ts` in `@rig-c/review`). */
export const REVIEW_REFUSED_JOB_PATH = /[\\:%?#]/;

export function isPublicationPath(path: string): boolean {
  return Boolean(path) && path.length <= 4096
    && path.split('/').every(piece => piece && piece !== '.' && piece !== '..')
    && !REVIEW_REFUSED_JOB_PATH.test(path) && !/[\x00-\x1f\x7f]/.test(path) && !/[\uD800-\uDFFF]/u.test(path);
}

export function assertPublicationPath(path: string): void {
  if (!isPublicationPath(path)) {
    refuse(
      'JOB_PUBLICATION_INVALID',
      `project.json: declared publication path ${path} is refused by Review's jobPath rule (empty, ".", ".." or matching [\\:%?#]); restore a literal project-relative source`,
    );
  }
}

export function publicationFile(root: string, path: string): Buffer {
  return readFileSync(publicationFilePath(root, path));
}

export function publicationFilePath(root: string, path: string): string {
  assertPublicationPath(path);
  try {
    // Allow a project-root alias while still rejecting links below that root.
    const absolute = join(realpathSync(root), path);
    if (realpathSync(absolute) === absolute && lstatSync(absolute).isFile()) return absolute;
  } catch { /* Named below. */ }
  refuse('JOB_PUBLICATION_INVALID', `project.json: ${path} must be a regular source without symlinks; restore its retained bytes`);
}

export type FileSeal = JobPublishedContext['files'][number];
