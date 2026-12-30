import { expect } from 'bun:test';
import { cpSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, join } from 'node:path';
import { collectItems } from '../src/check.ts';
import { optionContext } from '../src/choices.ts';
import { CURRENT_RIG_MODEL } from '../src/current.ts';
import { freshProjectRecord } from '../src/init.ts';
import { inputCommand } from '../src/inputs.ts';
import { readWriterBinding } from '../src/job-outbox.ts';
import { CURRENT_LIVE_MANIFEST } from '../src/job-publication.ts';
import { jobRuntimeExecArgv } from '../src/job-writer.ts';
import type { NextReport } from '../src/next.ts';
import type { JsonObject } from '../src/templates.ts';
import { TEST_NOW } from './clock.ts';
import { dispatchCli } from './dispatch-cli.ts';
import { arr, fixture, obj } from './fixtures.ts';
import { gitEnv, run, tempDir, type Run } from './helpers.ts';
import { assertInterruptedGitCommit, RECORD_INTERRUPTED_GIT_TRACE } from './interrupted-git-commit.ts';

export const PROJECT = 'project.json';
const PAINTING = 'inputs/painting.png';
export const OPTION = 'evidence/interview/history-composition.json';
export const QUESTION = 'post_composition';
export const UNRELATED = 'scratchpad.txt';
export const PLAN = 'plans/parts [v1].md';
export const MODEL = CURRENT_RIG_MODEL;
export const OWNER = ['--reviewer', 'synthetic-owner', '--role', 'owner'];
export const CLOCKED_CLI = join(import.meta.dir, 'cli-at.ts');
export const OPERATOR = 'synthetic-operator';

export type Repo = { dir: string; env: Record<string, string> };
type HistoryEntry = { sha: string; subject: string; command?: string; attribution?: string; operator?: string; files?: string[] };

export function success(result: Run): string {
  expect({ code: result.code, stderr: result.code === 0 ? '' : result.stderr }).toEqual({ code: 0, stderr: '' });
  return result.stdout;
}

export function git(repo: Repo, ...args: string[]): string {
  return success(run(['git', '--literal-pathspecs', ...args], repo.dir, repo.env));
}

export function cli(repo: Repo, ...args: string[]): Run {
  return run(cliArgv(args), repo.dir, repo.env);
}

export function cliArgv(args: string[]): string[] {
  return [process.execPath, ...jobRuntimeExecArgv(), CLOCKED_CLI, new Date(TEST_NOW).toISOString(), ...args];
}

export function gitWrapper(repo: Repo, body: string, env: Record<string, string> = {}): Repo {
  const bin = tempDir();
  const actualGit = Bun.which('git');
  if (!actualGit) throw new Error('fixture needs the real Git executable');
  writeFileSync(join(bin, 'git'), `#!/bin/sh\n${body}\nexec "$RIG_TEST_REAL_GIT" "$@"\n`, { mode: 0o755 });
  return { dir: repo.dir, env: { ...repo.env, PATH: `${bin}${delimiter}${repo.env.PATH}`, RIG_TEST_REAL_GIT: actualGit, ...env } };
}

export function commitFault(repo: Repo, writer: string, killMarker?: string): Repo {
  return gitWrapper(repo, `commit=false
only=false
writer=false
for arg do
  case "$arg" in
    commit) commit=true ;;
    --only) only=true ;;
    *"writer: rig-create $RIG_TEST_WRITER"*) writer=true ;;
  esac
done
if "$commit" && "$only" && "$writer"; then
  if [ -n "$RIG_TEST_KILL_MARKER" ]; then
    test "$PPID" = "$RIG_TEST_WRITER_PID" || exit 71
    ${RECORD_INTERRUPTED_GIT_TRACE}
    printf '%s\\n' "$PPID" > "$RIG_TEST_KILL_MARKER" || exit 72
    kill -KILL "$PPID" || exit 73
    exit 74
  fi
  printf '%s\\n' 'fatal: synthetic scoped commit failure' >&2
  exit 128
fi`, { RIG_TEST_WRITER: writer, RIG_TEST_KILL_MARKER: killMarker ?? '' });
}

export function interruptedCommit(repo: Repo, writer: string, argv: string[], stdin?: Buffer): void {
  const marker = join(realpathSync(tempDir()), 'killed-writer');
  assertInterruptedGitCommit(commitFault(repo, writer, marker), argv, marker, stdin);
}

export const probeFailures = [
  ['exit 128', 'fatal: could not read repository metadata'],
  ['dubious ownership', 'fatal: detected dubious ownership in repository'],
  ['missing Git', undefined],
] as const;

export function gitProbeFault(repo: Repo, diagnostic: string | undefined): Repo {
  if (diagnostic === undefined) return { dir: repo.dir, env: { ...repo.env, PATH: tempDir() } };
  return gitWrapper(repo, `for arg do
  if [ "$arg" = rev-parse ]; then
    printf '%s\\n' "$RIG_TEST_GIT_DIAGNOSTIC" >&2
    exit 128
  fi
done`, { RIG_TEST_GIT_DIAGNOSTIC: diagnostic });
}

export function bytes({ dir }: Repo, path: string): Buffer {
  return readFileSync(join(dir, path));
}

export function json(repo: Repo, path: string): JsonObject {
  return JSON.parse(bytes(repo, path).toString()) as JsonObject;
}

export function put({ dir }: Repo, path: string, content: string | Buffer): void {
  mkdirSync(dirname(join(dir, path)), { recursive: true });
  writeFileSync(join(dir, path), content);
}

export function putJson(repo: Repo, path: string, value: JsonObject): void {
  put(repo, path, `${JSON.stringify(value, null, 2)}\n`);
}

export function fixtureRepo(dir: string): Repo {
  return { dir, env: gitEnv({ name: 'History Fixture', email: 'fixture@example.test' }) };
}

export function currentFixture(): Repo {
  return fixtureRepo(fixture(() => {}, 'example-current/project.json'));
}

export function planFixture(): Repo {
  const repo = fixtureRepo(join(tempDir(), 'project'));
  putJson(repo, PROJECT, freshProjectRecord('synthetic-history', TEST_NOW));
  const example = join(import.meta.dir, '..', 'templates', 'example-current', PAINTING);
  put(repo, PAINTING, readFileSync(example));
  // This seeds a project before Git initialization. The scenario writers below
  // still use the CLI and their isolated Git environment.
  const input = inputCommand(['add', PAINTING, repo.dir, '--origin', 'synthetic source'], TEST_NOW);
  success({ code: input.exit, stdout: input.stdout, stderr: input.stderr ?? '' });
  return repo;
}

export function seed(repo: Repo, subject = 'Seed synthetic consumer', force: string[] = []): void {
  put(repo, UNRELATED, 'original\n');
  git(repo, 'init', '-q');
  git(repo, 'add', '--', '.');
  if (force.length) git(repo, 'add', '--force', '--', ...force);
  git(repo, 'commit', '-qm', subject);
}

export function clone(source: Repo): Repo {
  const repo = { dir: join(tempDir(), 'project'), env: source.env };
  git(source, 'clone', '-q', '--local', '--', source.dir, repo.dir);
  // Reuse the same synthetic producer files ignored by a normal consumer clone.
  for (const path of ['outputs', 'derived']) {
    cpSync(join(source.dir, path), join(repo.dir, path), { recursive: true });
  }
  return repo;
}

export function head(repo: Repo): string {
  return git(repo, 'rev-parse', 'HEAD').trim();
}

export function scope(repo: Repo): string[] {
  return git(repo, 'show', '--format=', '--name-only', '--no-renames', '-z', 'HEAD').split('\0').filter(Boolean).sort();
}

export function unrelatedSnapshot(repo: Repo) {
  return [git(repo, 'ls-files', '--stage', '--', UNRELATED), git(repo, 'show', `:${UNRELATED}`), bytes(repo, UNRELATED)];
}

export function plantUnrelatedChanges(repo: Repo) {
  put(repo, UNRELATED, 'staged bytes\n');
  git(repo, 'add', '--', UNRELATED);
  put(repo, UNRELATED, 'different unstaged bytes\n');
  expect(git(repo, 'status', '--porcelain', '--', UNRELATED)).toBe(`MM ${UNRELATED}\n`);
  return unrelatedSnapshot(repo);
}

export function step(repo: Repo, parent: string, subject: RegExp, paths: string[], unrelated?: ReturnType<typeof unrelatedSnapshot>): string {
  expect(git(repo, 'rev-parse', 'HEAD^').trim()).toBe(parent);
  expect(git(repo, 'show', '--format=%s', '-s', 'HEAD').trim()).toMatch(subject);
  expect(scope(repo)).toEqual([...paths].sort());
  for (const path of paths) expect(git(repo, 'show', `HEAD:${path}`)).toBe(bytes(repo, path).toString());
  if (unrelated) expect(unrelatedSnapshot(repo)).toEqual(unrelated);
  return head(repo);
}

export function postInterview(): Repo {
  const repo = currentFixture();
  const project = json(repo, PROJECT);
  const advances = arr(project.advances).map(obj);
  const directionIndex = advances.findIndex(advance => advance.stage === 'direction');
  const direction = advances[directionIndex];
  if (!direction) throw new Error('the current example must enter direction');
  // Direction entry binds the recorded motion and retains the Parts and rig signoffs.
  const enteredAt = Date.parse(String(direction.at));
  project.stage = 'direction';
  project.advances = advances.slice(0, directionIndex + 1);
  project.signoffs = arr(project.signoffs).map(obj).filter(signed => Date.parse(String(signed.at)) <= enteredAt);
  for (const item of arr(obj(obj(project.interview).post).items).map(obj)) item.guide = null;
  delete obj(project.current).direction;
  obj(project.plan).steps = arr(obj(project.plan).steps).filter(row => obj(row).phase === 'rig');
  putJson(repo, PROJECT, project);
  return repo;
}

export function draftOptions(repo: Repo, path = OPTION, id = 'history-composition'): void {
  const set = json(repo, `evidence/interview/${QUESTION}.json`);
  const at = Date.parse(String(set.drafted_at));
  set.id = id;
  set.context = optionContext(json(repo, PROJECT), 'post-interview', at, repo.dir);
  putJson(repo, path, set);
}

export function composition(repo: Repo, project = json(repo, PROJECT)): JsonObject {
  return collectItems(project, { collection: null }).find(item => item.id === QUESTION)!.record;
}

export function baselineMove(repo: Repo) {
  const next = JSON.parse(success(dispatchCli(['next', repo.dir, '--json'], repo.dir, TEST_NOW, repo.env))) as NextReport;
  return next.moves.find(move => move.field === 'git.baseline');
}

export function historyEntries(repo: Repo): HistoryEntry[] {
  return JSON.parse(success(dispatchCli(['history', repo.dir, '--json'], repo.dir, TEST_NOW, repo.env))) as HistoryEntry[];
}

// `job open` keeps the runtime serving. Wait for a publication line before observing Git.
export async function withPublication(repo: Repo, selector: string[], expected: RegExp, inspect?: (stdout: string) => void): Promise<{ stdout: string; stderr: string }> {
  const child = Bun.spawn(cliArgv(['job', 'open', repo.dir, ...OWNER, ...selector]),
    { cwd: repo.dir, env: repo.env, stdout: 'pipe', stderr: 'pipe' });
  const stderr = new Response(child.stderr).text();
  const reader = child.stdout.getReader();
  const decoder = new TextDecoder();
  const deadline = setTimeout(() => child.kill('SIGTERM'), 12_000);
  let stdout = '';
  try {
    while (!expected.test(stdout)) {
      const chunk = await reader.read();
      if (chunk.done) throw new Error(`job open exited ${await child.exited}\n${stdout}\n${await stderr}`);
      stdout += decoder.decode(chunk.value, { stream: true });
    }
    inspect?.(stdout);
  } finally {
    clearTimeout(deadline);
    reader.releaseLock();
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
    await child.exited;
  }
  return { stdout, stderr: await stderr };
}

export async function expectUncommittedCurrentPublication(repo: Repo, faulty: Repo, detail?: string): Promise<void> {
  const initial = head(repo);
  const original = bytes(repo, PROJECT);
  const index = git(repo, 'ls-files', '--stage', '--', PROJECT, CURRENT_LIVE_MANIFEST);
  const result = await withPublication(faulty, ['--current', 'rig'], /\njob: current rig published \(publication [^)]+\)\n/);

  const log = `${result.stdout}\n${result.stderr}`;
  expect(log).toMatch(/WARN PROJECT_COMMIT_FAILED:/);
  if (detail !== undefined) expect(log).toContain(detail);
  expect(bytes(repo, PROJECT)).not.toEqual(original);
  const binding = readWriterBinding(repo.dir);
  expect(binding?.jobId).toEqual(expect.any(String));
  expect(json(repo, PROJECT).review_job).toMatchObject({ jobId: binding?.jobId });
  expect(json(repo, CURRENT_LIVE_MANIFEST)).toMatchObject({ schema: 'rig-review/1', title: 'current rig' });
  expect(head(repo)).toBe(initial);
  expect(git(repo, 'ls-files', '--stage', '--', PROJECT, CURRENT_LIVE_MANIFEST)).toBe(index);
}
