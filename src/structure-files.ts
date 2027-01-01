import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, realpathSync } from './check-reads.ts';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { parseEvidenceJson } from './evidence-json.ts';
import type { Json, JsonObject } from './templates.ts';

const hash = (b: Buffer): string => createHash('sha256').update(b).digest('hex');

function literalPath(path: unknown): path is string {
  return typeof path === 'string' && !isAbsolute(path) && !/[\\\0]/.test(path)
    && Buffer.from(path).toString('utf8') === path && path.split('/').every(part => part && part !== '.' && part !== '..');
}

export function retainedJson(dir: string, binding: Json | undefined): JsonObject {
  if (binding === null || typeof binding !== 'object' || Array.isArray(binding) || !literalPath(binding.path) || typeof binding.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(binding.sha256)) throw new Error('expected project-relative path and sha256');
  const file = realpathSync(resolve(dir, binding.path));
  const rel = relative(realpathSync(dir), file);
  if (rel === '' || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) throw new Error('file escapes project');
  if (!lstatSync(file).isFile()) throw Error('expected a regular file');
  const bytes = readFileSync(file);
  if (hash(bytes) !== binding.sha256) throw new Error(`${binding.path}: bytes changed`);
  let json: Json;
  try { json = parseEvidenceJson(bytes); }
  catch { throw new SyntaxError(`${binding.path}: expected UTF-8 JSON with unique keys and finite numbers`); }
  if (json === null || typeof json !== 'object' || Array.isArray(json)) throw new Error('expected an object');
  return json;
}

export type Binding = { path: string; sha256: string };

export function currentPartsBytes(dir: string, binding: Binding): Buffer {
  if (!literalPath(binding.path)) throw Error('expected a literal project-relative path');
  const file = resolve(dir, binding.path);
  if (realpathSync(file) !== resolve(realpathSync(dir), binding.path) || !lstatSync(file).isFile()) {
    throw Error(`${binding.path}: expected a literal regular file in the project`);
  }
  const bytes = readFileSync(file);
  if (hash(bytes) !== binding.sha256) throw Error(`${binding.path}: bytes differ from the retained sha256`);
  return bytes;
}
