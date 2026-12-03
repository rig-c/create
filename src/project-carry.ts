import type { Finding } from './check.ts';

const restoreProjectFiles = 'Copy the original outputs/ and any missing bound inputs from the source project to the same project-relative paths.';

export function withProjectRestore(code: string, path: string, reason: string, alternative: string): Finding {
  const remedy = `${restoreProjectFiles} ${alternative}`;
  return { code, path, remedy, message: `${path}: ${reason}. ${remedy}` };
}
