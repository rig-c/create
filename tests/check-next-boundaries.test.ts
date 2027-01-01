import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, readlinkSync, realpathSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkProject } from '../src/check.ts';
import { nextCommand, nextProject } from '../src/next.ts';
import { jobPrivateRoot, writePrivateJson } from '../src/job-outbox.ts';
import type { JsonObject } from '../src/templates.ts';
import { tempDir } from './helpers.ts';

const now = Date.parse('2026-12-26T12:00:00Z');
const record = JSON.parse(readFileSync(new URL('../templates/project.json', import.meta.url), 'utf8')) as JsonObject;
const invalid = expect.objectContaining({ code: 'PROJECT_JSON_INVALID' });
const check = (dir: string, candidate?: JsonObject) => checkProject(dir, candidate, { now, readOnly: true });
const hash = (bytes: string) => createHash('sha256').update(bytes).digest('hex');

function project(bytes: string | Buffer = JSON.stringify(record)) {
  const dir = tempDir();
  const file = join(dir, 'project.json');
  writeFileSync(file, bytes);
  return { dir, file };
}

test('check refuses an integer literal that changes value when loaded', () => {
  const bytes = '{"numeric_metadata":[9007199254740993],' + JSON.stringify(record).slice(1);
  const { dir, file } = project(bytes);
  expect(check(dir).refusals).toContainEqual(invalid);
  expect(() => nextProject(dir, now)).toThrow(invalid);
  expect(readFileSync(file, 'utf8')).toBe(bytes);
});

test('check retains ordinary decimal and exponent values and literal own keys', () => {
  const bytes = '{"__proto__":{"constructor":[0.125,1e308,9007199254740992,"9007199254740993"]},"constructor":null,' + JSON.stringify(record).slice(1);
  const { dir, file } = project(bytes);
  expect(check(dir).stage).toBe('parts');
  expect(check(dir).refusals).not.toContainEqual(invalid);
  expect(readFileSync(file, 'utf8')).toBe(bytes);
});

test('check refuses candidate object fields that cannot be read back from JSON', () => {
  const { dir, file } = project();
  const bytes = readFileSync(file);
  const candidate = { ...record, extra: Object.create({ id: 'inherited' }) as JsonObject };
  expect(check(dir, candidate).refusals).toContainEqual(invalid);
  expect(readFileSync(file)).toEqual(bytes);
});

test('check and next refuse a lone surrogate that aliases an existing project path', () => {
  const root = tempDir();
  const actual = join(root, 'project-' + String.fromCharCode(0xFFFD));
  mkdirSync(actual);
  writeFileSync(join(actual, 'project.json'), JSON.stringify(record));
  expect(check(actual).stage).toBe('parts');
  const aliased = root + '/project-' + String.fromCharCode(0xD800);
  expect(check(aliased).refusals).toContainEqual(invalid);
  expect(() => nextCommand([aliased, '--json'], now)).toThrow(expect.objectContaining({ code: 'NEXT_USAGE' }));
});

test.each(['', 'project\0other'])('next refuses an explicitly malformed project argument %j', selector => {
  expect(() => nextCommand([selector, '--json'], now)).toThrow(expect.objectContaining({ code: 'NEXT_USAGE' }));
});

test('next refuses a dangling project record even with a collection record beside it', () => {
  const dir = tempDir();
  const file = join(dir, 'project.json');
  const missing = join(dir, 'missing.json');
  symlinkSync(missing, file);
  writeFileSync(join(dir, 'collection.json'), '{"schema":"rig-create/collection@0"}');
  expect(() => nextCommand([dir, '--json'], now)).toThrow(invalid);
  expect(readlinkSync(file)).toBe(missing);
});

test('next refuses a record changed after validation begins', () => {
  const bytes = JSON.stringify({ ...record, name: 'original', generator_provenance: {} });
  const { dir, file } = project(bytes);
  const replacement = JSON.stringify({ ...record, name: 'replacement', generator_provenance: {} });
  let notified = false;
  expect(nextProject(dir, now).project_id).toBe('original');
  expect(() => nextProject(dir, now, () => {
    notified = true;
    writeFileSync(file, replacement);
  })).toThrow(invalid);
  expect(notified).toBe(true);
  expect(readFileSync(file, 'utf8')).toBe(replacement);
});

test('next refuses a project entry swapped for an external link with identical bytes', () => {
  const bytes = JSON.stringify({ ...record, generator_provenance: {} });
  const { dir, file } = project(bytes);
  const external = join(realpathSync(tempDir()), 'outside.json');
  writeFileSync(external, bytes);
  expect(() => nextProject(dir, now, () => {
    unlinkSync(file);
    symlinkSync(external, file);
  })).toThrow(invalid);
  expect(readlinkSync(file)).toBe(external);
  expect(readFileSync(external, 'utf8')).toBe(bytes);
});

test.each([
  '{"schema":"rig-create/project@0","stage":"parts","\\u0073tage":"parts"}',
  '{"schema":',
  '{"bad":NaN}',
  '{"bad":Infinity}',
  Buffer.from([0x7B, 0x22, 0x61, 0x22, 0x3A, 0x22, 0xFF, 0x22, 0x7D]),
  '{"numeric_metadata":[1e999],' + JSON.stringify(record).slice(1),
])('malformed or non-finite project bytes fail check and next', bytes => {
  const { dir } = project(bytes);
  expect(check(dir).refusals).toContainEqual(invalid);
  expect(() => nextProject(dir, now)).toThrow(invalid);
});

test('check does not blame an intact publication receipt for interrupted project bytes', () => {
  const draft = { id: 'synthetic' };
  const original = JSON.stringify({ ...record, drafts: [draft] });
  const { dir, file } = project(original);
  const root = realpathSync(dir);
  const versionHash = hash(JSON.stringify(draft, null, 2) + '\n');
  const result = { path: 'review.json', selector: { kind: 'draft', id: draft.id } };
  const id = hash(JSON.stringify(['synthetic', versionHash, result]));
  const receiptPath = join(jobPrivateRoot(root), 'outbox', id + '.json');
  writePrivateJson(receiptPath, {
    schema: 'rig-create/job-pending@1', root, id, jobId: 'synthetic', identity: { root },
    recordHash: hash(original), versionHash, result, failure: null, phase: 'pending',
  });
  const publication = expect.objectContaining({ code: 'JOB_PUBLISH_PENDING' });
  expect(check(root).holes).toContainEqual(publication);
  const receipt = readFileSync(receiptPath);
  writeFileSync(file, '{"stage":');
  const report = check(root);
  expect(report.refusals).toContainEqual(invalid);
  expect(report.holes ?? []).not.toContainEqual(expect.objectContaining({ code: 'JOB_OUTBOX_INVALID' }));
  expect(readFileSync(receiptPath)).toEqual(receipt);
  writeFileSync(file, original);
  expect(check(root).holes).toContainEqual(publication);
});

test('check and next detect a source whose bytes no longer match the stored binding', () => {
  const { dir } = project(JSON.stringify({ ...record, inputs: [
    { path: 'source.bin', sha256: hash('original'), bytes: 8, origin: 'synthetic', at: new Date(now).toISOString() },
  ] }));
  const file = join(dir, 'source.bin');
  writeFileSync(file, 'original');
  const changed = expect.objectContaining({ code: 'INPUT_FILE_CHANGED' });
  expect(check(dir).refusals).not.toContainEqual(changed);
  writeFileSync(file, 'replaced');
  expect(check(dir).refusals).toContainEqual(changed);
  expect(nextProject(dir, now).refusals).toContainEqual(changed);
  expect(readFileSync(file, 'utf8')).toBe('replaced');
});
