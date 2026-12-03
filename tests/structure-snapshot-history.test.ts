import { expect, test } from 'bun:test';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { partsStructureSnapshot } from '../src/job-acts.ts';
import { Refusal } from '../src/refusal.ts';
import { structureSnapshotCommand } from '../src/structure-snapshot.ts';
import type { JsonObject } from '../src/templates.ts';
import { cli, clockedCli, gitEnv, run, tempDir } from './helpers.ts';

const PROJECT = 'project.json';
const UNRELATED = 'unrelated.txt';
const CURRENT_OUTPUT_DIR = 'evidence/structure/current-parts';
const ROUTES = [
  { fixture: 'example-current', subject: 'current.parts', args: [], other: 'evidence/extra/current-parts.json' },
  { fixture: 'example-chain/checkpoints/1-parts-verdict', subject: 'draft chain', args: ['--draft', 'chain'], other: 'evidence/structure-chain-1.json' },
];

function seed(route: typeof ROUTES[number]) {
  const dir = tempDir('snapshot-history-');
  cpSync(join(import.meta.dir, '../templates', route.fixture), dir, { recursive: true });
  let out = 'evidence/structure-chain.json';
  if (route.subject === 'current.parts') {
    const [name] = readdirSync(join(dir, CURRENT_OUTPUT_DIR));
    out = `${CURRENT_OUTPUT_DIR}/${name!}`;
    rmSync(join(dir, out));
  }
  const env = gitEnv({ name: 'Fixture Author', email: 'fixture@example.test' });
  const git = (...args: string[]) => {
    const result = run(['git', ...args], dir, env);
    expect(result.code, result.stderr).toBe(0);
    return result.stdout.trim();
  };
  git('init', '-q');
  git('config', 'user.name', 'Fixture Author');
  git('config', 'user.email', 'fixture@example.test');
  git('config', 'core.hooksPath', '.git/hooks');
  git('config', 'commit.gpgSign', 'false');
  git('config', 'core.excludesFile', '/dev/null');
  git('add', '--', '.');
  // Make the pre-existing producer inputs available in the clone for the replay.
  git('add', '-f', '--', route.subject === 'current.parts' ? 'derived/layers' : 'derived/drafts/chain/config.json');
  git('commit', '-qm', 'Seed synthetic project');
  const snapshot = (...args: string[]) => {
    try {
      const { exit, stdout } = structureSnapshotCommand([dir, ...route.args, ...args]);
      return { code: exit, stdout: `${stdout}\n`, stderr: '' };
    } catch (error) {
      if (!(error instanceof Refusal)) throw error;
      return { code: error.exitCode, stdout: '', stderr: `${error.code}: ${error.message}` };
    }
  };
  return { dir, env, git, out, snapshot };
}

test.each(ROUTES)('#1357 $subject snapshot is the only committed path and survives a fresh clone', route => {
  const { dir, env, git, out } = seed(route);
  const project = readFileSync(join(dir, PROJECT));
  writeFileSync(join(dir, UNRELATED), 'Staged by the operator.\n');
  git('add', '--', UNRELATED);

  const result = cli(['structure-snapshot', dir, ...route.args], dir, env);
  expect(result).toMatchObject({ code: 0, stderr: '' });
  expect(result.stdout).toStartWith(`structure-snapshot: wrote ${out} for ${route.subject} with `);
  const bytes = readFileSync(join(dir, out));
  expect(readFileSync(join(dir, PROJECT))).toEqual(project);
  expect(git('diff-tree', '--no-commit-id', '--name-only', '-r', 'HEAD')).toBe(out);
  expect(git('status', '--porcelain')).toBe(`A  ${UNRELATED}`);

  const clone = tempDir('snapshot-clone-');
  git('clone', '-q', dir, clone);
  expect(readFileSync(join(clone, out))).toEqual(bytes);
  expect(readFileSync(join(clone, PROJECT))).toEqual(project);
  const replay = cli(['structure-snapshot', clone, ...route.args], clone, env);
  expect(replay).toEqual({
    code: 0, stderr: '', stdout: `structure-snapshot: ${out} already holds this snapshot of ${route.subject}; unchanged\n`,
  });
  expect(run(['git', 'rev-parse', 'HEAD'], clone, env)).toMatchObject({ code: 0, stdout: `${git('rev-parse', 'HEAD')}\n` });
  expect(run(['git', 'status', '--porcelain'], clone, env)).toMatchObject({ code: 0, stdout: '' });
});

test.each(ROUTES)('#1357 $subject recovers identical untracked bytes and protects staged and ignored output', route => {
  const { dir, git, out, snapshot } = seed(route);
  expect(snapshot().code).toBe(0);
  const bytes = readFileSync(join(dir, out));
  const path = join(dir, route.other);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, bytes);
  git('add', '--', route.other);
  const before = git('rev-parse', 'HEAD');
  expect(snapshot('--out', route.other).stderr).toContain('PROJECT_COMMIT_DIRTY');
  const conflict = Buffer.from('{"different":true}\n');
  writeFileSync(path, conflict);
  expect(snapshot('--out', route.other).stderr).toContain('STRUCTURE_SNAPSHOT_OUT_EXISTS');
  expect(readFileSync(path)).toEqual(conflict);
  expect(git('show', `:${route.other}`)).toBe(bytes.toString().trim());
  expect(git('rev-parse', 'HEAD')).toBe(before);
  git('reset', '-q', 'HEAD', '--', route.other);

  const exclude = join(dir, '.git', 'info', 'exclude');
  writeFileSync(exclude, `/${route.other}\n`);
  rmSync(path);
  expect(snapshot('--out', route.other)).toMatchObject({ code: 1, stderr: expect.stringContaining('STRUCTURE_SNAPSHOT_OUT_IGNORED') });
  expect(existsSync(path)).toBe(false);
  writeFileSync(path, bytes);
  expect(snapshot('--out', route.other)).toMatchObject({ code: 1, stderr: expect.stringContaining('STRUCTURE_SNAPSHOT_OUT_IGNORED') });
  expect(readFileSync(path)).toEqual(bytes);
  expect(git('rev-parse', 'HEAD')).toBe(before);

  writeFileSync(exclude, '');
  expect(snapshot('--out', route.other)).toEqual({
    code: 0, stderr: '', stdout: `structure-snapshot: ${route.other} already holds this snapshot of ${route.subject}; unchanged\n`,
  });
  expect(git('diff-tree', '--no-commit-id', '--name-only', '-r', 'HEAD')).toBe(route.other);
  expect(git('status', '--porcelain')).toBe('');
});

test.each(ROUTES)('#1357 $subject removes new output if Git refuses and preserves identical pre-existing output', route => {
  const { dir, git, out, snapshot } = seed(route);
  const prior = git('rev-parse', 'HEAD');
  const project = readFileSync(join(dir, PROJECT));
  const hook = join(dir, '.git', 'hooks', 'pre-commit');
  writeFileSync(hook, '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  expect(snapshot()).toMatchObject({ code: 1, stderr: expect.stringContaining('PROJECT_COMMIT_FAILED') });
  expect(existsSync(join(dir, out))).toBe(false);
  expect(readFileSync(join(dir, PROJECT))).toEqual(project);
  expect(git('rev-parse', 'HEAD')).toBe(prior);
  expect(git('status', '--porcelain')).toBe('');

  rmSync(hook);
  expect(snapshot().code).toBe(0);
  const bytes = readFileSync(join(dir, out));
  const path = join(dir, route.other);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, bytes);
  writeFileSync(hook, '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  expect(snapshot('--out', route.other)).toMatchObject({ code: 1, stderr: expect.stringContaining('PROJECT_COMMIT_FAILED') });
  expect(readFileSync(path)).toEqual(bytes);
  expect(git('status', '--porcelain', '-uall')).toBe(`?? ${route.other}`);
});

test.each(ROUTES)('#1357 $subject refuses a non-regular default output and a symlink parent', route => {
  const { dir, git, out, snapshot } = seed(route);
  mkdirSync(join(dir, out), { recursive: true });
  expect(snapshot()).toMatchObject({ code: 1, stderr: expect.stringContaining('STRUCTURE_SNAPSHOT_OUT_INVALID') });
  rmSync(join(dir, out), { recursive: true });
  const parent = join(dir, dirname(out));
  const destination = join(dir, 'actual-evidence');
  rmSync(parent, { recursive: true, force: true });
  mkdirSync(destination);
  symlinkSync(destination, parent);
  expect(snapshot()).toMatchObject({ code: 1, stderr: expect.stringContaining('STRUCTURE_SNAPSHOT_OUT_INVALID') });
  expect(readdirSync(destination)).toEqual([]);
  expect(git('diff', '--cached', '--name-only')).toBe('');
});

test('#1357 shared draft lookup skips unreadable or invalid bytes, and the writer refuses a FIFO', () => {
  const route = ROUTES[1]!;
  const { dir, env, git, out, snapshot } = seed(route);
  const project = JSON.parse(readFileSync(join(dir, PROJECT), 'utf8')) as JsonObject;
  const file = join(dir, out);
  writeFileSync(file, 'invalid snapshot\n');
  const next = { path: route.other, valid: false };
  expect(partsStructureSnapshot(dir, project, 'chain')).toEqual(next);
  expect(partsStructureSnapshot(dir, project, 'chain', path => {
    if (path === out) throw new Error('synthetic read failure');
    return undefined;
  })).toEqual(next);
  expect(snapshot().code).toBe(0);
  expect(git('diff-tree', '--no-commit-id', '--name-only', '-r', 'HEAD')).toBe(route.other);
  expect(readFileSync(file, 'utf8')).toBe('invalid snapshot\n');
  expect(partsStructureSnapshot(dir, project, 'chain')).toEqual({ path: route.other, valid: true });

  rmSync(file);
  expect(run(['mkfifo', file], dir, env).code).toBe(0);
  const fifo = Bun.spawnSync([process.execPath, ...clockedCli(), 'structure-snapshot', dir, ...route.args], {
    cwd: dir, env, stdout: 'pipe', stderr: 'pipe', timeout: 15000,
  });
  expect({ code: fifo.exitCode, stderr: fifo.stderr.toString() }).toMatchObject({
    code: 1, stderr: expect.stringContaining('STRUCTURE_SNAPSHOT_OUT_INVALID'),
  });
});
