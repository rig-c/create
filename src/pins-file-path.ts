import { lstatSync, realpathSync } from './check-reads.ts';
import { isAbsolute, join, relative, resolve, sep, win32 } from 'node:path';

function inside(root: string, target: string): boolean {
  const rel = relative(root, target);
  return Boolean(rel) && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

/** Numbered archives may omit files. Only a confined path may use the recorded hash in that case. */
export function pinPathIsConfined(root: string, path: string): boolean {
  if (!path || path.includes('\0') || /[\uD800-\uDFFF]/u.test(path) || path.includes('\\')
    || isAbsolute(path) || win32.isAbsolute(path)
    || path.split('/').some(piece => !piece || piece === '.' || piece === '..')) return false;
  try {
    const base = realpathSync(root);
    const absolute = resolve(base, path);
    if (!inside(base, absolute)) return false;
    const names = path.split('/');
    let parent = base;
    for (const [index, name] of names.entries()) {
      const file = join(parent, name);
      const stat = lstatSync(file, { throwIfNoEntry: false });
      if (stat === undefined) return true;
      if (stat.isSymbolicLink()) {
        const target = realpathSync(file);
        if (!inside(base, target)) return false;
        const targetStat = lstatSync(target);
        if (index === names.length - 1) return targetStat.isFile();
        if (!targetStat.isDirectory()) return false;
        parent = target;
      } else {
        if (index === names.length - 1) return stat.isFile();
        if (!stat.isDirectory()) return false;
        parent = file;
      }
    }
  } catch { /* Escaping, broken or unreadable links cannot verify a binding. */ }
  return false;
}
