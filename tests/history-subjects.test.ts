import { expect, test } from 'bun:test';
import { readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { shortHistoryId, toolListSubject, toolSubject } from '../src/history-subjects.ts';
import { gitEnv, tempDir } from './helpers.ts';
import { commitToolWrite } from '../src/project-step-commit.ts';
import { git, put } from './history-subjects-fixture.ts';

test('#1177 history subject formatters clamp cleanly at 72 chars, preserve prefixes/suffixes, and shorten UUID/hex ids', () => {
  expect(shortHistoryId('062f0e71-4a2b-41d4-a716-446655440000')).toBe('062f0e71');
  expect(shortHistoryId('aa036e01'.repeat(8))).toBe('aa036e01');
  expect(shortHistoryId('act-comment-1')).toBe('act-comment-1');
  expect(shortHistoryId('custom-identifier-longer-than-sixteen')).toBe('custom-identi...');

  expect(() => toolSubject('advance', '  \n\t  ')).toThrow(/missing history subject detail/);
  expect(toolSubject('interview-answer', 'post_composition = orbit_zoom', ' (relayed)'))
    .toBe('interview-answer: post_composition = orbit_zoom (relayed)');

  const clamped = toolSubject('interview-options', `post_composition (${'very-long-option-set-id-'.repeat(4)}\uD83D\uDE00)`, ' (relayed)');
  expect(clamped.length).toBeLessThanOrEqual(72);
  expect(clamped.startsWith('interview-options: ')).toBe(true);
  expect(clamped.endsWith(' (relayed)')).toBe(true);

  const list = toolListSubject(
    'packages upgrade',
    '',
    ['@rig-c/core 3.11.0', '@rig-c/create 2.2.0', '@rig-c/parts 2.63.1', '@rig-c/review 5.0.0'],
    ' (rehearsal)',
  );
  expect(list.length).toBeLessThanOrEqual(72);
  expect(list.startsWith('packages upgrade: @rig-c/core 3.11.0')).toBe(true);
  expect(list.endsWith('(+3) (rehearsal)')).toBe(true);
});

test.each(['ledger:  ', 'restart: reset'])('#1702 rejects an empty or unrelated ledger history subject "%s"', subject => {
  const dir = realpathSync(tempDir());
  const repo = { dir, env: gitEnv({ name: 'Writer', email: 'writer@example.test' }) };
  git(repo, 'init', '-q');
  const path = put(dir, 'project.json', '{}\n');
  git(repo, 'add', path);
  git(repo, 'commit', '-qm', 'initial');
  const head = git(repo, 'rev-parse', 'HEAD');
  const before = readFileSync(join(dir, path));
  put(dir, path, '{"fix_ledger":[]}\n');
  expect(() => commitToolWrite(dir, 'ledger', [path], before, subject)).toThrow(
    expect.objectContaining({ code: 'PROJECT_COMMIT_FAILED', message: expect.stringContaining('expected commit subject') }),
  );
  expect(readFileSync(join(dir, path))).toEqual(before);
  expect(git(repo, 'rev-parse', 'HEAD')).toBe(head);
  expect(git(repo, 'status', '--porcelain')).toBe('');
});
