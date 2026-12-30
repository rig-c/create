import { createHash } from 'node:crypto';
import { lstatSync, readdirSync, readFileSync } from './check-reads.ts';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { sourceSha256, type FileBinding } from './parts-verdict.ts';
import type { Json, JsonObject } from './templates.ts';

export const isObject = (v: Json | undefined): v is JsonObject => v !== null && typeof v === 'object' && !Array.isArray(v);

interface RunFinding { code: string; path: string; message: string }
interface RunContext { dir: string; refusals: RunFinding[]; warnings: RunFinding[] }

export const nonempty = (v: Json | undefined): v is string => typeof v === 'string' && v.trim() !== '';
export const hex = (v: Json | undefined): v is string => typeof v === 'string' && /^[a-f0-9]{64}$/i.test(v);
export const hash = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');
export const memberPath = (v: Json | undefined): v is string =>
  nonempty(v) && !isAbsolute(v) && !v.includes('\\') && v.split('/').every((part) => part !== '' && part !== '.' && part !== '..');
export const joinMember = (folder: string, member: string): string => `${folder.replace(/\/+$/, '')}/${member}`;

export class RunMemberUnreadable extends Error {
  readonly rel: string;
  readonly memberPath: string;
  constructor(folder: string, rel: string) {
    const full = joinMember(folder, rel);
    super(full);
    this.rel = rel;
    this.memberPath = full;
  }
}

export function inside(dir: string, path: string): boolean {
  const rel = relative(dir, resolve(dir, path));
  return !isAbsolute(path) && rel !== '' && rel !== 'project.json' && rel !== '..' && !rel.startsWith(`..${sep}`);
}

/** Whether a project-relative path names the folder itself or anything under it. */
export function underFolder(dir: string, folder: string, path: string): boolean {
  const rel = relative(resolve(dir, folder), resolve(dir, path));
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

export function readHash(dir: string, path: string): string {
  return hash(readFileSync(resolve(dir, path)));
}

export function hashRunFolder(dir: string, folder: string, readLayersManifest?: (bytes: Buffer) => void): { members: FileBinding[]; sha256: string } {
  const root = resolve(dir, folder);
  if (!lstatSync(root).isDirectory()) throw new Error(`${folder} is not a directory`);
  const members: FileBinding[] = [];
  const walk = (prefix: string): void => {
    const current = prefix ? resolve(root, prefix) : root;
    let names: string[];
    try { names = readdirSync(current).sort(); }
    catch (error) {
      if (prefix) throw new RunMemberUnreadable(folder, prefix);
      throw error;
    }
    for (const name of names) {
      const rel = prefix ? `${prefix}/${name}` : name;
      const target = resolve(root, rel);
      let info;
      try { info = lstatSync(target); }
      catch { throw new RunMemberUnreadable(folder, rel); }
      if (info.isDirectory()) walk(rel);
      else if (info.isFile()) {
        try {
          const bytes = readFileSync(target);
          members.push({ path: rel, sha256: hash(bytes) });
          if (rel === 'layers.json') readLayersManifest?.(bytes);
        }
        catch { throw new RunMemberUnreadable(folder, rel); }
      } else {
        throw new RunMemberUnreadable(folder, rel);
      }
    }
  };
  walk('');
  members.sort((a, b) => Buffer.compare(Buffer.from(a.path, 'utf8'), Buffer.from(b.path, 'utf8')));
  return { members, sha256: sourceSha256(members) };
}

type CheckedFile = { record: JsonObject; at: string; optional: boolean };

export const DERIVED_LAYERS_SOURCE_MISMATCH = 'DERIVED_LAYERS_SOURCE_MISMATCH';
export const DERIVED_RUN_MISSING_LAYERS = 'DERIVED_RUN_MISSING_LAYERS';
/** Return the optional prepared result's bytes only when its hash matches. */
export function verifySourceFiles(ctx: RunContext, files: CheckedFile[], entry: JsonObject): Buffer | undefined {
  let result: Buffer | undefined;
  for (const { record, at, optional } of files) {
    const name = record.path as string;
    let bytes: Buffer;
    try { bytes = readFileSync(resolve(ctx.dir, name)); } catch (error) {
      if (optional && error instanceof Error && 'code' in error && error.code === 'ENOENT') {
        ctx.warnings.push({ code: 'DERIVED_RESULT_MISSING', path: `${at}.path`, message: `${at}: '${name}' is absent; regenerate with the recorded operation: ${entry.operation as string}` });
        continue;
      }
      ctx.refusals.push({ code: 'DERIVED_FILE_UNREADABLE', path: `${at}.path`, message: `${at}: cannot read '${name}'; restore the recorded file` });
      continue;
    }
    if (hash(bytes) !== (record.sha256 as string).toLowerCase()) ctx.refusals.push({ code: 'DERIVED_FILE_CHANGED', path: `${at}.sha256`, message: `${at}: '${name}' no longer matches its recorded sha256` });
    else if (optional) result = bytes;
  }
  return result;
}

export function checkRunEntry(ctx: RunContext, entry: JsonObject, path: string, sourceFiles: CheckedFile[]): void {
  const rawMembers = entry.members;
  if (
    sourceFiles.length === 0
    || (entry.operation !== undefined && !nonempty(entry.operation))
    || !nonempty(entry.path)
    || !inside(ctx.dir, entry.path)
    || !hex(entry.sha256)
    || sourceFiles.some(({ record }) => !nonempty(record.path) || !inside(ctx.dir, record.path) || !hex(record.sha256))
    || sourceFiles.some(({ record }) => typeof record.path === 'string' && underFolder(ctx.dir, entry.path as string, record.path))
    || !Array.isArray(rawMembers)
    || !rawMembers.every((m): m is JsonObject => isObject(m) && memberPath(m.path) && hex(m.sha256))
  ) {
    ctx.refusals.push({ code: 'DERIVED_MALFORMED', path, message: `${path}: run needs source or sources { path, sha256 }, sorted members [{ path, sha256 }], and run folder path and sha256; paths are distinct project-relative paths other than project.json` });
    return;
  }
  const members = rawMembers.map((m) => ({ path: m.path as string, sha256: (m.sha256 as string).toLowerCase() }));
  if (!members.every((m, idx) => idx === 0 || Buffer.compare(Buffer.from(members[idx - 1]!.path, 'utf8'), Buffer.from(m.path, 'utf8')) < 0)) {
    ctx.refusals.push({ code: 'DERIVED_MALFORMED', path, message: `${path}: run members must be sorted by unique path` });
    return;
  }
  if (!members.some((m) => m.path === 'layers.json')) {
    ctx.refusals.push({ code: DERIVED_RUN_MISSING_LAYERS, path, message: `${path}: run folder '${entry.path}' must contain 'layers.json'` });
    return;
  }
  verifySourceFiles(ctx, sourceFiles, entry);
  const folder = entry.path;
  let actualRun: { members: FileBinding[]; sha256: string };
  try {
    actualRun = hashRunFolder(ctx.dir, folder);
  } catch (error) {
    if (error instanceof RunMemberUnreadable) {
      const idx = members.findIndex((m) => m.path === error.rel);
      const at = idx >= 0 ? `${path}.members[${idx}]` : path;
      ctx.refusals.push({ code: 'DERIVED_FILE_UNREADABLE', path: `${at}.path`, message: `${at}: cannot read '${error.memberPath}'; restore the recorded file` });
      return;
    }
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      if (sourceSha256(members) !== entry.sha256.toLowerCase()) {
        ctx.refusals.push({ code: 'DERIVED_MALFORMED', path, message: `${path}: run sha256 does not match the digest of its recorded members` });
        return;
      }
      const regen = nonempty(entry.operation) ? `regenerate with the recorded operation: ${entry.operation}` : 'regenerate the recorded run';
      ctx.warnings.push({ code: 'DERIVED_RESULT_MISSING', path: `${path}.path`, message: `${path}: '${folder}' is absent; ${regen}` });
      return;
    }
    ctx.refusals.push({ code: 'DERIVED_FILE_UNREADABLE', path: `${path}.path`, message: `${path}: cannot read '${folder}'; restore the recorded run folder` });
    return;
  }
  const actualByPath = new Map(actualRun.members.map((m) => [m.path, m.sha256]));
  const recordedPaths = new Set(members.map((m) => m.path));
  let memberMismatch = false;
  members.forEach((m, idx) => {
    const at = `${path}.members[${idx}]`;
    const name = joinMember(folder, m.path);
    const actualSha = actualByPath.get(m.path);
    if (actualSha === undefined) {
      memberMismatch = true;
      ctx.refusals.push({ code: 'DERIVED_FILE_UNREADABLE', path: `${at}.path`, message: `${at}: cannot read '${name}'; restore the recorded file` });
    } else if (actualSha !== m.sha256) {
      memberMismatch = true;
      ctx.refusals.push({ code: 'DERIVED_FILE_CHANGED', path: `${at}.sha256`, message: `${at}: '${name}' no longer matches its recorded sha256` });
    }
  });
  for (const actualMember of actualRun.members) {
    if (!recordedPaths.has(actualMember.path)) {
      memberMismatch = true;
      const name = joinMember(folder, actualMember.path);
      ctx.refusals.push({ code: 'DERIVED_FILE_CHANGED', path: `${path}.sha256`, message: `${path}: '${name}' no longer matches its recorded sha256` });
    }
  }
  if (!memberMismatch && actualRun.sha256 !== entry.sha256.toLowerCase()) {
    ctx.refusals.push({ code: 'DERIVED_FILE_CHANGED', path: `${path}.sha256`, message: `${path}: '${folder}' no longer matches its recorded sha256` });
  }
}
