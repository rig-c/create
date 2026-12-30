import { afterAll, expect, test } from 'bun:test';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { main } from '../src/cli.ts';
import { DEFAULT_COLLECTION_BINDING_PATH, collectionBindingCommand, writeCollectionBinding } from '../src/collection-binding.ts';
import { acquireJobLock, jobHash } from '../src/job-outbox.ts';
import { type JsonObject } from '../src/templates.ts';
import { TEST_NOW } from './clock.ts';
import { arr, obj } from './fixtures.ts';
import { installStrictReads, uninstallStrictReads } from './strict-reads.ts';
import { saveJson, snapshot, memberFixture } from './collection-binding-fixture.ts';

installStrictReads();
afterAll(uninstallStrictReads);

test('writer validation failure preserves both project.json and existing binding file byte-for-byte', () => {
  const { collectionFile, memberRoot } = memberFixture('interview');
  // 1. Write initial valid binding
  writeCollectionBinding(memberRoot, { now: TEST_NOW });
  const bindingFile = join(memberRoot, DEFAULT_COLLECTION_BINDING_PATH);
  const initialBindingBytes = readFileSync(bindingFile);

  // 2. Update ../../collection.json (so a re-bind would produce new binding bytes)
  // AND plant a check refusal in project.json (malformed signoff).
  const collection = JSON.parse(readFileSync(collectionFile, 'utf8')) as JsonObject;
  collection.title = 'Updated Harbour Title';
  saveJson(collectionFile, collection);

  const project = JSON.parse(readFileSync(join(memberRoot, 'project.json'), 'utf8')) as JsonObject;
  project.signoffs = [{ stage: 'interview' }]; // Missing `by`, `at`, `verbatim` -> SIGNOFF_MALFORMED
  saveJson(join(memberRoot, 'project.json'), project);
  const plantedProjectBytes = readFileSync(join(memberRoot, 'project.json'));

  expect(() => collectionBindingCommand([memberRoot], TEST_NOW)).toThrow(
    expect.objectContaining({ code: 'SIGNOFF_MALFORMED' }),
  );

  // Both project.json and the pre-existing binding file must remain byte-identical!
  expect(readFileSync(join(memberRoot, 'project.json'))).toEqual(plantedProjectBytes);
  expect(readFileSync(bindingFile)).toEqual(initialBindingBytes);

  // 3. Also verify when no prior binding file existed in a custom subdirectory:
  // a failed write leaves no file and removes any newly created parent directory.
  const customSubdir = join(memberRoot, 'evidence', 'nested-custom');
  expect(existsSync(customSubdir)).toBe(false);
  expect(() => collectionBindingCommand([memberRoot, '--out', 'evidence/nested-custom/binding.json'], TEST_NOW)).toThrow(
    expect.objectContaining({ code: 'SIGNOFF_MALFORMED' }),
  );
  expect(existsSync(customSubdir)).toBe(false);
  expect(readFileSync(join(memberRoot, 'project.json'))).toEqual(plantedProjectBytes);
});

test.each([
  ['parent traversal', '../collection-binding.json'],
  ['inner traversal', 'evidence/../collection-binding.json'],
  ['ignored derived root', 'derived/collection-binding.json'],
  ['ignored outputs root', 'outputs/collection-binding.json'],
  ['ignored node_modules root', 'node_modules/collection-binding.json'],
  ['ignored .rig-create-review root', '.rig-create-review/collection-binding.json'],
  ['hidden segment', 'evidence/.hidden.json'],
  ['non-json extension', 'evidence/collection-binding.txt'],
  ['reserved project.json', 'project.json'],
])('unsafe --out path (%s: %s) refuses COLLECTION_BINDING_PATH_INVALID', (_label, badPath) => {
  const { memberRoot } = memberFixture('interview');
  const before = snapshot(memberRoot);
  expect(() => collectionBindingCommand([memberRoot, '--out', badPath], TEST_NOW)).toThrow(
    expect.objectContaining({ code: 'COLLECTION_BINDING_PATH_INVALID' }),
  );
  expect(snapshot(memberRoot)).toEqual(before);
});

test('symlinked binding file, parent directory, or member directory refuses COLLECTION_BINDING_PATH_INVALID without touching target', () => {
  const { container, memberRoot } = memberFixture('interview');
  const outsideTarget = join(container, 'outside-target.json');
  writeFileSync(outsideTarget, '{"untouched":true}\n');
  const outsideBytes = readFileSync(outsideTarget);

  // 1. Symlink at destination file
  symlinkSync(outsideTarget, join(memberRoot, DEFAULT_COLLECTION_BINDING_PATH));
  expect(() => collectionBindingCommand([memberRoot], TEST_NOW)).toThrow(
    expect.objectContaining({ code: 'COLLECTION_BINDING_PATH_INVALID' }),
  );
  expect(readFileSync(outsideTarget)).toEqual(outsideBytes);
  rmSync(join(memberRoot, DEFAULT_COLLECTION_BINDING_PATH));

  // 2. Symlink at parent directory
  const outsideDir = join(container, 'outside-dir');
  mkdirSync(outsideDir);
  symlinkSync(outsideDir, join(memberRoot, 'evidence', 'linked'));
  expect(() => collectionBindingCommand([memberRoot, '--out', 'evidence/linked/binding.json'], TEST_NOW)).toThrow(
    expect.objectContaining({ code: 'COLLECTION_BINDING_PATH_INVALID' }),
  );
  expect(readdirSync(outsideDir)).toEqual([]);
  rmSync(join(memberRoot, 'evidence', 'linked'));

  // 3. Symlink at member root itself
  const symlinkMember = join(container, 'members', 'linked-hero');
  symlinkSync(memberRoot, symlinkMember);
  expect(() => collectionBindingCommand([symlinkMember], TEST_NOW)).toThrow(
    expect.objectContaining({ code: 'COLLECTION_BINDING_PATH_INVALID' }),
  );
});

test('project.collection and member name mismatches refuse COLLECTION_BINDING_MEMBER_MISMATCH', () => {
  const { collectionFile, memberRoot } = memberFixture('interview');

  // 1. project.collection mismatch
  const project = JSON.parse(readFileSync(join(memberRoot, 'project.json'), 'utf8')) as JsonObject;
  project.collection = 'wrong-collection';
  saveJson(join(memberRoot, 'project.json'), project);
  const before1 = snapshot(memberRoot);
  expect(() => collectionBindingCommand([memberRoot], TEST_NOW)).toThrow(
    expect.objectContaining({ code: 'COLLECTION_BINDING_MEMBER_MISMATCH' }),
  );
  expect(snapshot(memberRoot)).toEqual(before1);

  // 2. project.name mismatch with member folder
  delete project.collection;
  project.name = 'someone-else';
  saveJson(join(memberRoot, 'project.json'), project);
  const before2 = snapshot(memberRoot);
  expect(() => collectionBindingCommand([memberRoot], TEST_NOW)).toThrow(
    expect.objectContaining({ code: 'COLLECTION_BINDING_MEMBER_MISMATCH' }),
  );
  expect(snapshot(memberRoot)).toEqual(before2);

  // 3. Member not listed in collection.json members[]
  project.name = 'hero';
  saveJson(join(memberRoot, 'project.json'), project);
  const collection = JSON.parse(readFileSync(collectionFile, 'utf8')) as JsonObject;
  collection.members = [{ name: 'other', project: 'members/other/project.json', input: null, note: null }];
  saveJson(collectionFile, collection);
  const before3 = snapshot(memberRoot);
  expect(() => collectionBindingCommand([memberRoot], TEST_NOW)).toThrow(
    expect.objectContaining({ code: 'COLLECTION_BINDING_MEMBER_MISMATCH' }),
  );
  expect(snapshot(memberRoot)).toEqual(before3);
});

test('shared write lock is acquired before reading records so concurrent writer updates are preserved under contention', () => {
  const { collectionFile, memberRoot } = memberFixture('interview');
  let releaseCompeting: (() => void) | null = null;
  let contentions = 0;

  const result = writeCollectionBinding(memberRoot, {
    now: TEST_NOW,
    waitMs: 500,
    hooks: {
      beforeLock: () => {
        // Competing writer holds the shared lock before writeCollectionBinding reads anything
        releaseCompeting = acquireJobLock(memberRoot, true);
      },
      onContention: () => {
        contentions += 1;
        // Competing writer mutates both project.json and collection.json while holding the lock, then releases
        const project = JSON.parse(readFileSync(join(memberRoot, 'project.json'), 'utf8')) as JsonObject;
        project.notes = [...arr(project.notes), 'concurrent-writer-note'];
        saveJson(join(memberRoot, 'project.json'), project);

        const collection = JSON.parse(readFileSync(collectionFile, 'utf8')) as JsonObject;
        collection.title = 'Concurrent Collection Title';
        saveJson(collectionFile, collection);

        releaseCompeting?.();
        releaseCompeting = null;
      },
    },
  });

  expect(contentions).toBe(1);
  const updatedProject = JSON.parse(readFileSync(join(memberRoot, 'project.json'), 'utf8')) as JsonObject;
  expect(updatedProject.notes).toContain('concurrent-writer-note');
  expect(result.binding.collection_sha256).toBe(jobHash(readFileSync(collectionFile)));
  expect(obj(updatedProject.collection_binding).collection_sha256).toBe(result.binding.collection_sha256);
  expect(existsSync(join(memberRoot, '.rig-create-job-write.lock'))).toBe(false);

  // Unreleased lock refuses JOB_WRITE_BUSY without mutating memberRoot (including directory metadata)
  const holdRelease = acquireJobLock(memberRoot, true)!;
  try {
    const beforeBusy = snapshot(memberRoot);
    expect(() => writeCollectionBinding(memberRoot, { now: TEST_NOW, waitMs: 25 })).toThrow(
      expect.objectContaining({ code: 'JOB_WRITE_BUSY' }),
    );
    expect(snapshot(memberRoot)).toEqual(beforeBusy);
  } finally {
    holdRelease();
  }
});

test('cli --help exposes collection-binding usage and options', () => {
  const chunks: string[] = [];
  const origWrite = process.stdout.write.bind(process.stdout);
  process.stdout.write = ((chunk: string | Uint8Array): boolean => {
    chunks.push(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'));
    return true;
  }) as typeof process.stdout.write;
  try {
    expect(main(['--help'], TEST_NOW)).toBe(0);
  } finally {
    process.stdout.write = origWrite;
  }
  const helpText = chunks.join('');
  expect(helpText).toContain('rig-create collection-binding [<member dir>] [--out <path>]');
  expect(helpText).toContain('collection-binding:');
});

test.each(['collection', 'name'] as const)('#1702 rebinding refuses a changed member %s and preserves the prior binding', field => {
  const { memberRoot } = memberFixture();
  writeCollectionBinding(memberRoot, { now: TEST_NOW });
  const file = join(memberRoot, 'project.json');
  const binding = join(memberRoot, DEFAULT_COLLECTION_BINDING_PATH);
  const project = JSON.parse(readFileSync(file, 'utf8')) as JsonObject;
  project[field] = 'unrelated-member';
  saveJson(file, project);
  const before = readFileSync(file);
  const prior = readFileSync(binding);
  expect(() => collectionBindingCommand([memberRoot], TEST_NOW)).toThrow(
    expect.objectContaining({ code: 'COLLECTION_BINDING_MEMBER_MISMATCH' }),
  );
  expect(readFileSync(file)).toEqual(before);
  expect(readFileSync(binding)).toEqual(prior);
});
