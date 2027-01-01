import { afterEach, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  acknowledgePublication, enqueuePublication, jobHash, jobPrivateRoot, pendingPublicationHoles, pendingPublications,
  publicationVersionHash, readAcknowledgedPublication, reconcilePublication, writePrivateJson,
  type PublicationResult, type WriterBinding,
} from '../src/job-outbox.ts';

const roots: string[] = [];
const invalidReceipt = expect.objectContaining({ code: 'JOB_OUTBOX_INVALID' });
const invalidResult = expect.objectContaining({ code: 'JOB_PUBLICATION_INVALID' });
const draft = { path: 'review-draft.json', selector: { kind: 'draft', id: 'draft' } } as const;
const project = { owner: { language: 'en' }, drafts: [{ id: 'draft' }], versions: [{ n: 1, kind: 'rig' }] };

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function fixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'outbox-boundary-')));
  roots.push(root);
  const file = join(root, 'project.json');
  const bytes = Buffer.from(JSON.stringify(project));
  writeFileSync(file, bytes);
  const binding = { jobId: 'job', origin: 'http://127.0.0.1:12345', identity: { root } } as WriterBinding;
  const enqueue = (result: PublicationResult = draft, intentBytes?: Buffer) =>
    enqueuePublication(root, binding, result, intentBytes, undefined, { privateIgnoresChecked: true });
  const ack = join(jobPrivateRoot(root), 'acknowledged-publications', `${jobHash(JSON.stringify(['job', 'pub']))}.json`);
  return { root, file, bytes, enqueue, ack };
}

for (const [name, selector] of [
  ['unknown kind', { kind: 'unknown', version: 1 }],
  ['empty draft id', { kind: 'draft', id: '' }],
  ['unsafe numbered version', { kind: 'rig', version: 9007199254740992 }],
  ['missing source rig version', { kind: 'post', version: 1 }],
] as const) {
  test(`outbox refuses malformed selectors before writing (${name})`, () => {
    const { root, file, bytes, enqueue } = fixture();
    expect(() => enqueue({ ...draft, selector } as PublicationResult)).toThrow(invalidResult);
    expect(readFileSync(file)).toEqual(bytes);
    expect(existsSync(jobPrivateRoot(root))).toBe(false);
  });
}

for (const [name, path] of [
  ['empty', ''], ['NUL', 'review\0.json'], ['unpaired surrogate', `review${String.fromCharCode(0xd800)}.json`],
] as const) {
  test(`outbox refuses invalid result paths before writing (${name})`, () => {
    const { root, enqueue } = fixture();
    expect(() => enqueue({ ...draft, path })).toThrow(invalidResult);
    expect(existsSync(jobPrivateRoot(root))).toBe(false);
  });
}

test('inherited selector fields cannot stand in for stored own keys', () => {
  const { root, enqueue } = fixture();
  const selector = Object.create(draft.selector) as typeof draft.selector;
  expect(() => enqueue({ ...draft, selector })).toThrow(invalidResult);
  expect(existsSync(jobPrivateRoot(root))).toBe(false);
});

test('a partial failure object cannot turn a pending publication into a retireable failure', () => {
  const { root, enqueue } = fixture();
  const entry = enqueue();
  const pending = join(jobPrivateRoot(root), 'outbox', `${entry.id}.json`);
  writePrivateJson(pending, { ...entry, failure: { code: 'JOB_PUBLICATION_STALE' } });
  const retained = readFileSync(pending);
  expect(() => pendingPublications(root, true)).toThrow(invalidReceipt);
  expect(pendingPublicationHoles(root, true).map(hole => hole.code)).toEqual(['JOB_OUTBOX_INVALID']);
  expect(readFileSync(pending)).toEqual(retained);
});

test('an inconsistent record receipt cannot be reconciled as ordinary stale work', () => {
  const { root, enqueue } = fixture();
  const entry = enqueue({ kind: 'plan' });
  const pending = join(jobPrivateRoot(root), 'outbox', `${entry.id}.json`);
  writePrivateJson(pending, { ...entry, versionHash: 'a'.repeat(64) });
  expect(() => pendingPublications(root, true)).toThrow(invalidReceipt);
  expect(pendingPublicationHoles(root, true).map(hole => hole.code)).toEqual(['JOB_OUTBOX_INVALID']);
});

test('the current selector must agree with its pending record digest', () => {
  const { root, file, enqueue } = fixture();
  const bytes = JSON.stringify({ ...project, current: { parts: { files: [{ path: 'parts.json', sha256: 'b'.repeat(64) }] } } });
  writeFileSync(file, bytes);
  const entry = enqueue({ path: 'review-live.json', selector: { kind: 'current', output: 'parts', record: jobHash(bytes) } });
  const pending = join(jobPrivateRoot(root), 'outbox', `${entry.id}.json`);
  writePrivateJson(pending, { ...entry, result: { ...entry.result, selector: { ...entry.result.selector, record: 'a'.repeat(64) } } });
  expect(() => pendingPublications(root, true)).toThrow(invalidReceipt);
  expect(pendingPublicationHoles(root, true).map(hole => hole.code)).toEqual(['JOB_OUTBOX_INVALID']);
});

test('an acknowledgment with a malformed option-set result supplies no retained evidence', () => {
  const { ack, root, enqueue } = fixture();
  const entry = enqueue({ kind: 'option-set', questionId: 'question', setId: 'set' });
  acknowledgePublication(entry, 'pub', 1, 'request');
  const valid = readAcknowledgedPublication(root, 'job', 'pub')!;
  writePrivateJson(ack, { ...valid, result: { kind: 'option-set', questionId: 'question' } });
  const retained = readFileSync(ack);
  expect(() => readAcknowledgedPublication(root, 'job', 'pub')).toThrow(invalidReceipt);
  expect(readFileSync(ack)).toEqual(retained);
});

test('an overflow cannot alias a null field in a reserialized version digest', () => {
  const bytes = Buffer.from('{"drafts":[{"id":"draft","value":1e999}]}');
  expect(() => publicationVersionHash(bytes, draft)).toThrow(expect.objectContaining({ code: 'PROJECT_JSON_INVALID' }));
});

test('project hashing distinguishes valid unusual keys from malformed record bytes', () => {
  const invalidProject = expect.objectContaining({ code: 'PROJECT_JSON_INVALID' });
  for (const bytes of [
    Buffer.from('{"drafts":[],"dr\\u0061fts":[]}'),
    Buffer.from('{"ignored":NaN}'), Buffer.from('{"ignored":Infinity}'),
    Buffer.from([123, 34, 255, 34, 58, 48, 125]),
  ]) expect(() => publicationVersionHash(bytes, draft)).toThrow(invalidProject);

  const row = '{"id":"draft","__proto__":{"kind":"post"},"constructor":"literal"}';
  expect(publicationVersionHash(Buffer.from(`{"drafts":[${row}]}`), draft))
    .toBe(jobHash(`${JSON.stringify(JSON.parse(row), null, 2)}\n`));
});

test('version hashing for historical acts needs only a selector', () => {
  const { bytes } = fixture();
  const selector = { kind: 'rig', version: 1 } as const;
  const expected = jobHash(`${JSON.stringify(project.versions[0], null, 2)}\n`);
  expect(publicationVersionHash(bytes, { path: '', selector })).toBe(expected);
});

test('a dangling private root is unsafe even with no discoverable outbox', () => {
  const { root } = fixture();
  symlinkSync('missing', jobPrivateRoot(root));
  expect(pendingPublicationHoles(root, true).map(hole => hole.code)).toEqual(['JOB_OUTBOX_INVALID']);
  expect(() => readAcknowledgedPublication(root, 'job', 'pub'))
    .toThrow(expect.objectContaining({ code: 'JOB_PRIVATE_STORAGE_INVALID' }));
});

test('reconcile rebases surrounding edits but preserves a genuinely stale version receipt', async () => {
  const { root, file, enqueue } = fixture();
  const entry = enqueue();
  const pending = join(jobPrivateRoot(root), 'outbox', `${entry.id}.json`);
  const original = readFileSync(pending);
  writeFileSync(file, JSON.stringify({ ...project, drafts: [] }));
  expect(pendingPublicationHoles(root, true).map(hole => hole.code)).toEqual(['JOB_PUBLICATION_STALE']);
  const received: string[] = [];
  const publish = async (item: typeof entry) => { received.push(item.recordHash); };
  await expect(reconcilePublication(root, entry, publish)).rejects.toMatchObject({ code: 'JOB_PUBLICATION_STALE' });
  expect(received).toEqual([]);
  expect(readFileSync(pending)).toEqual(original);

  const edited = JSON.stringify({ ...project, note: 'surrounding edit' });
  writeFileSync(file, edited);
  await reconcilePublication(root, entry, publish);
  expect(received).toEqual([jobHash(edited)]);
  expect(pendingPublications(root)).toEqual([]);
  expect(readFileSync(file, 'utf8')).toBe(edited);
});

test('a rounded draft integer cannot share a version digest with a different record', () => {
  const bytes = Buffer.from('{"drafts":[{"id":"draft","value":9007199254740993}]}');
  expect(() => publicationVersionHash(bytes, draft)).toThrow(expect.objectContaining({ code: 'PROJECT_JSON_INVALID' }));
});

test('interrupted version lists give a named refusal instead of an absent or unreadable version', () => {
  const rig = { path: 'review.json', selector: { kind: 'rig', version: 1 } } as const;
  for (const bytes of ['{"drafts":{}}', '{"drafts":[null]}', '{"drafts":null}']) {
    expect(() => publicationVersionHash(Buffer.from(bytes), draft)).toThrow(invalidResult);
  }
  expect(() => publicationVersionHash(Buffer.from('{"versions":[null]}'), rig)).toThrow(invalidResult);
});

test.each(['{"drafts":null}', '{"drafts":[{}]}'])('recovery preserves intent for an interrupted draft list %s', broken => {
  const { root, file, enqueue } = fixture();
  const intent = Buffer.from(JSON.stringify({ ...project, drafts: [{ id: 'draft', next: true }] }));
  const entry = enqueue(draft, intent);
  const pending = join(jobPrivateRoot(root), 'outbox', `${entry.id}.json`);
  const retained = readFileSync(pending);
  writeFileSync(file, broken);
  expect(() => pendingPublications(root, true)).toThrow(invalidResult);
  expect(readFileSync(pending)).toEqual(retained);
});

test.each([
  { kind: 'rig', version: 1, rigVersion: 1 },
  { kind: 'post', version: 1, rigVersion: 2 },
  { kind: 'post', version: 2, rigVersion: 3 },
  { kind: 'draft', id: 'invalid id' },
])('writer rejects a selector Review cannot bind to its retained version %p', selector => {
  const { root, file, enqueue } = fixture();
  writeFileSync(file, JSON.stringify({ ...project, drafts: [{ id: 'invalid id' }],
    versions: [...project.versions, { n: 2, kind: 'post', rig_version: 1 }] }));
  expect(() => enqueue({ ...draft, selector } as PublicationResult)).toThrow(invalidResult);
  expect(existsSync(jobPrivateRoot(root))).toBe(false);
});

test('unknown result kinds cannot masquerade as a package', () => {
  const { root, enqueue } = fixture();
  const result = { ...draft, kind: 'unknown' };
  expect(() => enqueue(result)).toThrow(invalidResult);
  expect(existsSync(jobPrivateRoot(root))).toBe(false);
});

test.each(['{"current":null}', '{"current":{"parts":{"files":[]}}}'])('recovery preserves intent for an interrupted output %s', broken => {
  const { root, file, enqueue } = fixture();
  const intent = Buffer.from(JSON.stringify({ ...project, current: { parts: { files: [{ path: 'parts.json', sha256: 'c'.repeat(64) }] } } }));
  const entry = enqueue({ path: 'review-live.json', selector: { kind: 'current', output: 'parts', record: jobHash(intent) } }, intent);
  const pending = join(jobPrivateRoot(root), 'outbox', `${entry.id}.json`);
  const retained = readFileSync(pending);
  writeFileSync(file, broken);
  expect(() => pendingPublications(root, true)).toThrow(invalidResult);
  expect(readFileSync(pending)).toEqual(retained);
});

test('an interrupted numbered row cannot prove that its intent was never committed', () => {
  const { root, file, enqueue } = fixture();
  const intent = Buffer.from(JSON.stringify({ ...project, versions: [{ n: 1, kind: 'rig', next: true }] }));
  const entry = enqueue({ path: 'review.json', selector: { kind: 'rig', version: 1 } }, intent);
  const pending = join(jobPrivateRoot(root), 'outbox', `${entry.id}.json`);
  const retained = readFileSync(pending);
  writeFileSync(file, '{"versions":[{}]}');
  expect(() => pendingPublications(root, true)).toThrow(invalidResult);
  expect(readFileSync(pending)).toEqual(retained);
});
