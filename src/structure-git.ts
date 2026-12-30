import { existsSync, realpathSync } from './check-reads.ts';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { gitSpawnError, spawnGitSync } from './git-spawn.ts';
import { isEligibleBoundPath } from './writer-commit-paths.ts';

function projectWorkTree(dir: string): string | undefined {
  if (!existsSync(join(dir, 'project.json')) && !existsSync(join(dir, 'collection.json'))) return undefined;
  let canonical: string;
  try { canonical = realpathSync(dir); } catch { return undefined; }
  const collection = basename(dirname(canonical)) === 'members' ? dirname(dirname(canonical)) : undefined;
  const repo = existsSync(join(canonical, '.git'))
    ? canonical
    : collection && existsSync(join(collection, 'collection.json')) && existsSync(join(collection, '.git'))
      ? collection
      : undefined;
  if (!repo) return undefined;
  const root = spawnGitSync(['rev-parse', '--show-toplevel'], {
    cwd: dir,
    encoding: 'utf8',
    optionalLocks: false,
    env: { ...process.env, LC_MESSAGES: 'C' },
  });
  if (gitSpawnError(root) || root.status !== 0) return undefined;
  try {
    return realpathSync(root.stdout.replace(/\r?\n$/, '')) === repo ? canonical : undefined;
  } catch {
    return undefined;
  }
}

export function gitExcludedSources(dir: string, paths: readonly string[]): Map<string, string> {
  if (!paths.length) return new Map();
  const canonicalDir = projectWorkTree(dir);
  if (!canonicalDir) return new Map();
  const resolvedTargets = new Map<string, string>();
  const querySet = new Set<string>();
  for (const path of paths) {
    querySet.add(path);
    try {
      const realRel = relative(canonicalDir, realpathSync(resolve(dir, path))).split(sep).join('/');
      if (realRel !== path && isEligibleBoundPath(realRel)) {
        resolvedTargets.set(path, realRel);
        querySet.add(realRel);
      }
    } catch { /* Non-existent path queries its literal path only. */ }
  }
  const result = spawnGitSync(['check-ignore', '-v', '-z', '--stdin'], {
    cwd: dir,
    encoding: 'utf8',
    literalPathspecs: false,
    optionalLocks: false,
    input: `${[...querySet].join('\0')}\0`,
    env: { ...process.env, LC_MESSAGES: 'C' },
  });
  if (gitSpawnError(result) || (result.status !== 0 && result.status !== 1) || result.status === 1 || !result.stdout) {
    return new Map();
  }
  const matched = new Map<string, string>();
  const fields = result.stdout.split('\0');
  for (let i = 0; i + 3 < fields.length; i += 4) {
    const source = fields[i]!;
    const line = fields[i + 1]!;
    const pattern = fields[i + 2]!;
    const pathname = fields[i + 3]!;
    if (!pathname || pattern.startsWith('!')) continue;
    matched.set(pathname, `${source}:${line}:${pattern}`);
  }
  const exclusions = new Map<string, string>();
  for (const path of paths) {
    const target = resolvedTargets.get(path);
    const reason = matched.get(path) ?? (target ? matched.get(target) : undefined);
    if (reason !== undefined) exclusions.set(path, reason);
  }
  return exclusions;
}
