import { expect, test } from 'bun:test';
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Finding } from '../src/check.ts';
import { checkCorrections, correctionBinding, correctionBytes, correctionHash, CORRECTION_SPEC, CORRECTIONS_SPEC, validateCorrectionIdentity } from '../src/corrections.ts';
import { assertRequestedDraft, assertRequestedRig, openCreateJob, requestedRecordResult } from '../src/job-host.ts';
import { checkCollection, sha256File } from '../src/pins-check.ts';
import type { JsonObject } from '../src/templates.ts';
import { gitEnv, run, tempDir } from './helpers.ts';

function rig() {
  const dir = tempDir();
  writeFileSync(join(dir, 'config.json'), '{}');
  writeFileSync(join(dir, 'model.json'), 'model');
  const config = correctionBinding(dir, 'config.json');
  const model = correctionBinding(dir, 'model.json');
  const on = { kind: 'rig', n: 1, config, model };
  const at = '2026-01-01T00:00:00Z';
  const version = { kind: 'rig', n: 1, at, provenance: { config }, review_package: {
    config, files: [{ ...model, path: 'out/check/build/skeleton.model.json' }],
  } };
  const project = { versions: [version], corrections_contract: { schema: CORRECTIONS_SPEC, adopted_at: at } };
  return { dir, project, on, at };
}

test('rig identity separates a stale on binding from changed retained bytes', () => {
  const { dir, project, on } = rig();
  const validate = (identity: JsonObject) => validateCorrectionIdentity(dir, project, identity, 'rig-review');
  expect(validate(on)).toEqual(on);
  const sha256 = correctionHash(Buffer.from('other'));
  expect(() => validate({ ...on, config: { ...on.config, sha256 } })).toThrow(expect.objectContaining({ code: 'CORRECTION_SOURCE' }));
  expect(() => validate({ kind: '' })).toThrow(expect.objectContaining({ code: 'CORRECTION_SOURCE' }));
  writeFileSync(join(dir, 'model.json'), 'other');
  expect(() => validate(on)).toThrow(expect.objectContaining({ code: 'CORRECTION_HASH' }));
});

test('retained bytes reject traversal and a symlink even to an internal file', () => {
  const { dir } = rig();
  symlinkSync('model.json', join(dir, 'alias'));
  for (const path of ['../model.json', 'alias']) {
    expect(() => correctionBytes(dir, path)).toThrow(expect.objectContaining({ code: 'CORRECTION_FILE' }));
  }
});

test('a broken mesh receipt still reserves its correction id', () => {
  const { dir, project, on, at } = rig();
  const record = { schema: CORRECTION_SPEC, id: 'edit', path: 'made', by: 'user', at, verbatim: null,
    stage: 'rig-review', on, artifact: { kind: 'mesh-delta' }, outcome: null, resolves: null };
  const refusals: Finding[] = [];
  const corrections = [record, record, { ...record, id: '' }];
  checkCorrections({ dir, project: { ...project, corrections }, refusals, warnings: [], items: [] }, Date.parse(at));
  expect(refusals.map(f => [f.path, f.code])).toEqual([
    ['corrections[0]', 'CORRECTION_MESH_DELTA_INVALID'],
    ['corrections[1]', 'CORRECTION_MALFORMED'],
    ['corrections[2]', 'CORRECTION_MALFORMED'],
  ]);
});

test('job selectors reject missing, invalid and conflicting publication requests', () => {
  const dir = tempDir();
  writeFileSync(join(dir, 'project.json'), '{}');
  expect(assertRequestedRig(dir)).toBeUndefined();
  for (const n of ['0', 'v1', 'Infinity']) {
    expect(() => assertRequestedRig(dir, n)).toThrow(expect.objectContaining({ code: 'JOB_PUBLICATION_INVALID' }));
  }
  expect(() => assertRequestedDraft(dir, 'absent')).toThrow(expect.objectContaining({ code: 'JOB_DRAFT_UNKNOWN' }));
  expect(() => assertRequestedRig(dir, '1', 'draft')).toThrow(expect.objectContaining({ code: 'JOB_BINDING_INVALID' }));
  expect(() => requestedRecordResult(dir, true, true)).toThrow(expect.objectContaining({ code: 'JOB_BINDING_INVALID' }));
});

test('dirty project stops job open before starting a host or changing the record', async () => {
  const dir = tempDir();
  const file = join(dir, 'project.json');
  const env = gitEnv({ name: 'Test', email: 'test@example.com' });
  writeFileSync(file, '{}');
  for (const args of [['init'], ['add', 'project.json'], ['commit', '-m', 'initial']]) {
    expect(run(['git', ...args], dir, env).code).toBe(0);
  }
  writeFileSync(file, '{}\n');
  let started = false;
  await expect(openCreateJob(dir, { id: 'user', role: 'owner' }, 0, async () => {
    started = true;
    throw new Error('unexpected host');
  })).rejects.toMatchObject({ code: 'PROJECT_COMMIT_DIRTY' });
  expect(started).toBe(false);
  expect(readFileSync(file, 'utf8')).toBe('{}\n');
});

function collection() {
  const dir = tempDir();
  const member = join(dir, 'members', 'one');
  mkdirSync(member, { recursive: true });
  writeFileSync(join(member, 'project.json'), '{}');
  const model = join(member, 'model');
  const output = join(dir, 'output');
  for (const file of [model, output]) writeFileSync(file, 'original');
  const file = { role: 'model', path: 'model', sha256: sha256File(model) };
  const pin = { member: 'one', version: null, rigs: [{ variant: 'default', files: [file] }] };
  const outputs = [{ path: 'output', sha256: sha256File(output) }];
  function check(pins: JsonObject[], path = 'members/one/project.json') {
    const record = { schema: 'rig-create/collection@0', stage: 'parts', members: [{ name: 'one', project: path }],
      versions: [{ n: 1, pins, outputs }] };
    writeFileSync(join(dir, 'collection.json'), JSON.stringify(record));
    return checkCollection(dir);
  }
  return { model, output, pin, check };
}

test('member drift refuses while changed collection output warns', () => {
  const { model, output, pin, check } = collection();
  expect(check([pin]).refusals).toEqual([]);
  writeFileSync(model, 'changed');
  writeFileSync(output, 'changed');
  const report = check([pin]);
  expect(report.refusals.map(f => f.code)).toContain('PIN_STALE');
  expect(report.warnings.map(f => f.code)).toContain('OUTPUT_CHANGED');
});

test('missing, unreadable and invalid explicit pins have distinct findings', () => {
  const { pin, check } = collection();
  expect(check([]).refusals.map(f => f.code)).toContain('PIN_MISSING');
  expect(check([{ ...pin, rigs: [] }]).refusals.map(f => f.code)).toContain('PIN_MALFORMED');
  for (const version of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
    expect(check([{ ...pin, selection: 'explicit', version }]).refusals.map(f => f.code)).toContain('PIN_SELECTION_INVALID');
  }
});

test('duplicate current pins and escaping registered paths are rejected', () => {
  const { check } = collection();
  const digest = 'a'.repeat(64);
  const pin = { member: 'one', kind: 'current-rig', record: {
    path: '../project.json', sha256: digest, commit: 'b'.repeat(40),
  }, rig: { files_sha256: digest } };
  const codes = check([pin, pin], pin.record.path).refusals.map(f => f.code);
  expect(codes).toContain('PIN_MALFORMED');
  expect(codes).toContain('PIN_MEMBER_COMMIT_UNVERIFIED');
});
