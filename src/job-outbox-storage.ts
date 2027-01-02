import { createHash, randomUUID } from 'node:crypto';
import { closeSync, fsyncSync, mkdirSync, openSync, renameSync, rmdirSync, rmSync, writeFileSync } from 'node:fs';
import { existsSync, JOB_PRIVATE_DIRECTORY, lstatSync, readFileSync, readdirSync, realpathSync } from './check-reads.ts';
import { basename, dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { isDeepStrictEqual } from 'node:util';
import type { Finding } from './finding.ts';
import { gitSpawnError, spawnGitSync } from './git-spawn.ts';
import { type JobReviewerBinding, type JobSubject, type RecordSubject, type RecordResult } from '@rig-c/review/job-host';
import { checkNoDuplicateKeys } from './packages-upgrade-json.ts';
import { refuse } from './refusal.ts';

export type PublicationSubject = JobSubject | RecordSubject;
export const CURRENT_PUBLICATION_OUTPUTS = ['parts', 'rig', 'direction'] as const;
export type CurrentPublicationOutput = (typeof CURRENT_PUBLICATION_OUTPUTS)[number];
export interface CurrentPublicationSelector {
  readonly kind: 'current';
  readonly output: CurrentPublicationOutput;
  readonly record: string;
}
export type NumberedPublicationSelector =
  | { readonly kind: 'rig'; readonly version: number }
  | { readonly kind: 'post'; readonly version: number; readonly rigVersion: number };
export type CreateJobSelector =
  | { readonly kind: 'draft'; readonly id: string }
  | NumberedPublicationSelector
  | CurrentPublicationSelector;
export interface PackagePublicationResult {
  readonly path: string;
  readonly selector?: CreateJobSelector;
}

export const JOB_BINDING_FILE = '.rig-create-review-binding.json';
export const JOB_OUTBOX_DIRECTORY = JOB_PRIVATE_DIRECTORY;
const PRIVATE_TEMP_ROOT = realpathSync(tmpdir());
export const jobHash = (bytes: string | Uint8Array): string => createHash('sha256').update(bytes).digest('hex');

export interface JobIdentity {
  publicationMode?: 'record-and-package';
  root: string;
  stateDir: string;
  fingerprint: string;
  reviewer: JobReviewerBinding;
  readerId: string;
  bindingId: string;
  partsEnumeratorId: string;
  apiSchema: string;
  actSchema: string;
  enumeratorVersion: string;
}

export interface WriterBinding {
  schema: 'rig-create/job-binding@1';
  identity: JobIdentity;
  jobId: string;
  origin: string;
  fetchCapability: string;
  listenerIncarnation: string;
  /** First installation time for this job, absent on legacy bindings. */
  createdAt?: string;
}

export type PublicationResult = PackagePublicationResult | (RecordResult & { readonly selector?: never; readonly path?: never });
export const isRecordResult = (result: PublicationResult): result is RecordResult & { readonly selector?: never; readonly path?: never } => 'kind' in result && (result.kind === 'option-set' || result.kind === 'plan');

export interface PendingPublication {
  schema: 'rig-create/job-pending@1';
  root: string;
  id: string;
  jobId: string;
  origin: string;
  identity: JobIdentity;
  recordHash: string;
  versionHash?: string;
  previousVersionHash?: string;
  commit?: string;
  result: PublicationResult;
  failure: { code: string; message: string } | null;
  generation?: number;
  /** Current publications with a stored generation and no flag use the legacy request key. */
  generationKeyed?: true;
  phase?: 'intent' | 'pending';
}

/** Directory installation is atomic. Stale cleanup removes only the dead
 * owner's unique token and cannot remove a replacement owner's nonempty lock.
 */
export function acquireJobLock(root: string, required = true): (() => void) | null {
  const release = tryJobDirectoryLock(join(root, '.rig-create-job-write.lock'));
  if (!release && required) refuse('JOB_WRITE_BUSY', 'project.json: a bound writer holds its publication freeze; wait before retrying');
  return release;
}

function removeEmptyJobLock(lock: string): void {
  // After token removal, a contender may replace the empty directory or already release it.
  try { rmdirSync(lock); }
  catch (error) {
    if (!['ENOENT', 'ENOTEMPTY', 'EEXIST'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
  }
}

export function tryJobDirectoryLock(lock: string): (() => void) | null {
  const token = `${process.pid}-${randomUUID()}`;
  const candidate = `${lock}.${token}`;
  mkdirSync(candidate, { mode: 0o700 });
  writeFileSync(join(candidate, token), '', { flag: 'wx', mode: 0o600 });
  const install = (): boolean => {
    try { renameSync(candidate, lock); return true; }
    catch (error) {
      if (!['EEXIST', 'ENOTEMPTY', 'ENOTDIR', 'EISDIR'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
      return false;
    }
  };
  try {
    if (!install()) {
      let owners: string[] = [];
      try { if (lstatSync(lock).isDirectory()) owners = readdirSync(lock); }
      catch (error) {
        // The owner can remove the directory after the busy rename. Retry installation below.
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
      const owner = owners.length === 1 && /^\d+-[a-f0-9-]{36}$/.test(owners[0]) ? owners[0] : null;
      let dead = false;
      if (owner) {
        try { process.kill(Number(owner.split('-')[0]), 0); }
        catch (error) { dead = (error as NodeJS.ErrnoException).code === 'ESRCH'; }
      }
      if (owner && dead) {
        rmSync(join(lock, owner), { force: true });
        removeEmptyJobLock(lock);
      }
      if (!install()) return null;
    }
    let released = false;
    return () => {
      if (released) return;
      released = true;
      rmSync(join(lock, token), { force: true });
      removeEmptyJobLock(lock);
    };
  } finally { rmSync(candidate, { recursive: true, force: true }); }
}

/** Fixed independently of the binding, so close cannot hide an outstanding HOLE. */
export function jobPrivateRoot(root: string): string {
  return join(realpathSync(root), JOB_OUTBOX_DIRECTORY);
}

/** Review's managed host must remain outside the producer root. */
export function jobHostStateRoot(root: string): string {
  return join(PRIVATE_TEMP_ROOT, `rig-create-review-${process.getuid?.() ?? 'user'}`, jobHash(realpathSync(root)));
}

/** Existing repositories use their local exclude so opening a job does not
 * dirty a tracked ignore file. New projects already carry these root patterns.
 */
export function ensureJobPrivateIgnores(root: string): Finding | undefined {
  const names = [JOB_BINDING_FILE, JOB_OUTBOX_DIRECTORY];
  const git = (...args: string[]) => spawnGitSync(args, {
    cwd: root, encoding: 'utf8', literalPathspecs: false, env: { ...process.env, LC_ALL: 'C' },
  });
  const failed = (result: ReturnType<typeof git>): Finding => ({
    code: 'PROJECT_COMMIT_FAILED',
    path: 'project.json',
    message: `project.json: cannot verify the Git excludes for the private job files (${gitSpawnError(result) || result.stderr?.trim() || 'Git exited unsuccessfully'}); repair the project Git work tree`,
  });
  const gitPath = git('rev-parse', '--git-path', 'info/exclude');
  if (gitSpawnError(gitPath) || (gitPath.status !== 0 && !/^fatal: not a git repository\b/m.test(gitPath.stderr))) return failed(gitPath);
  const hasGit = gitPath.status === 0;
  const ignored = (name: string) => git('check-ignore', '--quiet', '--no-index', '--',
    name === JOB_OUTBOX_DIRECTORY ? `${name}/receipt.json` : name);
  const missing: string[] = [];
  for (const name of names) {
    if (!hasGit) { missing.push(name); continue; }
    const tracked = git('ls-files', '--error-unmatch', '--', name);
    if (tracked.status === 0) refuse('JOB_BINDING_INVALID', `project.json: private ${name} is tracked; remove it from version control before opening the job`);
    if (tracked.status !== 1) return failed(tracked);
    const result = ignored(name);
    if (result.status === 1) missing.push(name);
    else if (result.status !== 0) return failed(result);
  }
  if (!missing.length) return;
  const prefix = hasGit ? git('rev-parse', '--show-prefix') : undefined;
  if (prefix && prefix.status !== 0) return failed(prefix);
  const path = hasGit ? resolve(root, gitPath.stdout.trim()) : join(root, '.gitignore');
  try {
    const info = lstatSync(path);
    if (!info.isFile() || info.isSymbolicLink()) refuse('JOB_BINDING_INVALID', 'project.json: private ignore destination must be a regular file; restore it before opening the job');
  } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  const before = existsSync(path) ? readFileSync(path, 'utf8') : '';
  const patterns = missing.map(name => `/${prefix?.stdout.trimEnd() ?? ''}${name}${name === JOB_OUTBOX_DIRECTORY ? '/' : ''}`);
  const additions = hasGit ? patterns : patterns.filter(pattern => !before.split(/\r?\n/).includes(pattern));
  if (additions.length) writeFileSync(path, `${before}${before && !before.endsWith('\n') ? '\n' : ''}${additions.join('\n')}\n`);
  if (hasGit) for (const name of names) {
    const result = ignored(name);
    if (result.status === 1) refuse('JOB_BINDING_INVALID', 'project.json: private binding/outbox are not effectively ignored; remove conflicting unignore rules before opening the job');
    if (result.status !== 0) return failed(result);
  }
}

export function privateDirectory(path: string): void {
  const entry = lstatSync(path, { throwIfNoEntry: false });
  if (entry) {
    assertPrivateDirectory(path);
    return;
  }
  const parent = dirname(path);
  if (parent !== PRIVATE_TEMP_ROOT && basename(path) !== JOB_OUTBOX_DIRECTORY) privateDirectory(parent);
  mkdirSync(path, { mode: 0o700 });
  syncDirectory(parent);
}

export function assertPrivateDirectory(path: string): void {
  const info = lstatSync(path);
  if (!info.isDirectory() || info.isSymbolicLink() || realpathSync(path) !== path || (info.mode & 0o077)
    || process.getuid && info.uid !== process.getuid()) {
    refuse('JOB_PRIVATE_STORAGE_INVALID', 'project.json: private publication storage is unsafe; restore its owner-only real directory');
  }
}

export function assertPrivateFile(path: string): void {
  const info = lstatSync(path);
  if (!info.isFile() || info.isSymbolicLink() || (info.mode & 0o077) || realpathSync(path) !== path
    || process.getuid && info.uid !== process.getuid()) {
    refuse('JOB_PRIVATE_STORAGE_INVALID', 'project.json: private publication file is unsafe; restore its owner-only regular file');
  }
}

export function privateJson(path: string): unknown {
  assertPrivateFile(path);
  const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(readFileSync(path));
  const value: unknown = JSON.parse(text);
  checkNoDuplicateKeys(text);
  return value;
}

export function syncDirectory(path: string): void {
  const fd = openSync(path, 'r');
  try { fsyncSync(fd); } finally { closeSync(fd); }
}

export function writePrivateJson(path: string, value: unknown, projectSibling = false): void {
  if (!projectSibling) privateDirectory(dirname(path));
  try { privateJson(path); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  const temporary = `${path}.${randomUUID()}.tmp`;
  const fd = openSync(temporary, 'wx', 0o600);
  try {
    writeFileSync(fd, `${JSON.stringify(value)}\n`);
    fsyncSync(fd);
    renameSync(temporary, path);
    syncDirectory(dirname(path));
  } finally {
    closeSync(fd);
    rmSync(temporary, { force: true });
  }
}

export function readWriterBinding(root: string): WriterBinding | null {
  const path = join(realpathSync(root), JOB_BINDING_FILE);
  let value: WriterBinding;
  try { value = privateJson(path) as WriterBinding; }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    if ((error as NodeJS.ErrnoException).code === 'JOB_PRIVATE_STORAGE_INVALID') throw error;
    refuse('JOB_BINDING_INVALID', 'project.json: malformed private live-job binding; reopen the job through rig-create job open');
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || value.schema !== 'rig-create/job-binding@1'
    || !value.identity || typeof value.identity !== 'object' || Array.isArray(value.identity)
    || typeof value.jobId !== 'string' || !value.jobId.trim()
    || typeof value.origin !== 'string' || !value.origin.trim()
    || typeof value.fetchCapability !== 'string' || !value.fetchCapability.trim()
    || value.listenerIncarnation !== undefined && typeof value.listenerIncarnation !== 'string') {
    refuse('JOB_BINDING_INVALID', 'project.json: malformed private live-job binding; reopen the job through rig-create job open');
  }
  return value;
}

export function refuseJobIdentityMismatch(field: string, expected: unknown, actual: unknown): never {
  const retirement = ['enumeratorVersion', 'partsEnumeratorVersion', 'partsEnumeratorId', 'readerId', 'bindingId'].includes(field)
    ? ' For an intended pin or hook bump, follow job retirement (docs/JOB-RETIREMENT.md): run rig-create job close <project>, then reopen at the new configuration.'
    : '';
  refuse('JOB_HOST_REUSE_MISMATCH', `project.json: ${field} expected=${JSON.stringify(expected)} found=${JSON.stringify(actual)}; if the change was unintended, restore the bound host configuration, then run rig-create job reconcile.${retirement}`);
}

export function assertJobIdentity(expected: JobIdentity, found: JobIdentity): void {
  const fields = new Set([...Object.keys(expected), ...Object.keys(found)]) as Set<keyof JobIdentity>;
  for (const field of fields) {
    if (!isDeepStrictEqual(expected[field], found[field])) {
      refuseJobIdentityMismatch(field, expected[field], found[field]);
    }
  }
}
