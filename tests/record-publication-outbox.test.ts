import { expect, test } from 'bun:test';
import { cpSync, chmodSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { checkProject } from '../src/check.ts';
import { interviewCommand } from '../src/interview.ts';
import { readRecordPublished } from '../src/job-publication.ts';
import { jobPrivateRoot } from '../src/job-outbox.ts';
import { TEST_NOW } from './clock.ts';
import { pending, request, snapshot, rejectsUnchanged } from './record-publication-fixture.ts';

test('pending plan reads the signoff answer evidence and declares no subjects', () => {
  const { root } = pending('plan-approved');
  const input = { ...request(root), result: { kind: 'plan' as const } };
  const before = snapshot(root);
  const context = readRecordPublished(input, TEST_NOW);
  expect(context.subjects).toEqual([]);
  expect(context.plan?.steps.length).toBeGreaterThan(0);
  expect(context.files.some(file => file.path.includes('interview'))).toBe(true);
  expect(snapshot(root)).toEqual(before);
  expect(context.plan).not.toBeNull();
});

test.each(['intent', 'pending'])('existing %s outbox and another live owner lock remain byte and metadata identical', phase => {
  const { root } = pending();
  const outbox = join(jobPrivateRoot(root), 'outbox');
  mkdirSync(outbox, { recursive: true, mode: 0o700 });
  const input = request(root);
  const entry = { schema: 'rig-create/job-pending@1', root, id: 'a'.repeat(64), recordHash: input.record.sha256,
    versionHash: 'b'.repeat(64), result: { path: 'missing.json', selector: { kind: 'rig', version: 999 } }, identity: {}, phase };
  writeFileSync(join(outbox, `${entry.id}.json`), JSON.stringify(entry), { mode: 0o600 });
  const lock = join(root, '.rig-create-job-write.lock');
  mkdirSync(lock);
  // A separate live process owns the lock until the synchronous reader returns.
  const owner = Bun.spawn([process.execPath, '-e', 'setInterval(() => {}, 1000)'], { stdout: 'ignore', stderr: 'ignore' });
  writeFileSync(join(lock, `${owner.pid}-00000000-0000-0000-0000-000000000000`), '');
  try {
    const before = snapshot(root);
    if (phase === 'intent') readRecordPublished(input, TEST_NOW);
    else rejectsUnchanged(input);
    expect(snapshot(root)).toEqual(before);
  } finally { owner.kill(); }
});

test('default check still recovers an uncommitted intent while readOnly leaves it retained', () => {
  const { root } = pending();
  const outbox = join(jobPrivateRoot(root), 'outbox');
  mkdirSync(outbox, { recursive: true, mode: 0o700 });
  const entry = { schema: 'rig-create/job-pending@1', root, id: 'a'.repeat(64), recordHash: request(root).record.sha256,
    versionHash: 'b'.repeat(64), result: { path: 'missing.json', selector: { kind: 'rig', version: 999 } }, identity: {}, phase: 'intent' };
  const file = join(outbox, `${entry.id}.json`);
  writeFileSync(file, JSON.stringify(entry), { mode: 0o600 });
  const before = snapshot(root);
  checkProject(root, undefined, { now: TEST_NOW, readOnly: true });
  expect(snapshot(root)).toEqual(before);
  const record = readFileSync(join(root, 'project.json'));
  checkProject(root, undefined, { now: TEST_NOW });
  expect(readdirSync(outbox)).toEqual([]);
  expect(JSON.parse(readFileSync(join(jobPrivateRoot(root), 'discarded-intents.jsonl'), 'utf8')).event).toBe('intent-not-committed');
  expect(readFileSync(join(root, 'project.json'))).toEqual(record);
});

test('#656 read-only interview --check takes no writer lock on an existing outbox and still reports an invalid receipt', () => {
  const { root } = pending('plan-approved');
  const outbox = join(jobPrivateRoot(root), 'outbox');
  mkdirSync(outbox, { recursive: true, mode: 0o700 });
  const entry = { schema: 'rig-create/job-pending@1', root, id: 'a'.repeat(64), recordHash: request(root).record.sha256,
    versionHash: 'b'.repeat(64), result: { path: 'missing.json', selector: { kind: 'rig', version: 999 } }, identity: {}, phase: 'intent' };
  writeFileSync(join(outbox, `${entry.id}.json`), JSON.stringify(entry), { mode: 0o600 });
  chmodSync(root, 0o555);
  try {
    const before = snapshot(root);
    const checked = interviewCommand(['--check', root, '--json'], TEST_NOW);
    const report = JSON.parse(checked.stdout);
    expect(checked.exit).toBe(0);
    expect(report.ok).toBe(true);
    expect(report.holes).toBeUndefined();
    expect(snapshot(root)).toEqual(before);
  } finally {
    chmodSync(root, 0o700);
  }

  writeFileSync(join(outbox, `${'c'.repeat(64)}.json`), '{"schema":"malformed"}\n', { mode: 0o600 });
  chmodSync(root, 0o555);
  try {
    const beforeInvalid = snapshot(root);
    const invalid = interviewCommand(['--check', root, '--json'], TEST_NOW);
    const report = JSON.parse(invalid.stdout);
    expect(invalid.exit).toBe(1);
    expect(report.ok).toBe(false);
    expect(report.holes).toEqual([
      expect.objectContaining({ code: 'JOB_OUTBOX_INVALID', path: 'project.json' }),
    ]);
    expect(snapshot(root)).toEqual(beforeInvalid);
  } finally {
    chmodSync(root, 0o700);
  }
});

test('external collection evidence refuses by code and preserves the entire synthetic member tree', () => {
  const { root } = pending();
  const container = dirname(root);
  const member = join(container, 'members', 'synthetic');
  mkdirSync(dirname(member), { recursive: true });
  cpSync(root, member, { recursive: true });
  writeFileSync(join(container, 'collection.json'), JSON.stringify({ name: 'synthetic' }));
  const before = snapshot(container);
  rejectsUnchanged(request(member), 'JOB_RECORD_COLLECTION_EXTERNAL');
  expect(snapshot(container)).toEqual(before);
});
