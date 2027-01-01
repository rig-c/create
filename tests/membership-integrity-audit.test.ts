import { afterEach, expect, test } from 'bun:test';
import { existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { initMember, readCollection } from '../src/collection.ts';
import { historyCommand } from '../src/history.ts';
import { CLI, gitEnv } from './helpers.ts';
import { Refusal } from '../src/refusal.ts';

const AT = '2026-11-25T09:12:04Z';
const RECORD = '{"schema":"rig-create/collection@0","name":"example","members":[]}\n';
const roots: string[] = [];

function fixture(record: string | Buffer = RECORD): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'membership-audit-')));
  roots.push(dir);
  writeFileSync(join(dir, 'collection.json'), record);
  return dir;
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function withGitFixture<T>(dir: string, script: string, run: () => T): T {
  const bin = join(dir, 'bin');
  mkdirSync(bin);
  writeFileSync(join(bin, 'git'), `#!/bin/sh
while [ "$1" = "--literal-pathspecs" ] || [ "$1" = "--no-optional-locks" ]; do shift; done
${script}
`, { mode: 0o755 });
  const previous = process.env.PATH;
  process.env.PATH = bin + delimiter + previous;
  try { return run(); }
  finally {
    if (previous === undefined) delete process.env.PATH;
    else process.env.PATH = previous;
  }
}

function refusal(action: () => unknown, code: string, detail: string, exit = 1): void {
  try {
    action();
  } catch (error) {
    expect(error).toBeInstanceOf(Refusal);
    expect(error).toMatchObject({ code, exitCode: exit, message: expect.stringContaining(detail) });
    return;
  }
  throw new Error(`expected ${code}`);
}

const escapedMembers = JSON.stringify('member').slice(0, -1) + '\\u0073"';
const recordWithInvalidUtf8 = Buffer.concat([
  Buffer.from('{"schema":"rig-create/collection@0","name":"example","members":[],"note":"'),
  Buffer.from([0xff]),
  Buffer.from('"}\n'),
]);

test.each([
  ['duplicate keys', '{"members":[{"name":"old"}],' + RECORD.slice(1), 'duplicate JSON keys'],
  ['escaped duplicate keys', '{' + escapedMembers + ':[{"name":"old"}],' + RECORD.slice(1), 'duplicate JSON keys'],
  ['invalid UTF-8', recordWithInvalidUtf8, 'collection.json:'],
  ['rounded integer', '{"note":9007199254740993,' + RECORD.slice(1), 'integer would change'],
  ['float overflow', '{"note":1e400,' + RECORD.slice(1), 'finite JSON range'],
] as const)('collection reader and member writer refuse %s without changing bytes', (_label, record, detail) => {
  const dir = fixture(record);
  const file = join(dir, 'collection.json');
  const before = readFileSync(file);
  refusal(() => readCollection(dir), 'INIT_NOT_A_COLLECTION', detail);
  refusal(() => initMember(dir, 'new', new Date(AT)), 'INIT_NOT_A_COLLECTION', detail);
  expect(readFileSync(file)).toEqual(before);
  expect(readdirSync(dir)).toEqual(['collection.json']);
});

test('member writer refuses a singleton object in members instead of dropping it', () => {
  const record = RECORD.replace('[]', '{"name":"old","project":"members/old/project.json"}');
  const dir = fixture(record);
  refusal(() => initMember(dir, 'new', new Date(AT)), 'INIT_NOT_A_COLLECTION', 'members as a JSON array');
  expect(readFileSync(join(dir, 'collection.json'), 'utf8')).toBe(record);
  expect(readdirSync(dir)).toEqual(['collection.json']);
});

test('escaped string data, own prototype-named keys and a one-member array survive registration', () => {
  const note = String.fromCharCode(0xd800) + '\0';
  const record = `{"__proto__":{"kept":true},"constructor":7,"note":${JSON.stringify(note)},` + RECORD.slice(1);
  const dir = fixture(record);
  withGitFixture(dir, 'exit 1', () => {
    expect(initMember(dir, 'new', new Date(AT)).commit).toBeNull();
  });
  const after = readCollection(dir);
  expect(Object.hasOwn(after, '__proto__')).toBe(true);
  expect(after['__proto__']).toEqual({ kept: true });
  expect(after['constructor']).toBe(7);
  expect(after.note).toBe(note);
  expect(after.members).toEqual([{ name: 'new', project: 'members/new/project.json', input: null, note: null }]);
});

test('a symlinked collection record cannot supply or receive a registration', () => {
  const dir = fixture();
  const outside = fixture();
  const file = join(dir, 'collection.json');
  const target = join(outside, 'collection.json');
  rmSync(file);
  symlinkSync(target, file);
  refusal(() => readCollection(dir), 'INIT_NOT_A_COLLECTION', 'regular file');
  refusal(() => initMember(dir, 'new', new Date(AT)), 'INIT_NOT_A_COLLECTION', 'regular file');
  expect(lstatSync(file).isSymbolicLink()).toBe(true);
  expect(readFileSync(target, 'utf8')).toBe(RECORD);
});

test('a symlinked members parent cannot receive member files', () => {
  const dir = fixture();
  const outside = fixture();
  symlinkSync(outside, join(dir, 'members'));
  withGitFixture(dir, 'exit 1', () => {
    refusal(() => initMember(dir, 'new', new Date(AT)), 'INIT_NOT_A_COLLECTION', 'ordinary members directory');
  });
  expect(readdirSync(outside)).toEqual(['collection.json']);
  expect(readFileSync(join(dir, 'collection.json'), 'utf8')).toBe(RECORD);
});

test('a dangling member entry gets the usual occupied-path refusal', () => {
  const dir = fixture();
  const parent = join(dir, 'members');
  mkdirSync(parent);
  symlinkSync('missing', join(parent, 'new'));
  withGitFixture(dir, 'exit 1', () => {
    refusal(() => initMember(dir, 'new', new Date(AT)), 'INIT_MEMBER_EXISTS', 'already exists');
  });
  expect(readFileSync(join(dir, 'collection.json'), 'utf8')).toBe(RECORD);
  expect(lstatSync(join(parent, 'new')).isSymbolicLink()).toBe(true);
});

test('member registration replaces the record without changing another hardlink', () => {
  const dir = fixture();
  const alias = join(dir, 'other.json');
  linkSync(join(dir, 'collection.json'), alias);
  withGitFixture(dir, 'exit 1', () => initMember(dir, 'new', new Date(AT)));
  expect(readFileSync(alias, 'utf8')).toBe(RECORD);
  expect(readCollection(dir).members).toHaveLength(1);
});

test('a record swapped after the Git probe does not receive a stale registration', () => {
  const dir = fixture();
  mkdirSync(join(dir, 'members'));
  const concurrent = RECORD.replace('"example"', '"concurrent"');
  writeFileSync(join(dir, 'concurrent.json'), concurrent);
  const result = withGitFixture(dir, `
case "$1" in
  rev-parse) printf 'true\\n' ;;
  status) mv concurrent.json collection.json ;;
esac
`, () => Bun.spawnSync([process.execPath, '--eval', `
import { initMember } from './src/collection.ts';
import { CLI, gitEnv } from './helpers.ts';
import { Refusal } from './src/refusal.ts';
try { initMember(process.argv[1], 'new', new Date(process.argv[2])); }
catch (error) {
  if (!(error instanceof Refusal)) throw error;
  console.log(JSON.stringify({ code: error.code, message: error.message }));
  process.exit(error.exitCode);
}
`, dir, AT], { cwd: join(import.meta.dir, '..'), env: { ...process.env } }));
  expect(result.exitCode).toBe(1);
  expect(JSON.parse(result.stdout.toString())).toMatchObject({
    code: 'INIT_COLLECTION_DIRTY', message: expect.stringContaining('changed while registering'),
  });
  expect(readFileSync(join(dir, 'collection.json'), 'utf8')).toBe(concurrent);
  expect(readdirSync(join(dir, 'members'))).toEqual([]);
  expect(existsSync(join(dir, 'collection.json.pin.lock'))).toBe(false);
});

function historyFixture<T>(
  dir: string,
  changed: string | Buffer,
  message: string,
  specsMode: '040000 tree' | '120000 blob',
  read: () => T,
): T {
  const sha = 'a'.repeat(40);
  writeFileSync(join(dir, '.git'), 'gitdir: ../worktree-metadata\n');
  writeFileSync(join(dir, 'history-log'), [sha, sha.slice(0, 8), AT, '', message, ''].join('\0'));
  writeFileSync(join(dir, 'history-changed'), changed);
  writeFileSync(join(dir, 'history-tree'), [
    `${specsMode} ${sha}\tspecs`, `040000 tree ${sha}\toutputs/parts`, '',
  ].join('\0'));
  writeFileSync(join(dir, 'history-tree-names'), 'specs\0outputs/parts\0');
  return withGitFixture(dir, `
case "$1" in
  rev-parse) if [ "$2" = "--show-toplevel" ]; then pwd; else printf '%s\\n' '${sha}'; fi ;;
  log) cat history-log ;;
  diff-tree) cat history-changed ;;
  ls-tree)
    if [ "$3" = "--name-only" ]; then cat history-tree-names; else cat history-tree; fi ;;
  *) exit 192 ;;
esac
`, read);
}

function stepMessage(path: string): string {
  return [
    'input add: note', '', 'writer: rig-create input add', 'command: input add',
    `changed: ${path} 0123456789ab`, 'stale: none', 'create: @rig-c/create 3.0.0',
  ].join('\n');
}

test.each(['040000 tree', '120000 blob'] as const)('history offers a back command only for real trees (specs is %s)', mode => {
  const dir = fixture();
  const result = historyFixture(dir, 'inputs/note\0', stepMessage('inputs/note'), mode, () => historyCommand([dir, '--json']));
  expect(result).toMatchObject({ exit: 0 });
  const back = mode === '040000 tree' ? expect.stringContaining('checkout aaaaaaaa -- specs outputs/parts') : null;
  expect(JSON.parse(result.stdout)).toEqual([expect.objectContaining({ command: 'input add', back })]);
});

test.each([true, false])('history keeps an actual replacement character distinct from invalid Git pathname bytes (%s)', valid => {
  const dir = fixture();
  const replacement = String.fromCharCode(0xfffd);
  const changed = valid ? `inputs/note-${replacement}\0` : Buffer.concat([Buffer.from('inputs/note-'), Buffer.from([0xff, 0])]);
  const result = historyFixture(dir, changed, stepMessage(`inputs/note-${replacement}`), '040000 tree',
    () => historyCommand([dir, '--json']));
  if (valid) expect(JSON.parse(result.stdout)).toEqual([expect.objectContaining({ command: 'input add' })]);
  else expect(result).toMatchObject({ exit: 0, stdout: '', stderr: expect.stringContaining('WARN PROJECT_NOT_IN_GIT:') });
});

test('history still lists an old publication with unverified attribution', () => {
  const dir = fixture();
  const subject = 'publish: current parts 0123456789ab';
  const result = historyFixture(dir, 'outputs/parts/old.json\0', subject, '040000 tree', () => historyCommand([dir, '--json']));
  expect(JSON.parse(result.stdout)).toEqual([expect.objectContaining({ subject, attribution: 'unverified' })]);
});

test('baseline rejects an operator that becomes empty before any project writer runs', () => {
  const dir = fixture();
  refusal(() => historyCommand(['baseline', dir, '--by', '\0']), 'HISTORY_USAGE', '--by <operator>', 2);
  expect(readdirSync(dir)).toEqual(['collection.json']);
});

test('member registration and history operate on one collection Git work tree', () => {
  const dir = join(fixture(), 'collection');
  const env = gitEnv({ name: 'Fixture', email: 'fixture@example.test' });
  const invoke = (...cmd: string[]) => {
    const result = Bun.spawnSync(cmd, { env });
    expect({ exit: result.exitCode, stderr: result.stderr.toString() }).toEqual({ exit: 0, stderr: '' });
    return result.stdout.toString().trim();
  };
  invoke(process.execPath, CLI, 'init', '--collection', dir, '--no-install');
  invoke(process.execPath, CLI, 'init', '--member', dir, 'first');
  const member = join(dir, 'members', 'first');
  const git = (...args: string[]) => invoke('git', '-C', member, ...args);
  expect(git('status', '--porcelain')).toBe('');
  expect(git('rev-parse', '--show-toplevel')).toBe(dir);
  expect(git('ls-files', 'project.json')).toBe('project.json');
  for (const folder of ['specs', 'outputs/parts']) {
    mkdirSync(join(member, folder), { recursive: true });
    writeFileSync(join(member, folder, 'sample'), 'data');
  }
  git('add', '-f', '--', 'specs/sample', 'outputs/parts/sample');
  git('commit', '-q', '-m', 'publish: current parts 0123456789ab');
  const entries = JSON.parse(invoke(process.execPath, CLI, 'history', member, '--json'));
  expect(entries).toEqual([expect.objectContaining({
    sha: git('rev-parse', 'HEAD'), attribution: 'unverified', back: expect.stringContaining('-- specs outputs/parts'),
  })]);
});
