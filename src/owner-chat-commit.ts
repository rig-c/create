import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { refuse } from './refusal.ts';
import { trackableBoundPaths } from './structure.ts';
import type { JsonObject } from './templates.ts';

/** Scope the explicit words file to a writer commit without adding a field to the relay record. */
export function prepareOwnerChatCommit(dir: string, file: string | undefined, chat: JsonObject | undefined): {
  path: string;
  unchanged: () => boolean;
} | undefined {
  if (!file || file === '-' || typeof chat?.owner_words !== 'string') return;
  const root = resolve(dir);
  const canonicalRoot = realpathSync(root);
  const source = isAbsolute(file) ? file : `${process.cwd()}${sep}${file}`;
  const input = resolve(source);
  const local = (path: string): boolean => Boolean(path) && path !== '..' && !path.startsWith(`..${sep}`) && !isAbsolute(path);
  let real: string;
  try { real = realpathSync(source); } catch { return; }
  const rel = relative(canonicalRoot, real);
  if (!local(rel)) return;
  // Accept aliases above the project root (for example /var and /private/var on macOS).
  // Below the root, a different lexical path or any symlink makes this an inline-only relay.
  for (const spelling of new Set([root, canonicalRoot])) {
    const fromRoot = relative(spelling, input);
    if (local(fromRoot) && fromRoot !== rel) return;
  }
  if (!input.endsWith(`${sep}${rel}`)) return;
  const inputRoot = resolve(input.slice(0, -rel.length));
  const path = rel.split(sep).join('/');
  const full = join(canonicalRoot, rel);
  const regular = (): boolean => {
    try {
      if (realpathSync(inputRoot) !== canonicalRoot || !lstatSync(source).isFile()) return false;
      // Inspect the original spelling so a symlink followed by '..' cannot disappear in normalization.
      for (let parent = dirname(source); parent !== dirname(parent); parent = dirname(parent)) {
        const fromRoot = relative(inputRoot, resolve(parent));
        if (local(fromRoot)) {
          if (!lstatSync(parent).isDirectory()) return false;
        } else if (fromRoot && inputRoot !== root && inputRoot !== canonicalRoot && realpathSync(parent) === canonicalRoot) {
          // A second spelling of the root reached through the project itself is a below-root link.
          return false;
        }
      }
      return true;
    } catch { return false; }
  };
  if (!regular() || trackableBoundPaths(dir, [path]).length === 0) return;
  const expected = Buffer.from(chat.owner_words, 'utf8');
  const matches = (): boolean => {
    try { return readFileSync(full).equals(expected); }
    catch { return false; }
  };
  if (!matches()) refuse('PROJECT_COMMIT_FAILED', `${path}: owner chat file changed after reading; restore the relayed words or review the file and retry`);
  return { path, unchanged: () => regular() && matches() };
}
