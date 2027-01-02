import { createHash, randomUUID } from 'node:crypto';
import { chmodSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { lstatSync, readFileSync } from './check-reads.ts';
import type { Finding } from './check-context.ts';
import { gitSpawnError, spawnGitSync } from './git-spawn.ts';
import { gitIdentityArgs } from './git-identity.ts';
import { type CurrentPublicationOutput } from './job-outbox.ts';
import { assertProjectWriterVersion } from './package-upgrades.ts';
import { CREATE_PACKAGE, runningCreateVersion } from './pins.ts';
import { refuse } from './refusal.ts';
import { BASELINE_PATHS, GITIGNORE_MIGRATION_LINE } from './writer-commit-paths.ts';
import { type Step, cleanToken, type ChangedStepPath, type SharedOriginals, type RecordCommitOptions, clampSubject, stepCommitSubject } from './project-step-commit-subject.ts';
import { quote, pathsFrom, describeGitFailure, baselineCauseRemedy, writerCauseRemedy, projectGit, gitRead, gitCommitOnly, hasProjectGit, projectPaths, listPaths, scopedDiff, exactDiff, worktreeEntry, dirtyPaths, readProjectDirtyPaths, projectHead, exactChanges, findProjectRepo } from './project-step-commit-git.ts';
import { baselineWorktreeFile, baselineBoundAssetHashes, assertBaselineNamespace } from './project-step-commit-baseline.ts';

export { BASELINE_PATHS, GITIGNORE_MIGRATION_LINE, OUTPUTS_IGNORE } from './writer-commit-paths.ts';
export { type StepBinding, type ChangedStepPath, type SharedOriginals, type RecordCommitOptions, stepCommitSubject } from './project-step-commit-subject.ts';
export { migrateProjectGitignore } from './project-step-commit-gitignore.ts';
export { type GitFailureCause, type GitFailureInfo, GitCommitError, classifyGitFailure, describeGitFailure, baselineCauseRemedy, trackedProjectStepPaths, projectStepDirtyPaths, readProjectHeadCommit } from './project-step-commit-git.ts';
export { baselineCommitMatches } from './project-step-commit-baseline.ts';

export function assertCleanProjectStep(
  dir: string,
  paths: readonly string[],
  indexOnly = false,
  caller?: 'packages upgrade',
): void {
  // The install upgrade has its own downgrade refusal for manifest changes.
  if (paths.includes('project.json') && caller !== 'packages upgrade') assertProjectWriterVersion(dir);
  const dirty = readProjectDirtyPaths(dir, paths, indexOnly);
  if (!dirty.length) return;
  const baseline = new Set<string>(BASELINE_PATHS);
  const remedy = dirty.every(path => baseline.has(path))
    ? caller === 'packages upgrade'
      ? `review and preserve the existing changes with npx -y ${CREATE_PACKAGE}@${runningCreateVersion()} history baseline ${quote(dir)} --by <operator>, then rerun packages upgrade`
      : `review and preserve the existing changes with rig-create history baseline ${quote(dir)} --by <operator> before retrying`
    : 'review and commit or set aside the existing changes before retrying';
  refuse('PROJECT_COMMIT_DIRTY', `${dirty.map(quote).join(', ')}: ${indexOnly ? 'the index' : 'the index or work tree'} has pending changes; ${remedy}`);
}

const NO_PROJECT_GIT = 'rig-create: WARN PROJECT_NOT_IN_GIT: project.json: the project and its collection have no Git work tree; saved the files without a commit';

function restoreSingleFile(full: string, bytes: Buffer | null): void {
  if (bytes === null) {
    rmSync(full, { force: true });
    return;
  }
  const temp = join(dirname(full), `.restore-${basename(full)}-${randomUUID()}.tmp`);
  try {
    const mode = lstatSync(full, { throwIfNoEntry: false })?.mode;
    writeFileSync(temp, bytes, { flag: 'wx', mode: 0o600 });
    if (mode !== undefined) chmodSync(temp, mode & 0o777);
    renameSync(temp, full);
  } finally {
    rmSync(temp, { force: true });
  }
}

export function restoreSharedOriginals(dir: string, originals: SharedOriginals): string[] {
  if (Buffer.isBuffer(originals)) {
    restoreSingleFile(join(dir, 'project.json'), originals);
    return ['project.json'];
  }
  const restored: string[] = [];
  for (const [path, bytes] of originals) {
    restoreSingleFile(join(dir, path), bytes);
    restored.push(path);
  }
  return restored;
}

function keptCommitWarning(dir: string, paths: readonly string[], keepReason: string, error: unknown): string {
  const info = describeGitFailure(error);
  const baseline = new Set<string>(BASELINE_PATHS);
  const action = paths.some(path => baseline.has(path))
    ? baselineCauseRemedy(info.cause, dir)
    : writerCauseRemedy(info.cause);
  return `rig-create: WARN PROJECT_COMMIT_FAILED: project.json (cause: ${info.cause}): ${info.detail}; kept the saved changes because ${keepReason} — ${action}`;
}

function commitChanges(
  dir: string, command: string, writer: string, subject: string, changed: readonly ChangedStepPath[], stale: readonly string[], operator?: string,
  boundHashes?: ReadonlyMap<string, string>, migratedGitignore = false,
): void {
  const paths = changed.map(entry => entry.path).sort();
  const assetPaths = paths.filter(path => boundHashes?.has(path));
  const gitHashes = assetPaths.length ? gitRead(dir, ['hash-object', '--', ...assetPaths]).trim().split('\n') : [];
  if (gitHashes.length !== assetPaths.length) throw new Error('git hash-object returned an unexpected entry count');
  const gitAssetHashes = new Map(assetPaths.map((path, i) => [path, gitHashes[i]!]));
  const changes = paths.map(path => {
    const full = join(dir, path);
    const entry = worktreeEntry(dir, path);
    if (entry && !entry.isFile()) throw new Error(`${quote(path)} is not a regular file`);
    const expected = boundHashes?.get(path);
    const bytes = expected === undefined ? (entry ? readFileSync(full) : undefined)
      : (baselineWorktreeFile(dir, path) ? readFileSync(full) : undefined);
    const digest = bytes && createHash('sha256').update(bytes).digest('hex');
    if (expected !== undefined) {
      if (!bytes || digest !== expected) throw new Error(`${quote(path)} changed after its baseline binding was verified`);
      const oid = gitAssetHashes.get(path);
      const rawOid = createHash(oid?.length === 64 ? 'sha256' : 'sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
      if (oid !== rawOid) throw new Error(`${quote(path)}: Git filters change the bound bytes`);
    }
    const hash = digest?.slice(0, 12) ?? 'removed';
    return `changed: ${path.startsWith('"') || /[\r\n]/.test(path) ? JSON.stringify(path) : path} ${hash}`;
  });
  const spec = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { name: string; version: string };
  const message = [subject, '', `writer: rig-create ${writer}`, `command: ${command}`,
    ...(operator === undefined ? [] : [`operator: ${operator}`]), ...changes,
    ...(migratedGitignore && paths.includes('.gitignore') ? [GITIGNORE_MIGRATION_LINE] : []),
    `stale: ${stale.join(', ') || 'none'}`,
    `create: ${spec.name} ${spec.version}`].join('\n');
  const scope = new Set(paths);
  const additions = listPaths(dir, ['--others', '--exclude-standard'], paths).filter(path => scope.has(path));
  if (additions.length) gitRead(dir, ['add', '--intent-to-add', '--', ...additions]);
  try {
    const identity = gitIdentityArgs(dir);
    gitCommitOnly(dir, [...identity.args, 'commit', '--only', '-m', message, '--', ...paths]);
  } catch (error) {
    if (additions.length) {
      try {
        const head = projectHead(dir);
        projectGit(dir, head ? ['reset', '-q', head, '--', ...additions] : ['rm', '--cached', '-q', '--', ...additions]);
      } catch { /* Preserve the original commit error. */ }
    }
    throw error;
  }
}

function requireUnstaged(dir: string, paths: readonly string[]): void {
  const staged = exactDiff(dir, ['--cached'], paths);
  if (staged.length) throw new Error(`${staged.map(entry => quote(entry.path)).join(', ')} has staged changes`);
}

/** Save one command's already-validated writes, rolling back shared paths if the commit fails. */
export function commitToolWrite(
  dir: string,
  command: string,
  paths: readonly string[],
  originals: SharedOriginals,
  subject: string,
): void {
  if (!paths.length) return;
  try {
    if (!hasProjectGit(dir)) return;
    const scope = projectPaths(paths);
    requireUnstaged(dir, scope);
    const changed = exactChanges(dir, scope);
    if (!changed.length) return;
    const cleaned = clampSubject(cleanToken(subject));
    if (command !== 'publish current' && (!cleaned.startsWith(`${command}: `) || cleaned.length <= command.length + 2)) {
      throw new Error(`expected commit subject prefixed with '${command}: '`);
    }
    commitChanges(dir, command, command, cleaned, changed, []);
  } catch (error) {
    const restored = restoreSharedOriginals(dir, originals);
    const info = describeGitFailure(error);
    refuse('PROJECT_COMMIT_FAILED', `project.json: ${info.detail}; restored ${restored.join(', ')} to pre-write bytes and left any other produced files untracked — ${writerCauseRemedy(info.cause)}`);
  }
}

/** Commit writes whose external side effects already happened, keeping the saved record for history baseline on failure. */
export function commitKeptToolWrite(
  dir: string,
  command: string,
  paths: readonly string[],
  keepReason: string,
  subject: string,
): string | undefined {
  if (!paths.length) return;
  try {
    if (!hasProjectGit(dir)) return;
    const scope = projectPaths(paths);
    requireUnstaged(dir, scope);
    const changed = exactChanges(dir, scope);
    if (!changed.length) return;
    const cleaned = clampSubject(cleanToken(subject));
    if (command !== 'publish current' && (!cleaned.startsWith(`${command}: `) || cleaned.length <= command.length + 2)) {
      throw new Error(`expected commit subject prefixed with '${command}: '`);
    }
    commitChanges(dir, command, command, cleaned, changed, []);
  } catch (error) {
    return keptCommitWarning(dir, paths, keepReason, error);
  }
}

/** Commit reviewed work-tree contents as a baseline. The caller holds the writer locks. */
export function commitProjectBaseline(dir: string, operator: string): string[] {
  assertProjectWriterVersion(dir);
  if (!hasProjectGit(dir)) refuse('PROJECT_NOT_IN_GIT', 'project.json: use a project or collection Git work tree to establish a baseline');
  const head = projectHead(dir);
  const boundHashes = baselineBoundAssetHashes(dir, head);
  const scope = [...BASELINE_PATHS, ...boundHashes.keys()];
  const staged = exactDiff(dir, ['--cached'], scope);
  const unstaged = new Set(exactDiff(dir, [], scope).map(entry => entry.path));
  const conflicts = staged.filter(({ path, status }) => unstaged.has(path) || status === 'U'
    || (status === 'D' && worktreeEntry(dir, path)));
  if (conflicts.length) {
    refuse('PROJECT_COMMIT_DIRTY', `${conflicts.map(entry => quote(entry.path)).join(', ')}: staged and work-tree contents differ; preserve both versions, then make the index agree with the reviewed work-tree choice before retrying history baseline`);
  }
  const changed = exactChanges(dir, scope, staged);
  const included = new Set(changed.map(entry => entry.path));
  const excluded = dirtyPaths(dir, scope, false).filter(path => !included.has(path));
  if (excluded.length) {
    refuse('PROJECT_COMMIT_DIRTY', `${excluded.map(quote).join(', ')}: Git cannot include these paths in the baseline; review their types and ignore rules before retrying history baseline`);
  }
  assertBaselineNamespace(dir, head, [...included]);
  if (changed.length) commitChanges(dir, 'history baseline', 'history baseline', 'history baseline: attribution unverified', changed, [], cleanToken(operator), boundHashes);
  return changed.map(entry => entry.path);
}

/** After a successful write, commit just its paths, rolling back tracked changes if the commit fails. */
export function commitProjectStep(
  dir: string, kind: Step, writer: string, path: string, trackedTree?: string, stale: string[] = [], options: RecordCommitOptions = {},
): string | undefined {
  try {
    if (!hasProjectGit(dir)) return NO_PROJECT_GIT;
    if (options.gitignoreError) throw new Error(options.gitignoreError);
    const written = [path, ...(options.migratedGitignore ? ['.gitignore'] : [])];
    const scopes = [...written, ...(trackedTree ? [trackedTree] : [])];
    const exact = trackedTree && options.exactPaths === undefined ? undefined : projectPaths([...written, ...(options.exactPaths ?? [])]);
    let changed: ChangedStepPath[];
    if (exact) {
      requireUnstaged(dir, exact);
      changed = exactChanges(dir, exact);
    } else {
      const bound = new Set([...written, ...(options.partsFiles ?? [])]);
      const additions = listPaths(dir, ['--others', '--exclude-standard'], scopes).filter(file => bound.has(file));
      changed = [...scopedDiff(dir, ['HEAD'], scopes), ...additions.map(file => ({ status: 'A', path: file }))];
    }
    if (!changed.length) return;
    const command = trackedTree ? `record ${kind}` : `${kind} write`;
    commitChanges(dir, command, cleanToken(writer), stepCommitSubject(kind, path, trackedTree, changed, options),
      changed, stale, undefined, options.boundHashes, options.migratedGitignore);
  } catch (error) {
    const restored = options.originals ? restoreSharedOriginals(dir, options.originals) : [];
    options.rollback?.();
    const info = describeGitFailure(error);
    const summary = restored.length > 0
      ? `restored ${restored.join(', ')} to pre-write bytes and left any other produced files untracked`
      : 'left newly produced files untracked';
    return refuse('PROJECT_COMMIT_FAILED', `${path}: ${info.detail}; ${summary} — ${writerCauseRemedy(info.cause)}`);
  }
}

/** Verify that `commit` in the project or collection Git repository holds `project.json` with `recordHash`. */
export function resolvePublishedRecordCommit(dir: string, recordHash: string, candidate?: string): string | undefined {
  if (!findProjectRepo(dir)) return undefined;
  let sha = candidate;
  if (!sha) {
    const rev = spawnGitSync(['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'], { cwd: dir, encoding: 'utf8' });
    const revErr = gitSpawnError(rev);
    if (revErr) throw new Error(revErr);
    if (rev.status !== 0 || typeof rev.stdout !== 'string') return undefined;
    sha = rev.stdout.trim();
  }
  if (!/^[a-f0-9]{40}$/.test(sha)) return undefined;
  const shown = spawnGitSync(['show', `${sha}:./project.json`], { cwd: dir });
  const showErr = gitSpawnError(shown);
  if (showErr) throw new Error(showErr);
  if (shown.status !== 0 || !Buffer.isBuffer(shown.stdout)) return undefined;
  return createHash('sha256').update(shown.stdout).digest('hex') === recordHash ? sha : undefined;
}

/** Bind an existing, exact input closure and commit only the generated manifest. */
export function commitCurrentPublication(
  dir: string,
  output: CurrentPublicationOutput,
  recordHash: string,
  closurePaths: readonly string[],
  mayCommitManifest = true,
): { commit?: string; warning?: Finding } {
  if (!findProjectRepo(dir)) {
    return {
      warning: {
        code: 'PROJECT_NOT_IN_GIT',
        path: 'project.json',
        message: 'project.json: the project and its collection have no Git work tree; published without a commit',
      },
    };
  }
  const git = (args: string[]) => spawnGitSync(args, { cwd: dir, encoding: 'utf8' });
  const failed = (why: string): { warning: Finding } => ({
    warning: {
      code: 'PROJECT_COMMIT_FAILED',
      path: 'project.json',
      message: `project.json: ${why.trim() || 'Git exited unsuccessfully'}; commit or restore the exact publication inputs and rerun job open --current ${output}`,
    },
  });
  const manifest = 'review-live.json';
  const parents = [...new Set(closurePaths.filter(path => path !== manifest && path !== 'project.json'))];
  let parent: string | undefined;
  try {
    parent = resolvePublishedRecordCommit(dir, recordHash);
  } catch (error) {
    return failed(error instanceof Error ? error.message : String(error));
  }
  if (!parent) return failed('HEAD does not hold the frozen publication record; review pending shared edits with rig-create history baseline --by <operator>');
  if (!mayCommitManifest) return failed(`${manifest} already had pending edits before publication`);
  if (parents.length > 0) {
    const visible = git(['ls-files', '--cached', '--others', '--exclude-standard', '-z', '--', ...parents]);
    const visibleErr = gitSpawnError(visible);
    if (visibleErr || visible.status !== 0) return failed(visibleErr || visible.stderr);
    const tree = git(['ls-tree', '-r', '-z', parent, '--', ...parents]);
    const treeErr = gitSpawnError(tree);
    if (treeErr || tree.status !== 0) return failed(treeErr || tree.stderr);
    const blobs = new Map(pathsFrom(tree.stdout).flatMap(entry => {
      const match = /^100(?:644|755) blob ([a-f0-9]+)\t([\s\S]+)$/.exec(entry);
      return match ? [[match[2]!, match[1]!] as const] : [];
    }));
    for (const path of new Set([...pathsFrom(visible.stdout), ...blobs.keys()])) {
      try {
        const oid = blobs.get(path);
        const full = join(dir, path);
        if (!lstatSync(full).isFile()) throw new Error('nonregular publication input');
        const bytes = readFileSync(full);
        const hash = oid && createHash(oid.length === 64 ? 'sha256' : 'sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
        if (oid && hash === oid) continue;
      } catch { /* Report unavailable input as a missing Git binding. */ }
      return failed(`${path} differs from the publication input at HEAD`);
    }
  }
  const warning = commitKeptToolWrite(
    dir,
    'publish current',
    [manifest],
    'the current Review publication proceeds without a commit',
    `publish: current ${output} ${recordHash.slice(0, 12)}`,
  );
  if (warning) return failed(warning);
  let commit: string | undefined;
  try {
    commit = resolvePublishedRecordCommit(dir, recordHash);
  } catch (error) {
    return failed(error instanceof Error ? error.message : String(error));
  }
  return commit ? { commit } : failed('the publication record changed while saving the manifest');
}
