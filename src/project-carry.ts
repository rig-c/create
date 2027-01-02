import type { Finding } from './check-context.ts';

const restoreProjectFiles = 'Copy the original outputs/ and any missing bound inputs from the source project to the same project-relative paths (node_modules/@rig-c/create/docs/PROJECT.md § Moving an accepted project).';

export function withProjectRestore(code: string, path: string, reason: string, alternative: string): Finding {
  const remedy = `${restoreProjectFiles} ${alternative}`;
  return { code, path, remedy, message: `${path}: ${reason}. ${remedy}` };
}
