import { expect, spyOn, test } from 'bun:test';
import * as fs from 'node:fs';
import { join } from 'node:path';
import { tempDir, treeDigest } from './helpers.ts';

test('treeDigest skips a maintenance lock removed between listing and stat', () => {
  const root = tempDir();
  const objects = join(root, '.git/objects');
  const lock = join(objects, 'maintenance.lock');
  fs.mkdirSync(objects, { recursive: true });
  fs.writeFileSync(join(root, 'project.json'), '{}');
  const withoutLock = treeDigest(root);
  fs.writeFileSync(lock, 'maintenance');

  const treeFs: { statSync(path: fs.PathLike): fs.Stats } = fs;
  const originalStat = treeFs.statSync;
  const stat = spyOn(treeFs, 'statSync').mockImplementation(path => {
    if (path === lock) fs.unlinkSync(lock);
    return originalStat(path);
  });
  try {
    expect(treeDigest(root)).toEqual(withoutLock);
    expect(fs.existsSync(lock)).toBe(false);
  } finally {
    stat.mockRestore();
  }
});

test('treeDigest detects changes to the git index and branch ref', () => {
  const root = tempDir();
  const ref = join(root, '.git/refs/heads/main');
  const index = join(root, '.git/index');
  fs.mkdirSync(join(root, '.git/refs/heads'), { recursive: true });
  fs.writeFileSync(index, 'original index');
  fs.writeFileSync(ref, 'original commit');

  const before = treeDigest(root);
  fs.writeFileSync(index, 'changed index');
  const staged = treeDigest(root);
  expect(staged.get('.git/index')).not.toBe(before.get('.git/index'));
  expect(staged.get('.git/refs/heads/main')).toBe(before.get('.git/refs/heads/main'));

  fs.writeFileSync(ref, 'changed commit');
  const committed = treeDigest(root);
  expect(committed.get('.git/refs/heads/main')).not.toBe(staged.get('.git/refs/heads/main'));
  expect(committed.get('.git/index')).toBe(staged.get('.git/index'));
});
