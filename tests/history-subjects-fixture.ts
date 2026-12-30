import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { run } from './helpers.ts';

export const CLOCKED_CLI = join(import.meta.dir, 'cli-at.ts');
export const SENTINEL = 'UNSTRUCTURED_FREE_TEXT_SENTINEL';

export type Repo = { dir: string; env: Record<string, string>; repoRoot?: string };
export type HistoryEntry = { sha: string; short_sha: string; at: string; subject: string; command?: string };

export function git(repo: Repo, ...args: string[]): string {
  const cwd = repo.repoRoot ?? repo.dir;
  const r = run(['git', '--literal-pathspecs', ...args], cwd, repo.env);
  if (r.code !== 0) throw new Error(`git ${args.join(' ')} failed (${r.code}): ${r.stderr}`);
  return r.stdout;
}

export function put(dir: string, rel: string, content: string | Buffer): string {
  const full = join(dir, rel);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content);
  return rel;
}
