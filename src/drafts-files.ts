import { createHash } from 'node:crypto';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { lstatSync, readFileSync, readdirSync, realpathSync } from './check-reads.ts';
import { checkNoDuplicateKeys } from './packages-upgrade-json.ts';
import type { Json, JsonObject } from './templates.ts';

export const sha = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');
const hex = (v: Json | undefined): v is string => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v);
export function inside(root: string, path: string): boolean {
  const rel = relative(root, path);
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

function literalPath(path: string): boolean {
  return !isAbsolute(path) && !path.includes('\0') && Buffer.from(path, 'utf8').toString('utf8') === path
    && path.split('/').every(part => part !== '..' && part !== '.' && part !== '');
}

export function fileAt(dir: string, path: string, root: string): string {
  if (!literalPath(path)) throw new Error(`${path}: expected a project-relative literal path`);
  if (!inside(realpathSync(dir), realpathSync(resolve(dir, root)))) throw new Error(`${root}: draft root escapes the project`);
  const file = resolve(dir, path);
  if (!inside(resolve(dir, root), file) || !inside(realpathSync(resolve(dir, root)), realpathSync(file))) throw new Error(`${path}: outside ${root}`);
  if (!lstatSync(file).isFile()) throw new Error(`${path}: expected a regular file`);
  return file;
}

function inventory(dir: string, path: string, root: string): JsonObject[] {
  const absolute = resolve(dir, path);
  if (!inside(resolve(dir, root), absolute) && absolute !== resolve(dir, root)) throw new Error(`${path}: outside ${root}`);
  if (!inside(realpathSync(resolve(dir, root)), realpathSync(absolute)) && realpathSync(absolute) !== realpathSync(resolve(dir, root))) throw new Error(`${path}: escapes ${root}`);
  if (!lstatSync(absolute).isDirectory()) throw new Error(`${path}: expected a directory without symlinks`);
  const files: JsonObject[] = [];
  for (const name of readdirSync(absolute).sort()) {
    const entry = join(path, name).split(sep).join('/');
    const info = lstatSync(resolve(dir, entry));
    if (info.isDirectory()) files.push(...inventory(dir, entry, root));
    else files.push({ path: entry, sha256: sha(readFileSync(fileAt(dir, entry, root))) });
  }
  return files;
}

function isObject(value: Json | undefined): value is JsonObject {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function readDraftJson(bytes: Buffer, path: string): Json {
  let text: string;
  try { text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes); }
  catch { throw new Error(`${path}: expected valid UTF-8`); }
  const value = JSON.parse(text) as Json;
  try { checkNoDuplicateKeys(text); }
  catch { throw new Error(`${path}: expected one value per JSON key`); }
  return value;
}

/** parts.json, parts/* and the painting declared by the verified manifest. */
export function partsInventory(dir: string, path: string, root: string, manifest?: JsonObject): { files: JsonObject[]; painting: string | null } {
  const raster = manifest?.painting_in_rig;
  const painting = isObject(raster) && typeof raster.path === 'string' ? `${path}/${raster.path}` : null;
  const all = inventory(dir, path, root);
  return { files: all.filter(f => f.path === `${path}/parts.json` || String(f.path).startsWith(`${path}/parts/`) || f.path === painting), painting };
}

export function binding(v: Json | undefined): v is JsonObject {
  return isObject(v) && typeof v.path === 'string' && hex(v.sha256);
}

/** Every name on the way must be a real directory, and the last a non-symlink; returns whether a name is absent. */
function absentAlong(dir: string, path: string): boolean {
  const names = path.split('/');
  let current = realpathSync(dir);
  for (const [i, name] of names.entries()) {
    current = join(current, name);
    let info;
    try { info = lstatSync(current); } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return true;
      throw error;
    }
    if (info.isSymbolicLink() || (i < names.length - 1 && !info.isDirectory())) throw new Error(`${path}: draft path traverses a symlink or non-directory`);
  }
  return false;
}

/** Absence may be regenerable; symlinks, escaped paths and present wrong kinds are never absence. */
export function draftFileUnavailable(dir: string, path: string, root: string): boolean {
  if (!literalPath(path)) throw new Error(`${path}: expected a literal project-relative draft path`);
  const target = resolve(dir, path);
  if (target !== resolve(dir, root) && !inside(resolve(dir, root), target)) throw new Error(`${path}: outside ${root}`);
  return absentAlong(dir, path);
}

/** A config-named input binds wherever it sits inside the project; one under the draft root is a draft artifact. */
const projectInput = (dir: string, path: string, root: string): boolean => !inside(resolve(dir, root), resolve(dir, path));

/**
 * Availability of a `config_inputs` binding. Under the draft root it is a regenerable draft artifact;
 * elsewhere in the project it is a project input, never regenerable, so its absence throws.
 */
export function draftInputUnavailable(dir: string, path: string, root: string): boolean {
  if (!projectInput(dir, path, root)) return draftFileUnavailable(dir, path, root);
  inputAt(dir, path);
  return false;
}

/** A project input outside the draft root: a literal path to a regular file inside the project, also after symlinks. */
function inputAt(dir: string, path: string): string {
  if (!literalPath(path)) throw new Error(`${path}: expected a project-relative literal path`);
  const file = resolve(dir, path);
  if (!inside(resolve(dir), file)) throw new Error(`${path}: outside the project`);
  if (absentAlong(dir, path)) throw new Error(`${path}: config-named project input is missing`);
  if (!inside(realpathSync(dir), realpathSync(file))) throw new Error(`${path}: outside the project`);
  if (!lstatSync(file).isFile()) throw new Error(`${path}: expected a regular file`);
  return file;
}

/** The bytes a draft binding names: its own artifacts under the draft root, config-named inputs anywhere in the project. */
export const bindingAt = (dir: string, path: string, root: string, input: boolean): string => input && projectInput(dir, path, root) ? inputAt(dir, path) : fileAt(dir, path, root);
