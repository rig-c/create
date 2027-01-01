import { createHash } from 'node:crypto';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { lstatSync, readFileSync } from './check-reads.ts';
import { checkNoDuplicateKeys } from './packages-upgrade-json.ts';
import { Refusal } from './refusal.ts';
import type { Json } from './templates.ts';

export type ReceiptFile = { path: string; sha256: string };
export const hash = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');
export const hex = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{64}$/i.test(value);
export const lowercaseHash = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);

export function relativePath(path: unknown): path is string {
  return typeof path === 'string' && path !== '' && !isAbsolute(path) && !path.includes('\\')
    && !path.includes('\0') && !/[\uD800-\uDFFF]/u.test(path);
}

const outside = (path: string): boolean => path === '..' || path.startsWith(`..${sep}`) || isAbsolute(path);

/** Check the original spelling. Normalizing first could erase a symlink before "..". */
function receiptFile(dir: string, path: unknown): string {
  if (!relativePath(path)) throw Error('project-relative receipt path required');
  const rel = relative(dir, resolve(dir, path));
  if (!rel || outside(rel) || rel === 'project.json') throw Error('receipt must stay inside the project');
  const parts = path.split('/').filter(part => part && part !== '.');
  let current = dir;
  for (const [index, part] of parts.entries()) {
    current = resolve(current, part);
    if (outside(relative(dir, current))) throw Error('receipt must stay inside the project');
    const stat = lstatSync(current);
    if (stat.isSymbolicLink()) throw Error('receipt must have no symlink components');
    if (index === parts.length - 1 ? !stat.isFile() : !stat.isDirectory()) {
      throw Error('receipt must name a regular file');
    }
  }
  return current;
}

export function receiptBytes(dir: string, path: unknown): Buffer {
  return readFileSync(receiptFile(dir, path));
}

/** Keep report paths relative to the receipt and retain all their components for the filesystem check. */
export function receiptArtifactPath(dir: string, base: string, path: string): string {
  const prefix = relative(dir, base).split(sep).join('/');
  return prefix === '' ? path : `${prefix}/${path}`;
}

function artifactError(field: string, dir: string, path: string, error: unknown): Error {
  return Error(`${field} '${relative(dir, resolve(dir, path))}': ${(error as Error).message}`);
}

/** Prepared-input validation handles missing plate artifacts and checks their recorded hashes. */
export function checkPlateArtifactPath(field: string, dir: string, path: string): void {
  try { receiptFile(dir, path); }
  catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return;
    throw artifactError(field, dir, path, error);
  }
}

export function verifyReceiptFiles(dir: string, files: [field: string, path: string, sha256: string, recorded?: string][]): void {
  for (const [field, path, sha256, recorded] of files) {
    let actual: string;
    try { actual = hash(receiptBytes(dir, path)); }
    catch (error) { throw artifactError(field, dir, path, error); }
    if (actual !== sha256) throw Error(`${field} '${relative(dir, resolve(dir, path))}' bytes differ from the receipt sha256`);
    if (recorded !== undefined && recorded !== path) {
      try { receiptFile(dir, recorded); }
      catch (error) { throw artifactError(field, dir, recorded, error); }
    }
  }
}

function validateText(value: string): void {
  if (value.includes('\0') || /[\uD800-\uDFFF]/u.test(value)) {
    throw Error('receipt JSON strings cannot contain NUL or an unpaired surrogate');
  }
}

export function parseReceipt(bytes: Buffer): Json {
  let text: string;
  try { text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes); }
  catch { throw Error('receipt must be valid UTF-8'); }
  const report: Json = JSON.parse(text, (key: string, value: unknown) => {
    validateText(key);
    if (typeof value === 'string') validateText(value);
    if (typeof value === 'number' && !Number.isFinite(value)) throw Error('receipt JSON numbers must be finite');
    return value;
  });
  try { checkNoDuplicateKeys(text); }
  catch (error) {
    if (error instanceof Refusal) throw Error('receipt must have no duplicate JSON keys');
    throw error;
  }
  return report;
}
