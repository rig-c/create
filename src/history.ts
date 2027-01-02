import type { SpawnSyncReturns } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { gitSpawnError, spawnGitSync } from './git-spawn.ts';
import { LEGACY_PUBLISH, stepScope } from './history-step-inference.ts';
import type { CommandResult } from './command-result.ts';
import { acquireJobLock, tryJobDirectoryLock } from './job-outbox.ts';
import { baselineCauseRemedy, baselineCommitMatches, commitProjectBaseline, describeGitFailure } from './project-step-commit.ts';
import { findProjectRepo } from './project-step-commit-git.ts';
import { formatRefusal, Refusal, refuse, USAGE_EXIT } from './refusal.ts';

const USAGE = 'history [<dir>] [--json]';
const BASELINE_USAGE = 'history baseline [<dir>] --by <operator> [--json]';
const quote = (arg: string): string => "'" + arg.replaceAll("'", "'\\''") + "'";

type Entry = {
  sha: string; short_sha: string; at: string; subject: string; back: string | null;
  command?: string; attribution?: 'unverified'; operator?: string; files?: string[];
};

function git(dir: string, ...args: string[]) {
  return spawnGitSync(args, { cwd: dir, encoding: 'utf8' });
}

function gitOutput<T extends string | Buffer>(result: SpawnSyncReturns<T>, dir: string): T {
  const spawnErr = gitSpawnError(result);
  if (spawnErr || result.status !== 0) {
    const why = spawnErr || result.stderr?.toString().trim();
    refuse('HISTORY_READ_FAILED', `${join(dir, 'project.json')}: ${why || 'Git could not read the history'}. Repair or fetch the project Git history and retry history.`);
  }
  return result.stdout;
}

function changedPaths(repo: string, dir: string, sha: string): string[] {
  const result = spawnGitSync(['diff-tree', '--root', '--no-commit-id', '--name-only', '--no-renames',
    '--ignore-submodules=none', '-r', '-z', sha], { cwd: repo });
  const bytes = gitOutput(result, dir);
  // A replacement character must not turn a different Git filename into a declared path.
  try { return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes).split('\0').filter(Boolean); }
  catch { return []; }
}

function readHistory(dir: string, repo: string, head: string): Entry[] {
  const prefix = dir === repo ? '' : relative(repo, dir).split(sep).join('/') + '/';
  const fields = gitOutput(git(dir, 'log', '--full-history', '--no-merges', '--no-follow', '--no-notes', '--no-show-signature',
    '--no-decorate', '--no-color', '--encoding=UTF-8', '--abbrev=8', '-z', '--format=%H%x00%h%x00%cI%x00%P%x00%B',
    '--grep=^writer: rig-create ', '--grep=^publish: current ', head, '--', '.'), dir).split('\0');
  const entries: Entry[] = [];
  for (let i = 0; i + 4 < fields.length; i += 5) {
    const [sha, short_sha, time, parent, message] = fields.slice(i, i + 5) as [string, string, string, string, string];
    const subject = message.split('\n', 1)[0]!;
    const scope = stepScope(message);
    const legacyPublish = !scope && LEGACY_PUBLISH.test(message.trimEnd());
    if (!scope && !legacyPublish) continue;
    // The log limits candidate commits to this project. Check the whole commit for sibling changes.
    // Older messages could list unchanged files. New ones list the changed paths exactly.
    const changed = changedPaths(repo, dir, sha);
    if (!changed.length || !changed.every(path => path.startsWith(prefix) && (!scope || scope.paths.has(path.slice(prefix.length))))) continue;
    if (scope?.command && changed.length !== scope.paths.size) continue;
    if (scope?.baselineAssets?.size) {
      try {
        if (!baselineCommitMatches(dir, sha, parent || undefined, scope.baselineAssets)) continue;
      } catch (error) {
        refuse('HISTORY_READ_FAILED', `project.json: ${String(error)}. Repair or fetch the project Git history and retry history.`);
      }
    }
    const at = new Date(time).toISOString().replace('.000Z', 'Z');
    const present = new Set(gitOutput(git(dir, 'ls-tree', '-z', sha, '--', 'specs', 'outputs/parts'), dir)
      .split('\0').flatMap(entry => /^040000 tree [a-f0-9]+\t(specs|outputs\/parts)$/.exec(entry)?.[1] ?? []));
    const back = present.has('specs') && present.has('outputs/parts')
      ? `git -C ${quote(dir)} checkout ${short_sha} -- specs outputs/parts && rig-create next ${quote(dir)}`
      : null;
    entries.push({ sha, short_sha, at, subject, back,
      ...(scope?.command ? { command: scope.command } : {}),
      ...(legacyPublish || scope?.operator ? { attribution: 'unverified' as const } : {}),
      ...(scope?.operator ? { operator: scope.operator, files: changed.map(path => path.slice(prefix.length)) } : {}),
    });
  }
  return entries.sort((a, b) => b.at.localeCompare(a.at));
}

function historyBaseline(args: string[]): CommandResult {
  let json = false;
  const filtered: string[] = [];
  for (const arg of args) {
    if (arg === '--json') {
      if (json) refuse('HISTORY_USAGE', `history baseline: use rig-create ${BASELINE_USAGE}`, USAGE_EXIT);
      json = true;
    } else {
      filtered.push(arg);
    }
  }
  const [first, second, third, ...extra] = filtered;
  const target = first === '--by' ? third : first;
  const flag = first === '--by' ? first : second;
  const operator = first === '--by' ? second : third;
  if (target?.startsWith('-') || flag !== '--by' || !operator?.trim() || operator.startsWith('-') || extra.length) {
    refuse('HISTORY_USAGE', `history baseline: use rig-create ${BASELINE_USAGE}`, USAGE_EXIT);
  }
  const cleanOperator = operator.replace(/[\r\n\t\0]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!cleanOperator) refuse('HISTORY_USAGE', `history baseline: use rig-create ${BASELINE_USAGE}`, USAGE_EXIT);
  const requested = resolve(target ?? process.cwd());
  if (!['project.json', 'collection.json'].some(path => existsSync(join(requested, path)))) {
    refuse('PROJECT_JSON_MISSING', `${requested}: name a project or collection to establish a baseline`);
  }
  const dir = realpathSync(requested);
  let releaseRecord: (() => void) | null = null;
  let releaseJob: (() => void) | null = null;
  let releasePlan: (() => void) | null = null;
  try {
    releaseRecord = tryJobDirectoryLock(join(dir, 'project.json.record.lock'));
    if (!releaseRecord) refuse('RECORD_BUSY', 'project.json: finish the active record writer before retrying history baseline');
    releaseJob = acquireJobLock(dir);
    releasePlan = tryJobDirectoryLock(join(dir, '.plan.lock'));
    if (!releasePlan) refuse('PLAN_WRITE_CONFLICT', 'project.json: finish the active plan writer before retrying history baseline');
    const paths = commitProjectBaseline(dir, cleanOperator);
    return {
      stdout: json
        ? JSON.stringify({
          ok: true,
          committed: paths.length > 0,
          attribution: 'unverified',
          operator: cleanOperator,
          files: paths,
        }, null, 2)
        : (paths.length ? `history baseline: attribution unverified (${paths.join(', ')})` : 'history baseline: baseline paths are clean'),
      exit: 0,
    };
  } catch (error) {
    if (error instanceof Refusal) throw error;
    const { cause, detail } = describeGitFailure(error);
    const remedy = baselineCauseRemedy(cause);
    const message = `project.json (cause: ${cause}): ${detail}\nremedy: ${remedy}`;
    if (json) {
      return {
        stdout: JSON.stringify({
          ok: false,
          code: 'HISTORY_BASELINE_FAILED',
          cause,
          path: 'project.json',
          message,
          remedy,
        }, null, 2),
        stderr: formatRefusal(new Refusal('HISTORY_BASELINE_FAILED', message)),
        exit: 1,
      };
    }
    return refuse('HISTORY_BASELINE_FAILED', message);
  } finally {
    try { releasePlan?.(); }
    finally {
      try { releaseJob?.(); }
      finally { releaseRecord?.(); }
    }
  }
}

export function historyCommand(args: string[]): CommandResult {
  if (args[0] === 'baseline') return historyBaseline(args.slice(1));
  const positional = args.filter(arg => arg !== '--json');
  if (positional.length > 1 || positional.some(arg => arg.startsWith('-'))) {
    refuse('HISTORY_USAGE', `history: use rig-create ${USAGE}`, USAGE_EXIT);
  }
  const requested = resolve(positional[0] ?? process.cwd());
  const empty = (why: string): CommandResult => ({
    stdout: '', exit: 0,
    stderr: `rig-create: WARN PROJECT_NOT_IN_GIT: ${join(requested, 'project.json')}: ${why}. Use a project or collection work tree with Create step-data commits.`,
  });
  if (!existsSync(requested)) return empty('no project work tree');
  const dir = realpathSync(requested);
  const repo = findProjectRepo(dir);
  if (!repo) return empty('no project or collection work tree');
  const root = git(dir, 'rev-parse', '--show-toplevel');
  if (gitSpawnError(root)) gitOutput(root, dir);
  if (root.status !== 0 || realpathSync(root.stdout.replace(/\n$/, '')) !== repo) {
    return empty('no project or collection work tree');
  }
  const head = git(dir, 'rev-parse', '--verify', '--quiet', 'HEAD^{commit}');
  if (head.status === 1) return empty('no Create step-data commits at HEAD');
  const entries = readHistory(dir, repo, gitOutput(head, dir).trim());
  if (entries.length === 0) return empty('no Create step-data commits at HEAD');
  return {
    stdout: args.includes('--json') ? JSON.stringify(entries, null, 2)
      : entries.map(({ short_sha, at, subject, back, attribution, operator, files }) => {
        const note = operator ? ` (by ${operator}, files ${files?.join(', ')})` : attribution ? ' (legacy publication, attribution unverified)' : '';
        const line = `${short_sha}  ${at}  ${subject}${note}`;
        return back ? `${line}\n  back: ${back}` : line;
      }).join('\n'),
    exit: 0,
  };
}
