import { expect, test } from 'bun:test';
import { freshProjectRecord, GITIGNORE } from '../src/init.ts';
import { ownerChatFinding, readOwnerChat } from '../src/owner-chat.ts';
import { prepareOwnerChatCommit } from '../src/owner-chat-commit.ts';
import { mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fixture } from './fixtures.ts';
import { checkProject, TEST_NOW } from './clock.ts';
import { Refusal } from '../src/refusal.ts';
import type { JsonObject } from '../src/templates.ts';
import { cli, gitEnv, run, tempDir } from './helpers.ts';

const at='2026-11-15T01:00:00.000Z';
const valid: JsonObject={by:'user',at,said_at:'2026-11-15T09:59:59+09:00',relayed_by:'operator',source:'owner chat, relayed',verbatim:'Yes.\r\n'};
test('relayed owner metadata is checked by the same validator on stored records',()=>{
  expect(ownerChatFinding(valid,'signoffs[0]')).toBeUndefined();
  const dir=fixture(p=>{p.signoffs=[{...valid,stage:'interview',said_at:null}];});
  expect(checkProject(dir).refusals.some(f=>f.code==='OWNER_CHAT_INVALID')).toBe(true);
});
test.each(['said_at','relayed_by','verbatim','source','by','actId','act_id'])('malformed owner chat field %s is refused',field=>{
  const broken={...valid,[field]:field.startsWith('act')?'invented':field==='by'?'agent':''};
  const finding=ownerChatFinding(broken,'project.json.signoffs[0]');
  expect(finding?.code).toBe('OWNER_CHAT_INVALID');
  expect(finding?.message).toStartWith('project.json.signoffs[0]: ');
  expect(finding?.message).toContain(`\`${field}\``);
});
test.each([
  ['source not relay source', {...valid, source: 'manual'}, '`source`', ['`relayed_by`', '`said_at`', '`actId`']],
  ['words blank (verbatim)', {...valid, verbatim: '  \r\n'}, '`verbatim`', ['`by`', '`said_at`', '`relayed_by`']],
  ['words blank (owner_words)', {by:'user',at,said_at:'2026-11-15T00:59:59Z',relayed_by:'operator',source:'owner chat, relayed',owner_words:' \n'}, '`owner_words`', ['`by`', '`said_at`', '`relayed_by`']],
  ['by blank', {...valid, by: '   '}, '`by`', ['`verbatim`', '`said_at`', '`relayed_by`']],
  ['by is agent', {...valid, by: 'Agent'}, '`by` is agent', ['`verbatim`', '`said_at`', '`relayed_by`']],
  ['relayed_by blank', {...valid, relayed_by: ''}, '`relayed_by`', ['`by`', '`said_at`', '`verbatim`']],
  ['said_at not ISO', {...valid, said_at: '2026-11-15 00:59:59'}, '`said_at`', ['after the write time', '`relayed_by`', '`by`']],
  ['said_at not a calendar date', {...valid, said_at: '2026-13-40T00:59:59Z'}, '`said_at`', ['after the write time', '`relayed_by`', '`by`']],
  ['at not a date', {...valid, at: 'not-a-date'}, '`at`', ['after the write time', '`said_at`', '`relayed_by`']],
  ['said_at after at', {...valid, at: '2026-11-26T09:41:15.000Z', said_at: '2026-11-26T09:42:00Z'}, '`said_at` 2026-11-26T09:42:00Z is after the write time `at` 2026-11-26T09:41:15.000Z', ['`relayed_by`', '`verbatim`', '`actId`']],
  ['actId present', {...valid, actId: 'act-1'}, '`actId`', ['`act_id`', '`said_at`', '`relayed_by`']],
  ['act_id present', {...valid, act_id: 'act-1'}, '`act_id`', ['`actId`', '`said_at`', '`relayed_by`']],
] as const)('OWNER_CHAT_INVALID names the failed condition: %s', (_label, broken, expectedText, absentTexts) => {
  const path = 'project.json.signoffs[0]';
  const finding = ownerChatFinding(broken, path);
  expect(finding?.code).toBe('OWNER_CHAT_INVALID');
  expect(finding?.path).toBe(path);
  expect(finding?.message).toStartWith(`${path}: `);
  expect(finding?.message).toContain(expectedText);
  for (const absent of absentTexts) expect(finding?.message).not.toContain(absent);
});
test('OWNER_CHAT_INVALID names multiple failed conditions in a fixed order and readOwnerChat surfaces the message', () => {
  const path = 'project.json.signoffs';
  const broken: JsonObject = {
    ...valid,
    by: 'agent',
    at: '2026-11-26T09:41:15.000Z',
    said_at: '2026-11-26T09:42:00Z',
  };
  const finding = ownerChatFinding(broken, path);
  expect(finding?.code).toBe('OWNER_CHAT_INVALID');
  expect(finding?.message).toStartWith(`${path}: `);
  expect(finding?.message).toContain('`by` is agent');
  expect(finding?.message).toContain('`said_at` 2026-11-26T09:42:00Z is after the write time `at` 2026-11-26T09:41:15.000Z');
  expect(finding!.message.indexOf('`by`')).toBeLessThan(finding!.message.indexOf('`said_at`'));
  expect(finding?.message).not.toContain('`relayed_by`');

  const dir = fixture();
  const file = join(dir, 'words');
  writeFileSync(file, 'Yes.');
  expect(() => readOwnerChat({
    '--owner-chat': file,
    '--said-at': '2026-11-26T09:42:00Z',
    '--relayed-by': 'operator',
  }, 'user', Date.parse('2026-11-26T09:41:15.000Z'), path)).toThrow(expect.objectContaining({
    code: 'OWNER_CHAT_INVALID',
    message: expect.stringContaining('`said_at` 2026-11-26T09:42:00Z is after the write time `at` 2026-11-26T09:41:15.000Z'),
  }));
});
test('a required words file and explicit clock cannot fall back to stdin or write time',()=>{
  const dir=fixture();const file=join(dir,'words');writeFileSync(file,'Yes.');
  const before=readFileSync(join(dir,'project.json'));
  try{readOwnerChat({'--owner-chat':file,'--relayed-by':'operator'},'user',Date.parse(at),'project.json.signoffs');throw Error('accepted');}
  catch(error){expect((error as Refusal).code).toBe('OWNER_CHAT_INVALID');}
  expect(readFileSync(join(dir,'project.json'))).toEqual(before);
});

function seedChatRepo() {
  const outer = realpathSync(tempDir());
  const dir = join(outer, 'projects', 'project');
  mkdirSync(join(dir, 'evidence'), { recursive: true });
  writeFileSync(join(dir, '.gitignore'), `${GITIGNORE}/evidence/ignored.txt\n`);
  writeFileSync(join(dir, 'project.json'), `${JSON.stringify(freshProjectRecord('synthetic-owner-chat', TEST_NOW), null, 2)}\n`);
  const env = { ...gitEnv(), GIT_CONFIG_GLOBAL: '/dev/null' };
  const git = (...args: string[]) => run(['git', ...args], dir, env);
  expect(git('init', '-q').code).toBe(0);
  expect(git('add', '--', '.gitignore', 'project.json').code).toBe(0);
  expect(git('-c', 'user.name=Seed', '-c', 'user.email=seed@example.test', 'commit', '-qm', 'Seed project').code).toBe(0);
  return { dir, outer, env, git };
}

test('#1357 signoff commits cwd-relative words through a project root alias without configured Git identity', () => {
  const { dir, outer, env, git } = seedChatRepo();
  symlinkSync(join(outer, 'projects'), join(outer, 'alias'), 'dir');
  const paths = ['evidence/owner words.txt', 'project.json'];
  const words = '\uFEFFPause here. \r\n';
  writeFileSync(join(dir, paths[0]!), words);
  const args = ['signoff', 'paused', dir, '--by', 'owner', '--owner-chat', 'alias/project/evidence/owner words.txt',
    '--said-at', at, '--relayed-by', 'operator', '--json'];
  expect(git('config', 'user.name').code).toBe(1);
  expect(git('config', 'user.email').code).toBe(1);

  const before = readFileSync(join(dir, 'project.json'));
  expect(git('add', '--', paths[0]!).code).toBe(0);
  const status = git('status', '--porcelain').stdout;
  const refused = cli(args, outer, env);
  expect(refused.code).toBe(1);
  expect(refused.stderr).toContain('PROJECT_COMMIT_DIRTY');
  expect(readFileSync(join(dir, 'project.json'))).toEqual(before);
  expect(git('status', '--porcelain').stdout).toBe(status);
  expect(git('reset', '-q', 'HEAD', '--', paths[0]!).code).toBe(0);

  const signed = cli(args, outer, env);
  expect(signed).toMatchObject({ code: 0, stderr: '' });
  expect(JSON.parse(signed.stdout).verbatim).toBe(words);
  expect(git('show', '--format=', '--name-only', 'HEAD').stdout.trim().split('\n').sort()).toEqual(paths);
  expect(git('show', `HEAD:${paths[0]}`).stdout).toBe(words);
  expect(git('status', '--porcelain')).toMatchObject({ code: 0, stdout: '' });
});

test('#1357 chat retention excludes stdin, external, ignored and symlink inputs', () => {
  const { dir, outer } = seedChatRepo();
  const words = 'Keep these exact words.\n';
  const external = join(outer, 'external.txt');
  const local = join(dir, 'evidence/owner.txt');
  const ignored = join(dir, 'evidence/ignored.txt');
  const scratch = join(dir, 'scratch/owner.txt');
  mkdirSync(join(dir, 'scratch'));
  for (const file of [external, local, ignored, scratch]) writeFileSync(file, words);
  symlinkSync(local, join(dir, 'evidence/leaf.txt'));
  symlinkSync(join(dir, 'evidence'), join(dir, 'local-link'), 'dir');
  symlinkSync(outer, join(dir, 'external-link'), 'dir');
  symlinkSync(join(outer, 'projects'), join(outer, 'alias'), 'dir');
  symlinkSync(dir, join(dir, 'root-link'), 'dir');
  const excluded = [external, ignored, scratch, join(dir, 'evidence/leaf.txt'), join(dir, 'local-link/owner.txt'),
    `${dir}/local-link/../evidence/owner.txt`, join(dir, 'external-link/external.txt'), join(outer, 'alias/project/root-link/evidence/owner.txt')];
  const relay = (file: string) => readOwnerChat({ '--owner-chat': file, '--said-at': at, '--relayed-by': 'operator' }, 'owner', TEST_NOW, 'signoffs');

  for (const file of excluded) {
    const chat = relay(file);
    expect(chat?.owner_words).toBe(words);
    expect(prepareOwnerChatCommit(dir, file, chat)).toBeUndefined();
  }
  const chat = relay(local);
  expect(prepareOwnerChatCommit(dir, '-', chat)).toBeUndefined();
  const ownerInput = prepareOwnerChatCommit(dir, local, chat);
  expect(ownerInput?.path).toBe('evidence/owner.txt');
  expect(ownerInput?.unchanged()).toBe(true);
  writeFileSync(local, 'Edited after reading.\n');
  expect(ownerInput?.unchanged()).toBe(false);
  expect(() => prepareOwnerChatCommit(dir, local, chat)).toThrow(expect.objectContaining({ code: 'PROJECT_COMMIT_FAILED' }));
});
