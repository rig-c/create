import { expect } from 'bun:test';
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { delimiter, dirname, join } from 'node:path';
import { GITIGNORE } from '../src/init.ts';
import { jobRuntimeExecArgv } from '../src/job-writer.ts';
import { type JsonObject } from '../src/templates.ts';
import { TEST_NOW } from './clock.ts';
import { arr, fixture, obj } from './fixtures.ts';
import { gitEnv, run, tempDir, type Run } from './helpers.ts';
import { assertInterruptedGitCommit, RECORD_INTERRUPTED_GIT_TRACE } from './interrupted-git-commit.ts';

const load = createRequire(import.meta.url);
export const { newRaster } = load('@rig-c/parts/src/raster/types.ts') as typeof import('../node_modules/@rig-c/parts/src/raster/types.ts');
export const { encodePngBytes } = load('@rig-c/parts/src/raster/png.ts') as typeof import('../node_modules/@rig-c/parts/src/raster/png.ts');
export const { MATTE_GRAPH_ID, MATTE_MODEL, MATTE_NODE, matteGraph, matteGraphHash, matteParams, publishMatte } =
  load('@rig-c/parts/src/matte.ts') as typeof import('../node_modules/@rig-c/parts/src/matte.ts');

export const PROJECT = 'project.json';
export const UNRELATED = 'unrelated.txt';
const CLOCKED_CLI = join(import.meta.dir, 'cli-at.ts');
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

function cliArgv(atMs: number, ...args: string[]): string[] {
  return [process.execPath, ...jobRuntimeExecArgv(), CLOCKED_CLI, new Date(atMs).toISOString(), ...args];
}

export function cli(repo: Repo, atMs: number, ...args: string[]): Run {
  return run(cliArgv(atMs, ...args), repo.dir, repo.env);
}

export function bytes({ dir }: Repo, path: string): Buffer {
  return readFileSync(join(dir, path));
}

export function json(repo: Repo, path: string): JsonObject {
  return JSON.parse(bytes(repo, path).toString('utf8')) as JsonObject;
}

export function put({ dir }: Repo, path: string, content: string | Buffer): void {
  mkdirSync(dirname(join(dir, path)), { recursive: true });
  writeFileSync(join(dir, path), content);
}

export function putJson(repo: Repo, path: string, value: JsonObject): void {
  put(repo, path, `${JSON.stringify(value, null, 2)}\n`);
}

export function head(repo: Repo): string {
  return git(repo, 'rev-parse', 'HEAD').trim();
}

export function committedPaths(repo: Repo, rev = 'HEAD'): string[] {
  return git(repo, 'show', '--format=', '--name-only', '--no-renames', '-z', rev).split('\0').filter(Boolean).sort();
}

export function historyEntries(repo: Repo, atMs = TEST_NOW): HistoryEntry[] {
  return JSON.parse(success(cli(repo, atMs, 'history', repo.dir, '--json'))) as HistoryEntry[];
}

export function commitFault(repo: Repo, writer: string, killMarker?: string): Repo {
  const bin = tempDir();
  const actualGit = Bun.which('git');
  if (!actualGit) throw new Error('fixture needs Git');
  writeFileSync(join(bin, 'git'), `#!/bin/sh
commit=false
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
fi
exec "$RIG_TEST_REAL_GIT" "$@"
`, { mode: 0o755 });
  return {
    dir: repo.dir,
    env: {
      ...repo.env,
      PATH: `${bin}${delimiter}${repo.env.PATH}`,
      RIG_TEST_REAL_GIT: actualGit,
      RIG_TEST_WRITER: writer,
      RIG_TEST_KILL_MARKER: killMarker ?? '',
    },
  };
}

export function interruptedCommit(repo: Repo, writer: string, atMs: number, ...args: string[]): void {
  const marker = join(realpathSync(tempDir()), 'killed-writer');
  assertInterruptedGitCommit(commitFault(repo, writer, marker), cliArgv(atMs, ...args), marker);
}

export function keyedSceneDoc(zoom = 1.25): JsonObject {
  return {
    spec: 'spine-parts-scene/1',
    canvas: { width: 128, height: 128 },
    plates: [{ name: 'backdrop', image: '../../inputs/background.png', at: [0, 0], opaque_backdrop: true, provenance: 'generated' }],
    characters: [{ id: 'actor', build: '../../derived/compose-character', offset: [0, 0] }],
    order: ['backdrop', 'actor'],
    animations: { idle: { duration: 4, tracks: [] } },
    camera: { tracks: { zoom: [{ t: 0, v: zoom }, { t: 4, v: zoom }] } },
  };
}

export function composeFragment(cameraScene?: JsonObject, offsetX = 0): JsonObject {
  return {
    compose: {
      canvas: { width: 128, height: 128 },
      plates: [{ name: 'backdrop', image: 'inputs/background.png', at: [0, 0], opaque_backdrop: true }],
      order: ['backdrop', 'actor'],
      character: { offset: [offsetX, 0] },
      idle_tracks: [],
      ...(cameraScene ? { camera_scene: cameraScene } : {}),
    },
  };
}

export function seedPostInterviewRepo(): Repo {
  const dir = fixture(() => {}, 'example-current/project.json');
  const repo: Repo = { dir, env: gitEnv({ name: 'Hash Census', email: 'census@example.test' }) };
  const project = json(repo, PROJECT);
  project.stage = 'post-interview';
  project.advances = arr(project.advances).slice(0, 7);
  project.signoffs = arr(project.signoffs).slice(0, 5);
  for (const item of arr(obj(obj(project.interview).post).items).map(obj)) {
    if (item.id === 'post_composition') item.guide = null;
  }
  delete obj(project.current).direction;
  obj(project.plan).steps = arr(obj(project.plan).steps).filter(row => obj(row).phase === 'rig');
  put(repo, '.gitignore', GITIGNORE);
  putJson(repo, PROJECT, project);
  put(repo, UNRELATED, 'initial\n');
  git(repo, 'init', '-q');
  git(repo, 'config', '--local', 'user.name', 'Hash Census');
  git(repo, 'config', '--local', 'user.email', 'census@example.test');
  git(repo, 'add', '--', '.');
  git(repo, 'rm', '-f', '--cached', '--', 'specs/direction/compose-scene.json', 'specs/direction/scene.json', 'specs/direction/direction.json');
  git(repo, 'commit', '-qm', 'Seed post-interview project');
  return repo;
}
