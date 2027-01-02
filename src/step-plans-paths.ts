/** Symlink-safe path and hashing helpers for step plans. */
import { createHash } from 'node:crypto';
import { isAbsolute, join, normalize, sep } from 'node:path';
import { lstatSync, readFileSync, realpathSync } from './check-reads.ts';

export const STEP_PLAN_ISO = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/;
export const STEP_PLAN_HEX = /^[a-f0-9]{64}$/;
export const nonblank = (value: unknown): value is string => typeof value === 'string' && value.trim() !== '';
export const isIsoClock = (value: unknown): value is string => {
  if (typeof value !== 'string') return false;
  const match = /^(\d{4})-(\d\d)-(\d\d)T(\d\d):(\d\d):(\d\d)(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.exec(value);
  if (!match || !Number.isFinite(Date.parse(value))) return false;
  const [year, month, day] = match.slice(1).map(Number);
  const check = new Date(Date.UTC(year!, month! - 1, day!));
  return check.getUTCFullYear() === year && check.getUTCMonth() === month! - 1 && check.getUTCDate() === day;
};
export const sha256 = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');

/** A literal project-relative path that stays strictly inside the project folder. */
export function insidePath(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0 || value.trim() !== value) return false;
  if (value.includes('\0') || /[\uD800-\uDFFF]/u.test(value) || value.includes('\\') || value.includes(':')) return false;
  if (value === '.' || value === '..' || value.endsWith('/') || isAbsolute(value) || normalize(value) !== value) return false;
  return !value.startsWith(`..${sep}`) && !value.startsWith('../')
    && value.split('/').every(part => part !== '' && part !== '.' && part !== '..');
}

function regularProjectFile(dir: string, path: string): string | undefined {
  if (!insidePath(path)) return undefined;
  try {
    const rootReal = realpathSync(dir);
    let current = rootReal;
    const parts = path.split('/');
    for (let i = 0; i < parts.length; i++) {
      current = join(current, parts[i]!);
      const entry = lstatSync(current);
      if (entry.isSymbolicLink()) return undefined;
      if (i < parts.length - 1 ? !entry.isDirectory() : !entry.isFile()) return undefined;
    }
    return current;
  } catch {
    return undefined;
  }
}

export function stepPlanFileHash(dir: string, path: string): string | undefined {
  const file = regularProjectFile(dir, path);
  if (!file) return undefined;
  try { return sha256(readFileSync(file)); } catch { return undefined; }
}

export function stepPlanText(dir: string, path: string): string | undefined {
  const file = regularProjectFile(dir, path);
  if (!file) return undefined;
  try { return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(readFileSync(file)); } catch { return undefined; }
}
