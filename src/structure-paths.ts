import { isAbsolute, relative, resolve, sep } from 'node:path';
import { lstatSync, realpathSync } from './check-reads.ts';
import { gitExcludedSources } from './structure-git.ts';
import { boundPathSyntaxExclusion } from './writer-commit-paths.ts';

export interface BoundPathOptions {
  readonly allowPartsOutputs?: boolean;
}

function ignoredRoot(ignored: readonly string[], top: string): boolean {
  return ignored.includes(top) || top === 'node_modules' || top === '.git';
}

export function ignoredPath(ignored: readonly string[], dir: string, path: string): boolean {
  return [relative(resolve(dir), resolve(dir, path)), relative(realpathSync(dir), realpathSync(resolve(dir, path)))]
    .some(rel => ignoredRoot(ignored, rel.split(sep)[0]!));
}

// A writer can ask about a new leaf. Resolve its existing parent before treating it as trackable.
function canonicalTarget(dir: string, path: string): string {
  const root = realpathSync(dir);
  const parts = path.split('/');
  for (let count = parts.length; count > 0; count--) {
    const prefix = resolve(root, ...parts.slice(0, count));
    if (lstatSync(prefix, { throwIfNoEntry: false })) {
      return relative(root, resolve(realpathSync(prefix), ...parts.slice(count)));
    }
  }
  return path;
}

function structuralExclusion(ignored: readonly string[], dir: string, path: string, options?: BoundPathOptions): string | undefined {
  if (typeof path !== 'string' || Buffer.from(path).toString('utf8') !== path) return 'non-literal project-relative path';
  const syntax = boundPathSyntaxExclusion(path);
  if (syntax) return syntax;
  let target: string;
  try { target = canonicalTarget(dir, path); }
  catch { return 'unresolvable project path'; }
  for (const rel of [path, target]) {
    if (!rel || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return 'path outside project';
    const normalized = rel.split(sep).join('/');
    if (options?.allowPartsOutputs && (normalized === 'outputs/parts' || normalized.startsWith('outputs/parts/'))) continue;
    const top = normalized.split('/')[0]!;
    if (ignoredRoot(ignored, top)) return `directory '${top}/'`;
  }
  return undefined;
}

/** Preserve the specific Git exclusion for literal paths, with structural rules as fallback. */
export function pathExclusion(ignored: readonly string[], dir: string, path: string, options?: BoundPathOptions): string | undefined {
  const reason = structuralExclusion(ignored, dir, path, options);
  if (reason === 'non-literal project-relative path' || reason === 'path outside project' || reason === 'unresolvable project path') return reason;
  return gitExcludedSources(dir, [path]).get(path) ?? reason;
}

export function trackablePaths(ignored: readonly string[], dir: string, paths: readonly string[], options?: BoundPathOptions): string[] {
  const fast = [...new Set(paths)].filter(path => structuralExclusion(ignored, dir, path, options) === undefined);
  if (!fast.length) return [];
  const excluded = gitExcludedSources(dir, fast);
  return fast.filter(path => !excluded.has(path));
}
