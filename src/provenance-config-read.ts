import { createHash } from 'node:crypto';
import { lstatSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { readFileSync, realpathSync, withExternalCheckRead } from './check-reads.ts';
import { finiteFragment } from './choices-fragments.ts';
import { decodeRecordObject } from './record-json.ts';
import type { JsonObject } from './templates.ts';

/** How the version's section list was obtained. */
export type ConfigRead = 'verified' | 'absent' | 'changed' | 'unreadable';

/** Read only a regular file contained in the project, allowing an alias for the root itself. */
export function readProvenanceFile(dir: string, path: string): Buffer | undefined {
  if (path.includes('\0') || Buffer.from(path).toString('utf8') !== path) throw new Error('expected a UTF-8 path without NUL');
  const rel = relative(dir, resolve(dir, path));
  if (!rel || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) throw new Error('path leaves the project');
  let file = realpathSync(dir);
  const components = rel.split(sep);
  for (const [index, component] of components.entries()) {
    file = join(file, component);
    // The recorded lstat would hash a symlink's target before we could reject the entry.
    const entry = withExternalCheckRead(() => lstatSync(file, { throwIfNoEntry: false }));
    if (!entry) return;
    if (!(index === components.length - 1 ? entry.isFile() : entry.isDirectory())) throw new Error('expected a literal regular file');
  }
  return readFileSync(file);
}

/** Verify and interpret one snapshot of the producer config. */
export function readConfigSections(dir: string, path: string | null, expected: string | null,
  skip: (key: string, value: unknown) => boolean = () => false): {
  read: ConfigRead; path: string | null; sections: string[] | null; document?: JsonObject;
} {
  if (path === null) return { read: 'absent', path, sections: null };
  try {
    const bytes = readProvenanceFile(dir, path);
    if (bytes === undefined) return { read: 'absent', path, sections: null };
    if (createHash('sha256').update(bytes).digest('hex') !== expected) return { read: 'changed', path, sections: null };
    const document = decodeRecordObject(bytes);
    if (!finiteFragment(document)) return { read: 'unreadable', path, sections: null };
    const sections = Object.entries(document).filter(([key, value]) => !skip(key, value)).map(([key]) => key);
    return { read: 'verified', path, document, sections };
  } catch (error) {
    const read = (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'absent' : 'unreadable';
    return { read, path, sections: null };
  }
}
