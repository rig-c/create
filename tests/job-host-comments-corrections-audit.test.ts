import { expect, test } from 'bun:test';
import type { JobOwnerHost } from '@rig-c/review/job-host';
import { mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Finding } from '../src/check.ts';
import { checkCommentClosures, commentStatus, parseAfterFlag } from '../src/comment-closures.ts';
import { checkCorrections, correctionApplied, correctionHash, correctionBytes, correctionJson, validateCorrectionPatch } from '../src/corrections.ts';
import { listCreateJobActs, openCreateJob } from '../src/job-host.ts';
import { jobHostStateRoot } from '../src/job-outbox.ts';
import type { JsonObject } from '../src/templates.ts';

const digest = 'a'.repeat(64);
const now = Date.parse('2026-12-01T00:00:00Z');
const invalidProject = expect.objectContaining({ code: 'PROJECT_JSON_INVALID' });

const template = readFileSync(join(import.meta.dir, '../templates/project.json'));
const start = async () => ({ session: { jobId: 'example' }, origin: 'http://localhost:1234', stop() {} } as unknown as JobOwnerHost);
for (const [name, extra] of [
  ['duplicate', Buffer.from('{"versions":[],"versions":[]}')],
  ['nested escaped duplicate', Buffer.from('{"versions":[],"extra":[{"id":1,"\\u0069d":2}]}')],
  ['invalid UTF-8', Buffer.concat([Buffer.from('{"versions":[],"extra":"'), Buffer.from([255]), Buffer.from('"}')])],
] as const) {
  test(`correction JSON rejects ${name}`, () => {
    expect(() => correctionJson(extra)).toThrow(expect.objectContaining({ code: 'CORRECTION_FILE' }));
  });
  test(`job open preserves project bytes on ${name}`, async () => {
    const root = mkdtempSync(join(tmpdir(), 'open-'));
    const file = join(root, 'project.json');
    try {
      const bytes = Buffer.concat([Buffer.from('{"probe":'), extra, Buffer.from(','), template.subarray(1)]);
      writeFileSync(file, bytes);
      await expect(openCreateJob(root, { id: 'reviewer', role: 'owner' }, now, start)).rejects.toThrow(invalidProject);
      expect(readFileSync(file)).toEqual(bytes);
    } finally {
      rmSync(jobHostStateRoot(root), { recursive: true, force: true });
      rmSync(root, { recursive: true, force: true });
    }
  });
}

test('job open refuses a linked project without replacing the link', async () => {
  const root = mkdtempSync(join(tmpdir(), 'linked-'));
  const dir = join(root, 'project');
  mkdirSync(dir);
  try {
    writeFileSync(join(root, 'outside'), template);
    symlinkSync('../outside', join(dir, 'project.json'));
    await expect(openCreateJob(dir, { id: 'reviewer', role: 'owner' }, now, start)).rejects.toThrow(invalidProject);
    expect(readlinkSync(join(dir, 'project.json'))).toBe('../outside');
  } finally {
    rmSync(jobHostStateRoot(dir), { recursive: true, force: true });
    rmSync(root, { recursive: true, force: true });
  }
});

test('missing job binding refuses before attaching', async () => {
  const root = mkdtempSync(join(tmpdir(), 'acts-'));
  try {
    await expect(listCreateJobActs(root)).rejects.toThrow(expect.objectContaining({ code: 'JOB_HOST_ATTACH_REFUSED' }));
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('directory, non-directory root, dangling and escaping links are not retained files', () => {
  const root = mkdtempSync(join(tmpdir(), 'paths-'));
  try {
    const dir = join(root, 'project');
    mkdirSync(dir);
    mkdirSync(join(dir, 'folder'));
    writeFileSync(join(root, 'outside'), '{}');
    for (const name of ['outside', 'missing']) symlinkSync(join(root, name), join(dir, name));
    for (const name of ['outside', 'missing', 'folder']) {
      expect(() => correctionBytes(dir, name)).toThrow(expect.objectContaining({ code: 'CORRECTION_FILE' }));
      expect(commentStatus(dir, { saw: [{ path: name, sha256: digest }] })).toBe('earlier');
    }
    expect(() => correctionBytes(join(root, 'outside'), 'file')).toThrow(expect.objectContaining({ code: 'CORRECTION_FILE' }));
  } finally { rmSync(root, { recursive: true, force: true }); }
});

for (const [name, path] of [['NUL', 'a\0b'], ['unpaired surrogate', 'a\ud800']] as const) {
  test(`after rejects ${name} in a literal path`, () => {
    expect(() => parseAfterFlag(`${path}=${digest}`)).toThrow(expect.objectContaining({ code: 'COMMENT_CLOSURE_INVALID' }));
  });
}

test('partial and stale comment receipts cannot close a comment', () => {
  for (const sha256 of [null, 'b'.repeat(64)]) {
    const row = { comment: 0, by: 'agent', act_sha256: digest, at: new Date(now).toISOString(), after: [] };
    const result = checkCommentClosures('.', { comments: [{}], review_acts: [{ sha256 }], comment_closures: [row] }, now);
    expect(result.findings[0]?.code).toBe('COMMENT_CLOSURE_INVALID');
    expect(result.closed.size).toBe(0);
  }
});

test('non-finite indices, non-string hashes and blank tokens refuse', () => {
  for (const comment of [NaN, Infinity, -Infinity, [0], '', ' ']) {
    const result = checkCommentClosures('.', { comment_closures: [{ comment, act_sha256: digest }] }, now);
    expect(result.findings[0]?.code).toBe('COMMENT_CLOSURE_INVALID');
  }
  for (const hash of ['', ' ', [digest], 1]) {
    const result = checkCommentClosures('.', { comment_closures: [{ comment: 0, act_sha256: hash }] }, now);
    expect(result.findings[0]?.code).toBe('COMMENT_CLOSURE_INVALID');
  }
});

for (const field of ['schema', 'stage', 'path']) {
  test(`correction ${field} must be a string even when a singleton array spells it`, () => {
    const dir = join(import.meta.dir, 'fixtures/correction-api-path/parts');
    const project = JSON.parse(readFileSync(join(dir, 'project.json'), 'utf8')) as JsonObject;
    const record = (project.corrections as JsonObject[])[0]!;
    const findings = () => {
      const refusals: Finding[] = [];
      checkCorrections({ dir, project, refusals, warnings: [] }, now);
      return refusals.map(f => f.code);
    };
    expect(findings()).toEqual([]);
    record[field] = [record[field]!];
    expect(findings()).toContain('CORRECTION_MALFORMED');
  });
}

const patch = {
  schema: 'rig-review-config-patch/1', config_sha256: digest, producer: { name: 'example', version: '1' },
  op: { cmd: 'rig', args: [] }, ops: [{ op: 'add', path: '/x', value: 1 }],
};
for (const flag of ['__proto__', 'constructor', 'toString']) {
  test(`own key ${flag} is data and cannot act as a patch flag`, () => {
    const obj = correctionJson(Buffer.from(JSON.stringify({ [flag]: 1 })));
    expect(Object.hasOwn(obj, flag)).toBe(true);
    expect(() => validateCorrectionPatch({ ...patch, op: { cmd: 'rig', args: [flag, 'x'] } })).toThrow(expect.objectContaining({ code: 'CORRECTION_PATCH_INVALID' }));
  });
}

for (const part of [{ op: { cmd: ['rig'], args: [] } }, { ops: [{ op: ['add'], path: '/x', value: 1 }] }]) {
  test(`patch refuses singleton token in ${Object.keys(part)[0]}`, () => {
    validateCorrectionPatch(patch);
    expect(() => validateCorrectionPatch({ ...patch, ...part })).toThrow(expect.objectContaining({ code: 'CORRECTION_PATCH_INVALID' }));
  });
}

test('a refused job open leaves an occupied temporary path alone', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'occupied-'));
  const temp = join(dir, '.rig-create-job-record.tmp');
  try {
    writeFileSync(join(dir, 'project.json'), template);
    writeFileSync(temp, 'occupied');
    await expect(openCreateJob(dir, { id: 'reviewer', role: 'owner' }, now, start)).rejects.toThrow(expect.objectContaining({ code: 'JOB_BINDING_INVALID' }));
    expect(readFileSync(temp, 'utf8')).toBe('occupied');
  } finally {
    rmSync(jobHostStateRoot(dir), { recursive: true, force: true });
    rmSync(dir, { recursive: true, force: true });
  }
});

for (const [name, fields] of [
  ['operation', { op: ['build'] }],
  ['document', { files: { documents: [{ file: ['rig.json'], count: 0, paths: [] }], images: { changed: 0, unchanged: 0, names: [] } } }],
  ['cloth route', { op: 'cloth', cloth: { route: ['build'], keypoints: { path: 'k', sha256: digest }, written: {} } }],
  ['build duration', { op: 'build', assembled: { wallMs: 1e300, recomposite: {}, partsChanged: [], seamPairs: [] } }],
] as const) {
  test(`retained Apply refuses malformed ${name}`, () => {
    const dir = mkdtempSync(join(tmpdir(), 'applied-'));
    try {
      const fixture = join(import.meta.dir, 'fixtures/correction-api-path/rig');
      const project = JSON.parse(readFileSync(join(fixture, 'project.json'), 'utf8')) as JsonObject;
      const source = (project.corrections as JsonObject[])[0]!.artifact as JsonObject;
      const { feedback, applied } = correctionApplied(fixture, source);
      Object.assign(applied, fields);
      // A JSON exponent can overflow even though the input has valid JSON syntax.
      const bytes = Buffer.from(JSON.stringify(feedback).replace('1e+300', '1e+400'));
      const sha256 = correctionHash(bytes);
      const file = { path: `evidence/review-reads/${sha256}.json`, sha256 };
      mkdirSync(join(dir, 'evidence/review-reads'), { recursive: true });
      writeFileSync(join(dir, file.path), bytes);
      const artifact = { feedback: { ...source.feedback as JsonObject, file }, review_read: { ...source.review_read as JsonObject, stdout: file } };
      expect(() => correctionApplied(dir, artifact)).toThrow(expect.objectContaining({ code: 'CORRECTION_APPLIED_INVALID' }));
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
}
