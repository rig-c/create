import { mkdtempSync, rmSync, type Stats } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, sep } from 'node:path';
import { existsSync, lstatSync, readFileSync, realpathSync } from './check-reads.ts';
import { gitSpawnError, spawnGitSync } from './git-spawn.ts';
import { refuse } from './refusal.ts';
import { type ChangedStepPath } from './project-step-commit-subject.ts';

export const quote = (arg: string): string => "'" + arg.replaceAll("'", "'\\''") + "'";
export const pathsFrom = (stdout: string): string[] => stdout.split('\0').filter(Boolean);

function changedPathsFromStatus(stdout: string): ChangedStepPath[] {
  const fields = pathsFrom(stdout);
  const entries: ChangedStepPath[] = [];
  for (let i = 0; i + 1 < fields.length; i += 2) {
    entries.push({ status: fields[i]![0] ?? 'M', path: fields[i + 1]! });
  }
  return entries;
}

export type GitFailureCause = 'identity' | 'hook' | 'lock' | 'other';

export interface GitFailureInfo {
  readonly cause: GitFailureCause;
  readonly detail: string;
  readonly hookName?: string;
}

export class GitCommitError extends Error implements GitFailureInfo {
  readonly cause: GitFailureCause;
  readonly detail: string;
  readonly hookName?: string;

  constructor(info: GitFailureInfo) {
    super(info.detail);
    this.name = 'GitCommitError';
    this.cause = info.cause;
    this.detail = info.detail;
    if (info.hookName !== undefined) this.hookName = info.hookName;
  }
}

export function classifyGitFailure(rawDetail: string, hookFailure?: { name: string; code: number | null }): GitFailureInfo {
  const trimmed = rawDetail.trim();
  if (hookFailure) {
    const detail = !trimmed || trimmed === 'Git exited unsuccessfully'
      ? `Git hook '${hookFailure.name}' exited with status ${hookFailure.code ?? 'non-zero'}`
      : trimmed;
    return { cause: 'hook', detail, hookName: hookFailure.name };
  }
  const detail = trimmed || 'Git exited unsuccessfully';
  if (/index\.lock|\.lock['":\s].*file exists|another git process seems to be running|cannot lock ref\b|unable to create '[^']*\.lock'/i.test(detail)) {
    return { cause: 'lock', detail };
  }
  if (/\b(?:pre-commit|prepare-commit-msg|commit-msg|post-commit)\b.*hook|\bhook\b.*(?:failed|declined|ignored|rejected|exited)|cannot spawn .*hooks\//i.test(detail)) {
    return { cause: 'hook', detail };
  }
  if (/author identity unknown|committer identity unknown|unable to auto-detect email address|empty ident name|please tell me who you are/i.test(detail)) {
    return { cause: 'identity', detail };
  }
  return { cause: 'other', detail };
}

export function describeGitFailure(error: unknown): GitFailureInfo {
  if (error instanceof GitCommitError) return error;
  return classifyGitFailure(error instanceof Error ? error.message : String(error));
}

export function baselineCauseRemedy(cause: GitFailureCause, dir?: string): string {
  const target = dir === undefined ? 'history baseline' : `rig-create history baseline ${quote(dir)} --by <operator>`;
  switch (cause) {
    case 'lock':
      return `remove .git/index.lock (or the named .lock file) once no git process is running, then retry ${target}`;
    case 'hook':
      return `fix or bypass the failing Git hook in .git/hooks, then retry ${target}`;
    case 'identity':
      return `configure git user.name and user.email in this repository (or clear empty GIT_AUTHOR_*/GIT_COMMITTER_* variables), then retry ${target}`;
    case 'other':
      return dir === undefined
        ? 'correct the reported Git error and review the baseline files before retrying history baseline'
        : `correct the reported Git error and review the saved shared changes with ${target}`;
  }
}

export function writerCauseRemedy(cause: GitFailureCause): string {
  switch (cause) {
    case 'lock':
      return 'remove .git/index.lock (or the named .lock file) once no git process is running and retry';
    case 'hook':
      return 'fix or bypass the failing Git hook in .git/hooks and retry';
    case 'identity':
      return 'configure git user.name and user.email in this repository and retry';
    case 'other':
      return 'correct the reported Git error and retry';
  }
}

export function projectGit(dir: string, args: string[], input?: string, extraEnv?: Record<string, string>) {
  return spawnGitSync(args, {
    cwd: dir,
    encoding: 'utf8',
    optionalLocks: false,
    input,
    env: { ...process.env, LC_MESSAGES: 'C', ...extraEnv },
  });
}

export function gitFailure(result: ReturnType<typeof projectGit>): string {
  return gitSpawnError(result) || result.stderr?.trim() || result.stdout?.trim() || 'Git exited unsuccessfully';
}

export function gitRead(dir: string, args: string[], input?: string): string {
  const result = projectGit(dir, args, input);
  if (gitSpawnError(result) || result.status !== 0) throw new GitCommitError(classifyGitFailure(gitFailure(result)));
  return result.stdout;
}

function parseTraceHookFailure(tracePath: string): { name: string; code: number | null } | undefined {
  try {
    if (!existsSync(tracePath)) return;
    const hooks = new Map<number, string>();
    for (const line of readFileSync(tracePath, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      const event = JSON.parse(line) as { event?: unknown; child_id?: unknown; child_class?: unknown; hook_name?: unknown; code?: unknown };
      if (event.event === 'child_start' && event.child_class === 'hook' && typeof event.child_id === 'number' && typeof event.hook_name === 'string') {
        hooks.set(event.child_id, event.hook_name);
      } else if (event.event === 'child_exit' && typeof event.child_id === 'number' && hooks.has(event.child_id) && event.code !== 0) {
        return { name: hooks.get(event.child_id)!, code: typeof event.code === 'number' ? event.code : null };
      }
    }
  } catch { /* Fall back to stderr classification when trace output is unavailable. */ }
}

export function gitCommitOnly(dir: string, args: string[]): void {
  const traceDir = mkdtempSync(join(tmpdir(), 'rig-create-git-trace-'));
  const traceFile = join(traceDir, 'trace.jsonl');
  try {
    const result = projectGit(dir, args, undefined, { GIT_TRACE2_EVENT: traceFile });
    if (result.status !== 0) {
      throw new GitCommitError(classifyGitFailure(gitFailure(result), parseTraceHookFailure(traceFile)));
    }
  } finally {
    rmSync(traceDir, { recursive: true, force: true });
  }
}

export function hasProjectGit(dir: string): boolean {
  if (!existsSync(join(dir, 'project.json')) && !existsSync(join(dir, 'collection.json'))) return false;
  const canonical = realpathSync(dir);
  const repo = findProjectRepo(canonical);
  if (!repo) return false;
  const root = projectGit(dir, ['rev-parse', '--show-toplevel']);
  if (root.status !== 0) throw new Error(gitFailure(root));
  return realpathSync(root.stdout.replace(/\r?\n$/, '')) === repo;
}

export function projectPaths(paths: readonly string[]): string[] {
  const unique = [...new Set(paths)];
  if (unique.some(path => path.includes('\0') || (sep === '\\' && /\\|^[a-z]:/i.test(path))
    || path.split('/').some(part => !part || ['.', '..', '.git'].includes(part.toLowerCase())))) {
    throw new Error('expected literal project-relative paths');
  }
  return unique;
}

export function listPaths(dir: string, flags: string[], scopes: readonly string[]): string[] {
  return scopes.length ? pathsFrom(gitRead(dir, ['ls-files', ...flags, '-z', '--', ...scopes])) : [];
}

/** Expand literal file or tree scopes to tracked paths relative to the project. */
export function trackedProjectStepPaths(dir: string, paths: readonly string[]): string[] {
  try {
    if (!paths.length || !hasProjectGit(dir)) return [];
    const scope = projectPaths(paths);
    const tracked = listPaths(dir, ['--cached', '--deduplicate'], scope);
    const head = projectHead(dir);
    if (head) tracked.push(...pathsFrom(gitRead(dir, ['ls-tree', '-r', '--name-only', '-z', head, '--', ...scope])));
    return [...new Set(tracked)].sort();
  } catch (error) {
    return refuse('PROJECT_COMMIT_FAILED', `project.json: ${String(error)}; repair the project Git work tree and retry`);
  }
}

const diffFlags = ['--name-status', '--no-renames', '--no-ext-diff', '--ignore-submodules=none', '--relative', '-z'];

export function scopedDiff(dir: string, flags: string[], paths: readonly string[]): ChangedStepPath[] {
  return paths.length ? changedPathsFromStatus(gitRead(dir, ['diff', ...diffFlags, ...flags, '--', ...paths])) : [];
}

export function exactDiff(dir: string, flags: string[], paths: readonly string[]): ChangedStepPath[] {
  const scope = new Set(paths);
  return scopedDiff(dir, flags, paths).filter(({ path }) => scope.has(path));
}

export function worktreeEntry(dir: string, path: string): Stats | undefined {
  try { return lstatSync(join(dir, path), { throwIfNoEntry: false }); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOTDIR') return undefined;
    throw error;
  }
}

export function dirtyPaths(dir: string, paths: readonly string[], indexOnly: boolean): string[] {
  const staged = new Set(exactDiff(dir, ['--cached'], paths).map(entry => entry.path));
  if (indexOnly) return paths.filter(path => staged.has(path));
  const tracked = new Set(listPaths(dir, ['--cached'], paths));
  const changed = new Set(exactDiff(dir, [], paths).map(entry => entry.path));
  return paths.filter(path => staged.has(path) || changed.has(path) || (!tracked.has(path) && worktreeEntry(dir, path)));
}

export function projectStepDirtyPaths(dir: string, paths: readonly string[]): string[] {
  return readProjectDirtyPaths(dir, paths, false);
}

export function readProjectDirtyPaths(dir: string, paths: readonly string[], indexOnly: boolean): string[] {
  try {
    return hasProjectGit(dir) ? dirtyPaths(dir, projectPaths(paths), indexOnly) : [];
  } catch (error) {
    return refuse('PROJECT_COMMIT_FAILED', `project.json: ${String(error)}; repair the project Git work tree and retry`);
  }
}

export function projectHead(dir: string): string | undefined {
  const head = projectGit(dir, ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}']);
  if (head.status === 0) return head.stdout.trim();
  if (head.status !== 1) throw new Error(gitFailure(head));
}

export function readProjectHeadCommit(dir: string): string | null {
  try {
    return hasProjectGit(dir) ? (projectHead(dir) ?? null) : null;
  } catch {
    return null;
  }
}

export function exactChanges(dir: string, paths: readonly string[], staged: ChangedStepPath[] = []): ChangedStepPath[] {
  const scope = new Set(paths);
  const additions = listPaths(dir, ['--others', '--exclude-standard'], paths).filter(path => scope.has(path));
  const head = projectHead(dir);
  const changes = head ? exactDiff(dir, [head], paths) : staged;
  return [...changes, ...additions.map(path => ({ status: 'A', path }))];
}

export function findProjectRepo(dir: string): string | undefined {
  const collection = basename(dirname(dir)) === 'members' ? dirname(dirname(dir)) : undefined;
  return existsSync(join(dir, '.git')) ? dir
    : collection && existsSync(join(collection, 'collection.json')) && existsSync(join(collection, '.git')) ? collection : undefined;
}
