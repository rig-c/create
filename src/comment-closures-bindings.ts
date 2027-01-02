import { refuse } from './refusal.ts';
import type { Json, JsonObject } from './templates.ts';

export type CommentStatus = 'current' | 'earlier';

export interface CommentFileBinding {
  readonly path: string;
  readonly sha256: string;
}

export interface CommentClosure {
  readonly comment: number;
  readonly act_sha256: string;
  readonly by: string;
  readonly at: string;
  readonly after: CommentFileBinding[];
  readonly response_scope_required?: true;
  readonly replaces?: number;
  readonly no_change?: true;
  readonly reason?: string;
}

export interface NextComment {
  subject?: JsonObject;
  readonly comment: number;
  readonly act_sha256: string | null;
  readonly source: Json;
  readonly at: Json;
  readonly by: Json;
  readonly status: CommentStatus;
  readonly closed: boolean;
  readonly saw: CommentFileBinding[];
  readonly comments: Json[];
}

export const hex64 = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
export const nonblank = (value: unknown): value is string => typeof value === 'string' && value.trim() !== '';
export const literalPath = (path: unknown): path is string => typeof path === 'string' && path.length > 0 && !path.includes('\0') && !/[\uD800-\uDFFF]/u.test(path)
  && !path.startsWith('/') && !path.includes('\\') && !path.includes(':')
  && path.split('/').every(part => part !== '' && part !== '.' && part !== '..');

export function clock(value: unknown): number {
  return typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(value)
    ? Date.parse(value) : NaN;
}

function isObject(value: Json | undefined): value is JsonObject {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export const fieldName = 'comment_closures';
export const invalidCode = 'COMMENT_CLOSURE_INVALID';
export function invalid(path: string, detail: string): never {
  refuse(invalidCode, `project.json.${path}: ${detail}; use rig-create comment --close <index> --act-sha256 <sha256> --after <path>=<sha256> with the comment receipt hash and the changed file hashes`);
}

export function invalidNoChange(path: string, detail: string): never {
  refuse(invalidCode, `project.json.${path}: ${detail}; use --no-change with a nonblank --reason or --reason-file and omit --after, or use --after for changed files and omit --no-change`);
}

export function closureBindings(row: JsonObject, path: string): CommentFileBinding[] {
  if (row.no_change === undefined) return parseAfterArray(row.after, path);
  if (row.no_change !== true || !Array.isArray(row.after) || row.after.length !== 0 || !nonblank(row.reason)) {
    invalidNoChange(path, 'a no-change closure requires no_change: true, after: [] and a nonblank reason');
  }
  return [];
}

function parseAfterArray(value: unknown, path: string): CommentFileBinding[] {
  if (!Array.isArray(value) || value.length === 0) {
    invalid(path, 'after must be a non-empty array of { path, sha256 } bindings for the files changed in response');
  }
  const out: CommentFileBinding[] = [];
  let previous = '';
  for (const [index, entry] of value.entries()) {
    const itemPath = `${path}.after[${index}]`;
    if (!isObject(entry) || Object.keys(entry).length !== 2 || !Object.hasOwn(entry, 'path') || !Object.hasOwn(entry, 'sha256')
      || !literalPath(entry.path) || !hex64(entry.sha256)) {
      invalid(itemPath, 'expected { path, sha256 } with a literal project-relative path and a 64-hex sha256');
    }
    if (!(previous < entry.path)) {
      invalid(itemPath, 'after bindings must sort by path with no duplicate');
    }
    previous = entry.path;
    out.push({ path: entry.path, sha256: entry.sha256 });
  }
  return out;
}

export function replacesClosure(row: JsonObject, raw: Json | undefined, previous: number | undefined): boolean {
  return previous !== undefined && row.replaces === previous
    && isObject(raw) && raw.response_scope_required === true && raw.no_change === undefined
    && row.act_sha256 === raw.act_sha256 && clock(row.at) >= clock(raw.at);
}

export function parseAfterFlag(spec: string): CommentFileBinding {
  const eq = spec.lastIndexOf('=');
  if (eq <= 0 || eq === spec.length - 1) {
    invalid(fieldName, `expected <path>=<sha256> for --after, got ${JSON.stringify(spec)}`);
  }
  const path = spec.slice(0, eq);
  const hash = spec.slice(eq + 1);
  if (!literalPath(path) || !hex64(hash)) {
    invalid(fieldName, `--after ${JSON.stringify(spec)} must name a literal project-relative path and a 64-hex sha256`);
  }
  return { path, sha256: hash };
}
