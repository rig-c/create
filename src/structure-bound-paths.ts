import { IGNORED_DIRS } from './ignored-dirs.ts';
import { ignoredPath, pathExclusion, trackablePaths, type BoundPathOptions } from './structure-paths.ts';

export type { BoundPathOptions };

export function structurePathIsIgnored(dir: string, path: string): boolean {
  return ignoredPath(IGNORED_DIRS, dir, path);
}

export function boundPathExclusion(dir: string, path: string, options?: BoundPathOptions): string | undefined {
  return pathExclusion(IGNORED_DIRS, dir, path, options);
}

export function isRetainedBoundPath(dir: string, path: string): boolean {
  return boundPathExclusion(dir, path) === undefined;
}

/** Filter bound project-relative paths to those trackable under hard-coded rules and Git exclusions. */
export function trackableBoundPaths(dir: string, paths: readonly string[], options?: BoundPathOptions): string[] {
  return trackablePaths(IGNORED_DIRS, dir, paths, options);
}
