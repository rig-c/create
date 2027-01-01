import { isAbsolute, join, relative, sep } from 'node:path';
import { lstatSync, realpathSync } from './check-reads.ts';
import { isReportText } from './parts-check-json.ts';

export function literalPartsPath(value: unknown): value is string {
  return isReportText(value) && !isAbsolute(value) && !value.includes('\\')
    && value.split('/').every(segment => segment !== '' && segment !== '.' && segment !== '..');
}

/** A resolved path strictly inside the project, or null. */
export function containedPartsPath(root: string, file: string): string | null {
  const rel = relative(root, file);
  return rel === '' || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel) ? null : rel;
}

/** The evidence namespace is checked again when advance publishes under its write lock. */
export function isFreshPartsCheckDestination(dir: string, path: string): boolean {
  if (!path.endsWith('/parts-check.json') || !/^evidence\/(?:parts-check-[1-9][0-9]*\/)?parts-check\.json$/.test(path)) return false;
  try {
    dir = realpathSync(dir);
    if (!lstatSync(dir).isDirectory()) return false;
  } catch {
    return false;
  }
  const segments = path.split('/');
  for (const [index, segment] of segments.entries()) {
    dir = join(dir, segment);
    try {
      if (!lstatSync(dir).isDirectory() || index === segments.length - 1) return false;
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === 'ENOENT';
    }
  }
  return false;
}
