export const OUTPUTS_IGNORE = ['/outputs/*', '!/outputs/parts/'] as const;
export const BASELINE_PATHS = ['project.json', 'package.json', 'bun.lock'] as const;
export const GITIGNORE_MIGRATION_LINE = `gitignore: /outputs/ -> ${OUTPUTS_IGNORE.join(' ')}`;

const EXCLUDED_BOUND_PATHS = new Set<string>([
  ...BASELINE_PATHS,
  '.gitignore',
  'collection.json',
  'review-live.json',
]);

/** Return why a project-relative path is syntactically or structurally ineligible for scoped commits, or undefined. */
export function boundPathSyntaxExclusion(path: string): string | undefined {
  if (
    path.length === 0 || path.startsWith('/') || path.includes('\\') || path.includes('\0')
    || path.split('/').some(part => !part || ['.', '..', '.git'].includes(part.toLowerCase()))
  ) {
    return 'non-literal project-relative path';
  }
  if (EXCLUDED_BOUND_PATHS.has(path)) return `reserved path '${path}'`;
  if (path.startsWith('scratch/')) return "directory 'scratch/'";
  if (path.startsWith('node_modules/')) return "directory 'node_modules/'";
  if (path.startsWith('.rig-create-')) return "reserved prefix '.rig-create-'";
  return undefined;
}

/** Whether a project-relative path is eligible for scoped tool-write commits. */
export function isEligibleBoundPath(path: string): boolean {
  return boundPathSyntaxExclusion(path) === undefined;
}

/** Filter bound project-relative paths to those eligible for scoped tool-write commits. */
export function eligibleBoundPaths(paths: readonly string[]): string[] {
  return [...new Set(paths)].filter(isEligibleBoundPath);
}
