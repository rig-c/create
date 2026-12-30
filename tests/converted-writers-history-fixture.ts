import { expect } from 'bun:test';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { freshProjectRecord, GITIGNORE } from '../src/init.ts';
import { jobRuntimeExecArgv } from '../src/job-writer.ts';
import type { JsonObject } from '../src/templates.ts';
import { TEST_NOW } from './clock.ts';
import { gitEnv, tempDir, type Run } from './helpers.ts';
import { runChildSync, TEST_CLI_CHILD_TIMEOUT_MS } from './child-deadline.ts';

export const PROJECT = 'project.json';
export const UNRELATED = 'unrelated-notes.txt';
export const CLOCKED_CLI = join(import.meta.dir, 'cli-at.ts');

export function run(cmd: string[], cwd: string, env: Record<string, string>): Run {
  return runChildSync(cmd, { cwd, env, timeoutMs: TEST_CLI_CHILD_TIMEOUT_MS });
}

export type Repo = { dir: string; env: Record<string, string> };
export type HistoryRow = { sha: string; subject: string; command?: string; attribution?: string };

export function success(result: Run): string {
  expect({ code: result.code, stderr: result.code === 0 ? '' : result.stderr }).toEqual({ code: 0, stderr: '' });
  return result.stdout;
}

export function git(repo: Repo, ...args: string[]): string {
  return success(run(['git', '--literal-pathspecs', ...args], repo.dir, repo.env));
}

export let nextTick = TEST_NOW;
export function resetClock(): void {
  nextTick = TEST_NOW;
}
export function tick(): number {
  nextTick += 1_000;
  return nextTick;
}

export function cli(repo: Repo, ...args: string[]): Run {
  return run([process.execPath, ...jobRuntimeExecArgv(), CLOCKED_CLI, new Date(tick()).toISOString(), ...args], repo.dir, repo.env);
}

export function bytes({ dir }: Repo, path: string): Buffer {
  return readFileSync(join(dir, path));
}

export function put({ dir }: Repo, path: string, content: string | Buffer): void {
  mkdirSync(dirname(join(dir, path)), { recursive: true });
  writeFileSync(join(dir, path), content);
}

export function putJson(repo: Repo, path: string, value: JsonObject): void {
  put(repo, path, `${JSON.stringify(value, null, 2)}\n`);
}

export function makeRepo(record: JsonObject = freshProjectRecord('synthetic-writers', TEST_NOW)): Repo {
  const dir = join(tempDir(), 'project');
  const repo = { dir, env: gitEnv({ name: 'Synthetic Writer', email: 'writer@example.test' }) };
  put(repo, '.gitignore', GITIGNORE);
  putJson(repo, PROJECT, record);
  put(repo, UNRELATED, 'initial unrelated\n');
  git(repo, 'init', '-q');
  git(repo, 'config', '--local', 'user.name', 'Synthetic Writer');
  git(repo, 'config', '--local', 'user.email', 'writer@example.test');
  git(repo, 'add', '--', '.gitignore', PROJECT, UNRELATED);
  git(repo, 'commit', '-qm', 'Seed synthetic project');
  return repo;
}

export function head(repo: Repo): string {
  return git(repo, 'rev-parse', 'HEAD').trim();
}

export function committedPaths(repo: Repo): string[] {
  return git(repo, 'show', '--format=', '--name-only', '--no-renames', '-z', 'HEAD').split('\0').filter(Boolean).sort();
}

export function plantUnrelated(repo: Repo) {
  put(repo, UNRELATED, 'staged unrelated edit\n');
  git(repo, 'add', '--', UNRELATED);
  put(repo, UNRELATED, 'unstaged unrelated edit\n');
  const prefix = git(repo, 'rev-parse', '--show-prefix').replace(/\r?\n$/, '');
  expect(git(repo, 'status', '--porcelain', '--', UNRELATED)).toBe(`MM ${prefix}${UNRELATED}\n`);
  return snapshot(repo);
}

export function snapshot(repo: Repo) {
  return {
    unrelatedStage: git(repo, 'ls-files', '--stage', '--', UNRELATED),
    unrelatedIndex: git(repo, 'show', `:./${UNRELATED}`),
    unrelatedWorktree: bytes(repo, UNRELATED),
  };
}

export function fullState(repo: Repo) {
  return {
    head: head(repo),
    index: git(repo, 'ls-files', '--stage'),
    status: git(repo, 'status', '--porcelain', '-z'),
    project: bytes(repo, PROJECT),
    unrelated: bytes(repo, UNRELATED),
  };
}

export function assertCommittedStep(
  repo: Repo,
  parent: string,
  command: string,
  declaredPaths: readonly string[],
  unrelatedBefore: ReturnType<typeof snapshot>,
): string {
  const sha = head(repo);
  expect(sha).not.toBe(parent);
  expect(git(repo, 'rev-parse', 'HEAD^').trim()).toBe(parent);
  const subject = git(repo, 'show', '--format=%s', '-s', 'HEAD').trim();
  expect(subject.startsWith(`${command}: `)).toBe(true);
  expect(committedPaths(repo)).toEqual([...declaredPaths].sort());
  for (const path of declaredPaths) {
    expect(git(repo, 'show', `HEAD:${path}`)).toBe(bytes(repo, path).toString());
  }
  expect(snapshot(repo)).toEqual(unrelatedBefore);
  const rows = JSON.parse(success(cli(repo, 'history', repo.dir, '--json'))) as HistoryRow[];
  const entry = rows.find(row => row.sha === sha);
  expect(entry).toMatchObject({ sha, command });
  expect(entry?.subject.startsWith(`${command}: `)).toBe(true);
  return sha;
}

export function assertRefusedUnchanged(repo: Repo, args: string[], expectedCode: string): void {
  const before = fullState(repo);
  const result = cli(repo, ...args);
  expect(result.code).toBeGreaterThan(0);
  expect(result.stderr).toContain(expectedCode);
  expect(fullState(repo)).toEqual(before);
}

export function assertClonedOwnerChat(repo: Repo, path: string): void {
  expect(git(repo, 'status', '--porcelain', '--', PROJECT, path)).toBe('');
  const clone = { ...repo, dir: join(tempDir(), 'clone') };
  git(repo, 'clone', '-q', '--', repo.dir, clone.dir);
  expect(bytes(clone, path)).toEqual(bytes(repo, path));
  expect(bytes(clone, PROJECT)).toEqual(bytes(repo, PROJECT));
  expect(git(clone, 'status', '--porcelain')).toBe('');
}
