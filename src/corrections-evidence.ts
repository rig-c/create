import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, realpathSync } from './check-reads.ts';
import { isAbsolute, join, relative, sep } from 'node:path';
import type { Json, JsonObject } from './templates.ts';
import { checkNoDuplicateKeys } from './packages-upgrade-json.ts';

export function isObject(value: Json | undefined): value is JsonObject {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export const CORRECTION_SPEC = 'rig-create/correction@1';
export const correctionHash = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');
export const hex = (v: unknown): v is string => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v);
export const text = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0;
export const id = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(v);
export const date = (v: unknown): number => {
  if (typeof v !== 'string') return NaN;
  const match = /^(\d{4})-(\d\d)-(\d\d)T.*(?:Z|[+-]\d\d:\d\d)$/.exec(v);
  if (!match) return NaN;
  const parsed = Date.parse(v);
  if (!Number.isFinite(parsed)) return NaN;
  const [year, month, day] = match.slice(1).map(Number);
  const check = new Date(Date.UTC(year!, month! - 1, day!));
  return check.getUTCFullYear() === year && check.getUTCMonth() === month! - 1 && check.getUTCDate() === day ? parsed : NaN;
};
export const closed = (v: JsonObject, required: string[], optional: string[] = []): boolean => required.every(k => k in v) && Object.keys(v).every(k => required.includes(k) || optional.includes(k));
export class CorrectionError extends Error {
  constructor(readonly code: string, why: string) { super(why); }
}
export function fail(code: string, why: string): never { throw new CorrectionError(code, why); }
/** Every ancestor must be a real directory, including under an otherwise contained symlink. */
export function correctionBytes(dir: string, path: string): Buffer {
  try {
    if (isAbsolute(path) || path.includes('\\') || path.split('/').some(p => !p || p === '.' || p === '..') || ['node_modules', '.git', 'scratch'].includes(path.split('/')[0] as string)) throw Error('expected literal retained project-relative file');
    let current = realpathSync(dir);
    for (const [i, part] of path.split('/').entries()) {
      current = join(current, part);
      const info = lstatSync(current);
      if (info.isSymbolicLink() || (i === path.split('/').length - 1 ? !info.isFile() : !info.isDirectory())) throw Error('nonregular file or symlink');
    }
    const rel = relative(realpathSync(dir), realpathSync(current));
    if (rel.startsWith(`..${sep}`) || rel === '..' || isAbsolute(rel)) throw Error('outside project');
    return readFileSync(current);
  } catch (e) { return fail('CORRECTION_FILE', `${path}: ${e instanceof Error ? e.message : String(e)}`); }
}
export function correctionBinding(dir: string, path: string): JsonObject { return { path, sha256: correctionHash(correctionBytes(dir, path)) }; }
export function correctionFile(dir: string, binding: Json | undefined): Buffer {
  if (!isObject(binding) || !closed(binding, ['path', 'sha256']) || !text(binding.path) || !hex(binding.sha256)) fail('CORRECTION_MALFORMED', 'expected file {path,sha256}');
  const bytes = correctionBytes(dir, binding.path);
  if (correctionHash(bytes) !== binding.sha256) fail('CORRECTION_HASH', `${binding.path}: bytes differ from sha256`);
  return bytes;
}
export function correctionJson(bytes: Buffer): JsonObject {
  try {
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
    const v: Json = JSON.parse(text);
    checkNoDuplicateKeys(text);
    if (!isObject(v)) throw Error('expected object');
    return v;
  }
  catch (e) { return fail('CORRECTION_FILE', `invalid retained JSON: ${e instanceof Error ? e.message : String(e)}`); }
}

/** Grammar only. Pointer resolution, JSON Patch replay, route computation and producer measurements are forbidden. */
export function validateCorrectionPatch(v: JsonObject): void {
  const bad = (why: string): never => fail('CORRECTION_PATCH_INVALID', why);
  if (!closed(v, ['schema', 'config_sha256', 'ops', 'producer', 'op']) || v.schema !== 'rig-review-config-patch/1' || !hex(v.config_sha256)) bad('expected exact config-patch/1 fields');
  const producer = v.producer;
  const command = v.op;
  if (!isObject(producer) || !closed(producer, ['name', 'version']) || !text(producer.name) || !text(producer.version)) bad('producer requires name/version');
  if (!isObject(command) || !closed(command, ['cmd', 'args']) || typeof command.cmd !== 'string' || !['rig', 'remesh'].includes(command.cmd) || !Array.isArray(command.args) || command.args.some(a => typeof a !== 'string')) bad('invalid patch command');
  const cmd = command as JsonObject;
  const args = cmd.args as string[];
  const allowed: Record<string, string[]> = { '--idle-keys': ['ctl', 'direct'], '--page-edges': ['pot', 'free'], '--pack-shape': ['rect', 'polygon'] };
  const seen = new Set<string>();
  for (let i = 0; i < args.length; i += 2) {
    const flag = args[i] as string; const value = args[i + 1];
    if (seen.has(flag) || !value || (flag === '--part' ? cmd.cmd !== 'remesh' || !/^[A-Za-z0-9_][A-Za-z0-9_.-]*$/.test(value) : !Object.hasOwn(allowed, flag) || !allowed[flag]?.includes(value))) bad(`invalid/duplicate non-path arg ${flag}`);
    seen.add(flag);
  }
  if (cmd.cmd === 'remesh' && !seen.has('--part')) bad('remesh needs --part');
  if (!Array.isArray(v.ops) || v.ops.length < 1 || v.ops.length > 256) bad('ops must hold 1–256 entries');
  for (const raw of v.ops as Json[]) {
    if (!isObject(raw) || typeof raw.op !== 'string' || !['add', 'replace', 'remove'].includes(raw.op) || !closed(raw, raw.op === 'remove' ? ['op', 'path'] : ['op', 'path', 'value'], ['name']) || !text(raw.path) || !raw.path.startsWith('/') || /~(?![01])/.test(raw.path) || (raw.name !== undefined && !text(raw.name))) bad('invalid patch operation/pointer');
    const op = raw as JsonObject;
    if (String(op.path).split('/').slice(1).some(s => /^\d+$/.test(s) && s.length > 1 && s.startsWith('0') || s === '-' && op.op !== 'add')) bad('invalid array index or append');
  }
}
