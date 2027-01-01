import { relative, resolve, sep } from 'node:path';
import { lstatSync, realpathSync } from './check-reads.ts';
import type { FileBinding } from './parts-verdict.ts';
import { hashRunFolder as readRunFolder, inside, readHash } from './prepared-inputs-run.ts';

/** Keep missing artifacts on the existing regeneration path. Stop at an unsafe ancestor before reading it. */
export function unsafeDerivedPath(dir: string, path: string, directory = false): boolean {
  if (!inside(dir, path) || path.includes('\0') || Buffer.from(path, 'utf8').toString('utf8') !== path) return true;
  const segments = relative(dir, resolve(dir, path)).split(sep);
  let current: string;
  try { current = realpathSync(dir); } catch { return true; }
  const root = current;
  for (const [index, name] of segments.entries()) {
    current = resolve(current, name);
    let info;
    try { info = lstatSync(current); } catch (error) { return (error as NodeJS.ErrnoException).code !== 'ENOENT'; }
    if (info.isSymbolicLink()) {
      try {
        current = realpathSync(current);
        if (current !== root && !inside(root, relative(root, current))) return true;
        info = lstatSync(current);
      } catch { return true; }
    }
    if (index < segments.length - 1 || directory) {
      if (!info.isDirectory()) return true;
    } else if (!info.isFile()) return true;
  }
  return false;
}

export function readPreparedHash(dir: string, path: string): string {
  if (unsafeDerivedPath(dir, path)) throw new Error(`cannot read '${path}'`);
  return readHash(dir, path);
}

export function hashRunFolder(dir: string, folder: string, readLayersManifest?: (bytes: Buffer) => void): { members: FileBinding[]; sha256: string } {
  if (unsafeDerivedPath(dir, folder, true)) throw new Error(`${folder} is not a directory`);
  return readRunFolder(dir, folder, readLayersManifest);
}
