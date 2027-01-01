import { createHash } from 'node:crypto';
import { basename, dirname, join, resolve } from 'node:path';
import { existsSync, lstatSync, readFileSync, realpathSync, statSync } from './check-reads.ts';
import { isObject } from './collection-binding-interview.ts';
import { parseEvidenceJson } from './evidence-json.ts';
import type { JsonObject } from './templates.ts';

export const IGNORED_BINDING_ROOTS = new Set([
  '.git',
  'node_modules',
  '.rig-create-review',
  '.rig-review',
  'derived',
  'outputs',
  'scratch',
  'jobs',
  'build',
  'dist',
]);

export function sha256Hex(bytes: string | Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

/** Where interview --check was pointed, when that is a collection. */
export function collectionDirOf(target: string): string | null {
  const abs = resolve(target);
  if (basename(abs) === 'collection.json' && existsSync(abs) && statSync(abs).isFile()) return resolve(abs, '..');
  if (existsSync(join(abs, 'collection.json')) && !existsSync(join(abs, 'project.json'))) return abs;
  return null;
}

export function isLiveMemberRoot(dir: string): boolean {
  return basename(dirname(resolve(dir))) === 'members';
}

export function externalCollectionFile(dir: string): string {
  return join(dirname(dirname(resolve(dir))), 'collection.json');
}

/** A lone surrogate aliases the replacement character when encoded as UTF-8. */
export function isBindingPathString(path: unknown): path is string {
  return typeof path === 'string' && !/[\0\uD800-\uDFFF]/u.test(path);
}

export function isValidCollectionBindingPath(path: string): boolean {
  if (!isBindingPathString(path) || !path.endsWith('.json')) return false;
  if (/[\\:%?#\x00-\x1f]/.test(path)) return false;
  const pieces = path.split('/');
  if (pieces.some((piece) => !piece || piece === '.' || piece === '..' || piece.startsWith('.'))) return false;
  if (IGNORED_BINDING_ROOTS.has(pieces[0]!)) return false;
  if (path === 'project.json' || path === 'package.json' || path === 'collection.json') return false;
  return true;
}

export function parseJsonObjectBytes(bytes: Buffer): { ok: true; value: JsonObject } | { ok: false; error: string } {
  try {
    const value = parseEvidenceJson(bytes);
    return isObject(value) ? { ok: true, value } : { ok: false, error: 'not a JSON object' };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

/** Inspect even dangling links. A writer may create only the missing suffix. */
export function bindingDestination(realRoot: string, relPath: string):
  | { ok: true; file: string; exists: boolean; missingParents: string[] }
  | { ok: false; reason: string } {
  if (!isValidCollectionBindingPath(relPath)) {
    return { ok: false, reason: 'expected a literal project-relative .json path outside ignored and reserved paths' };
  }
  const pieces = relPath.split('/');
  const missingParents: string[] = [];
  let current = realRoot;
  try {
    if (realpathSync(realRoot) !== realRoot) return { ok: false, reason: 'member root changed' };
    for (const [i, piece] of pieces.entries()) {
      current = join(current, piece);
      const last = i === pieces.length - 1;
      const stat = lstatSync(current, { throwIfNoEntry: false });
      if (!stat) {
        if (!last) missingParents.push(current);
        continue;
      }
      if (stat.isSymbolicLink() || (last ? !stat.isFile() : !stat.isDirectory()) || realpathSync(current) !== current) {
        return { ok: false, reason: `${relPath} must be a regular file under real directories without symlinks` };
      }
      if (last) return { ok: true, file: current, exists: true, missingParents };
    }
    return { ok: true, file: current, exists: false, missingParents };
  } catch {
    return { ok: false, reason: `cannot inspect ${relPath} inside the project root` };
  }
}

export function readRegularBindingFile(dir: string, relPath: string): { ok: true; bytes: Buffer } | { ok: false; reason: string } {
  try {
    if (!isBindingPathString(dir)) return { ok: false, reason: 'invalid member directory path' };
    if (lstatSync(resolve(dir)).isSymbolicLink()) return { ok: false, reason: 'member root must not be a symlink' };
    const dest = bindingDestination(realpathSync(resolve(dir)), relPath);
    if (!dest.ok) return dest;
    if (dest.exists) return { ok: true, bytes: readFileSync(dest.file) };
  } catch {
    // A missing or unreadable binding has the same remedy.
  }
  return { ok: false, reason: 'binding file does not exist or is unreadable' };
}

export function readExternalCollection(dir: string): {
  readonly liveMember: boolean;
  readonly file: string;
  readonly exists: boolean;
  readonly rawBytes: Buffer | null;
  readonly sha256: string | null;
  readonly collection: JsonObject | null;
  readonly error: string | null;
} {
  const liveMember = isLiveMemberRoot(dir);
  const file = externalCollectionFile(dir);
  if (!liveMember) {
    return { liveMember: false, file, exists: false, rawBytes: null, sha256: null, collection: null, error: null };
  }
  let rawBytes: Buffer;
  try {
    if (!isBindingPathString(dir)) throw Error('invalid member directory path');
    const root = resolve(dir);
    if (lstatSync(dirname(root), { throwIfNoEntry: false })?.isSymbolicLink()
      || lstatSync(root, { throwIfNoEntry: false })?.isSymbolicLink()) {
      throw Error('expected a member directory under members without symlinks');
    }
    const stat = lstatSync(file, { throwIfNoEntry: false });
    if (!stat) {
      return { liveMember: true, file, exists: false, rawBytes: null, sha256: null, collection: null, error: `${file} does not exist` };
    }
    if (!stat.isFile()) throw Error('expected a regular collection.json without symlinks');
    rawBytes = readFileSync(file);
  } catch (e) {
    return { liveMember: true, file, exists: true, rawBytes: null, sha256: null, collection: null, error: e instanceof Error ? e.message : String(e) };
  }
  const sha256 = sha256Hex(rawBytes);
  const parsed = parseJsonObjectBytes(rawBytes);
  if (!parsed.ok) {
    return { liveMember: true, file, exists: true, rawBytes, sha256, collection: null, error: parsed.error };
  }
  return { liveMember: true, file, exists: true, rawBytes, sha256, collection: parsed.value, error: null };
}
