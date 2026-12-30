import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { readFileSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkProject } from '../src/check.ts';
import { jobHash } from '../src/job-outbox.ts';
import {
  assertCleanProjectStep, baselineCommitMatches, commitToolWrite, describeGitFailure,
  projectStepDirtyPaths, resolvePublishedRecordCommit,
} from '../src/project-step-commit.ts';
import { assertTurnBody, rigRegistrationFindings, TURN_BODY_SINCE, INTERVIEW_DECISION_VALUE_SINCE } from '../src/rig-version.ts';
import { readTemplate, type Json } from '../src/templates.ts';
import { arr, obj } from './fixtures.ts';
import { gitEnv, tempDir } from './helpers.ts';
import { registerCleanup, seedRig, setup } from './helpers/rig-version.ts';

registerCleanup();

function repository() {
  const dir = tempDir();
  const env = gitEnv({ name: 'Fixture', email: 'fixture@example.invalid' });
  const git = (...args: string[]) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', env }).trim();
  git('init', '-q');
  writeFileSync(join(dir, 'project.json'), '{}');
  writeFileSync(join(dir, 'shared'), 'original');
  git('add', 'project.json', 'shared');
  git('commit', '-qm', 'initial');
  return { dir, git, head: git('rev-parse', 'HEAD') };
}

test('dirty, untracked and staged paths refuse without changing the index or work tree', () => {
  const { dir, git, head } = repository();
  writeFileSync(join(dir, 'shared'), 'edit');
  symlinkSync('shared', join(dir, 'alias'));
  expect(projectStepDirtyPaths(dir, ['shared', 'shared', 'alias'])).toEqual(['shared', 'alias']);
  for (const path of ['shared', 'alias']) {
    expect(() => assertCleanProjectStep(dir, [path])).toThrow(expect.objectContaining({ code: 'PROJECT_COMMIT_DIRTY' }));
  }
  git('add', 'shared');
  expect(() => assertCleanProjectStep(dir, ['shared'], true)).toThrow(expect.objectContaining({ code: 'PROJECT_COMMIT_DIRTY' }));
  const originals = new Map([['shared', Buffer.from('edit')]]);
  writeFileSync(join(dir, 'shared'), 'writer replacement');
  expect(() => commitToolWrite(dir, 'save', ['shared'], originals, 'save: shared'))
    .toThrow(expect.objectContaining({ code: 'PROJECT_COMMIT_FAILED' }));
  expect(git('show', ':shared')).toBe('edit');
  expect(readFileSync(join(dir, 'shared'), 'utf8')).toBe('edit');
  expect(git('rev-parse', 'HEAD')).toBe(head);
});

test('empty and traversing path entries fail before staging', () => {
  const { dir, git } = repository();
  for (const path of ['', '../shared', 'nested/../shared', '.git/index']) {
    expect(() => assertCleanProjectStep(dir, [path])).toThrow(expect.objectContaining({ code: 'PROJECT_COMMIT_FAILED' }));
  }
  expect(git('status', '--porcelain')).toBe('');
});

test('index lock failure restores pre-write bytes and preserves HEAD', () => {
  const { dir, git, head } = repository();
  const file = join(dir, 'shared');
  const originals = new Map([['shared', readFileSync(file)]]);
  writeFileSync(file, 'replacement');
  writeFileSync(join(dir, '.git/index.lock'), 'held');
  expect(() => commitToolWrite(dir, 'save', ['shared'], originals, 'save: shared'))
    .toThrow(expect.objectContaining({ code: 'PROJECT_COMMIT_FAILED' }));
  expect(describeGitFailure(new Error('index.lock: File exists')).cause).toBe('lock');
  expect(readFileSync(file)).toEqual(originals.get('shared')!);
  expect(git('show', ':shared')).toBe('original');
  expect(git('rev-parse', 'HEAD')).toBe(head);
});

test('a partial baseline cannot bind missing evidence or a different publication record', () => {
  const { dir, head } = repository();
  const hash = jobHash(Buffer.from('{}'));
  expect(resolvePublishedRecordCommit(dir, hash, head)).toBe(head);
  expect(resolvePublishedRecordCommit(dir, hash, head.slice(0, 12))).toBeUndefined();
  expect(resolvePublishedRecordCommit(dir, '0'.repeat(64), head)).toBeUndefined();
  expect(baselineCommitMatches(dir, head, undefined, new Map([['inputs/missing.png', hash.slice(0, 12)]]))).toBe(false);
});

test('turn writers and current history agree on unknown values and invalid body combinations', () => {
  const dir = tempDir();
  const project = readTemplate('example-numbered/example-project.json');
  const turn = arr(obj(project.interview).waypoints).map(obj).find(row => row.id === 'turn')!;
  const now = Math.max(Date.parse(TURN_BODY_SINCE), Date.parse(INTERVIEW_DECISION_VALUE_SINCE));
  const cases: [Json, string][] = [
    ['', 'TURN_VALUE_UNKNOWN'], [' ', 'TURN_VALUE_UNKNOWN'], [[], 'TURN_VALUE_UNKNOWN'],
    [{ mode: ' depth ' }, 'TURN_VALUE_UNKNOWN'],
    [{ mode: 'fixed', ['__proto__']: true }, 'TURN_VALUE_UNKNOWN'],
    [{ mode: 'fixed', body: true }, 'TURN_BODY_VALUE_INVALID'],
  ];
  for (const [value, code] of cases) {
    const guide = { delegated: false, by: 'user', at: new Date(now).toISOString(), verbatim: 'Synthetic turn', value, source: 'interview, chat' };
    turn.guide = guide;
    expect(() => assertTurnBody('turn', guide, 'guide')).toThrow(expect.objectContaining({ code }));
    expect(checkProject(dir, project, { now, recordPublication: true }).refusals.map(f => f.code)).toContain(code);
  }
});

function registration() {
  const { dir, args, load } = setup();
  expect(seedRig(args).exit).toBe(0);
  const project = load();
  const version = obj(arr(project.versions)[0]);
  const codes = () => rigRegistrationFindings(dir, project).map(f => f.code);
  expect(codes()).toEqual([]);
  return { dir, project, version, codes };
}

test('registration refuses invalid, repeated and descending version numbers', () => {
  const { project, version, codes } = registration();
  for (const n of [0, -1, 1.5, Infinity, NaN]) {
    version.n = n;
    expect(codes()).toContain('RIG_REGISTRATION_INVALID');
  }
  version.n = 1;
  for (const n of [1, 2]) {
    project.versions = [{ n }, version];
    expect(codes()).toContain('RIG_REGISTRATION_INVALID');
  }
});

for (const field of ['config_source', 'idle']) {
  test(`registration refuses changed or missing ${field} bytes`, () => {
    const { dir, version, codes } = registration();
    const file = join(dir, String(obj(obj(version.registration)[field]).path));
    writeFileSync(file, 'tampered');
    expect(codes()).toContain('RIG_REGISTRATION_FILE_INVALID');
    unlinkSync(file);
    expect(codes()).toContain('RIG_REGISTRATION_FILE_INVALID');
  });
}
