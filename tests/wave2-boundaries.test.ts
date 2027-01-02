import { expect, test } from 'bun:test';
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { agentCommentClosureLines } from '../src/comment-closure-reply.ts';
import { checkMeshResult } from '../src/correction-writers-mesh.ts';
import { applyMeshDeltaCorrections, type MeshDeltaCorrectionAct } from '../src/correction-writers.ts';
import { isPublicationTime } from '../src/job-outbox-acknowledged.ts';
import { validPublicationResult } from '../src/job-outbox-result.ts';
import { assertJobIdentity, privateDirectory, readWriterBinding, tryJobDirectoryLock, type JobIdentity } from '../src/job-outbox-storage.ts';
import { checkStepPlans } from '../src/step-plans-check.ts';
import { feedbackFinding } from '../src/step-plans-feedback.ts';
import { insidePath, stepPlanFileHash, stepPlanText } from '../src/step-plans-paths.ts';
import { stepPlanCommand } from '../src/step-plans-command.ts';
import { STEP_PLAN_SCHEMA } from '../src/stages.ts';
import type { JsonObject } from '../src/templates.ts';
import { tempDir } from './helpers.ts';

test('assertJobIdentity rejects extra optional fields on the found identity', () => {
  const base: JobIdentity = {
    root: '/r',
    stateDir: '/s',
    fingerprint: 'fp',
    reviewer: { id: 'rev', role: 'owner' },
    readerId: 'reader',
    bindingId: 'binding',
    partsEnumeratorId: 'parts-enum',
    apiSchema: 'api',
    actSchema: 'act',
    enumeratorVersion: '1.0.0',
  };
  const found: JobIdentity = { ...base, publicationMode: 'record-and-package' };
  expect(() => assertJobIdentity(base, found)).toThrow(expect.objectContaining({ code: 'JOB_HOST_REUSE_MISMATCH' }));
});

test('isPublicationTime rejects calendar rollover dates', () => {
  expect(isPublicationTime('2026-02-28T00:00:00Z')).toBe(true);
  expect(isPublicationTime('2026-02-31T00:00:00Z')).toBe(false);
  expect(isPublicationTime('2026-04-31T00:00:00Z')).toBe(false);
});

test('validPublicationResult rejects unexpected extra fields on package results', () => {
  expect(validPublicationResult({
    kind: 'package',
    path: 'review.json',
    selector: { kind: 'draft', id: 'd1' },
    extra: 123,
  })).toBe(false);
  expect(validPublicationResult({
    kind: 'package',
    path: 'review.json',
    selector: { kind: 'draft', id: 'd1' },
  })).toBe(true);
});

test('readWriterBinding rejects array identity, blank scalars, and duplicate keys', () => {
  const dir = tempDir();
  const bindingPath = join(dir, '.rig-create-review-binding.json');
  writeFileSync(bindingPath, JSON.stringify({
    schema: 'rig-create/job-binding@1',
    identity: [],
    jobId: 'job-1',
    origin: 'http://127.0.0.1:1',
    fetchCapability: 'cap',
  }), { mode: 0o600 });
  expect(() => readWriterBinding(dir)).toThrow(expect.objectContaining({ code: 'JOB_BINDING_INVALID' }));

  writeFileSync(bindingPath, '{"schema":"rig-create/job-binding@1","identity":{},"jobId":"a","jobId":"b","origin":"http://127.0.0.1:1","fetchCapability":"cap"}', { mode: 0o600 });
  expect(() => readWriterBinding(dir)).toThrow();
});

test('privateDirectory refuses a dangling symlink with JOB_PRIVATE_STORAGE_INVALID', () => {
  const dir = tempDir();
  const link = join(dir, '.rig-create-review');
  symlinkSync(join(dir, 'does-not-exist'), link);
  expect(() => privateDirectory(link)).toThrow(expect.objectContaining({ code: 'JOB_PRIVATE_STORAGE_INVALID' }));
});

test('tryJobDirectoryLock release function is idempotent', () => {
  const dir = tempDir();
  const lock = join(dir, 'test.lock');
  const release = tryJobDirectoryLock(lock);
  expect(release).not.toBeNull();
  release!();
  expect(() => release!()).not.toThrow();
});

test('applyMeshDeltaCorrections normalizes missing project errors to Refusal', () => {
  const dir = tempDir();
  const fakeAct = { actId: 'a1' } as unknown as MeshDeltaCorrectionAct;
  expect(() => applyMeshDeltaCorrections(dir, fakeAct, { rig: 'rig', config: 'cfg', parts: 'parts' }, Date.parse('2026-12-28T00:00:00Z')))
    .toThrow(expect.objectContaining({ code: 'CORRECTION_FILE' }));
});

test('checkMeshResult rejects backslash traversal in written paths', () => {
  const dir = tempDir();
  const edit = { skin: 'default', slot: 's', attachment: 'a' };
  const result = {
    status: 'applied' as const,
    input: {
      rig: join(dir, 'rig'),
      out: join(dir, 'derived/r1'),
      actId: 'a1',
      actSourceHash: 'h',
      payloadSha256: 'p',
      part: 'a',
      edit,
    },
    provenance: {
      spec: 'rig-parts-remesh/1',
      request: { act_id: 'a1', act_source_hash: 'h', payload_sha256: 'p', part: 'a', edit },
    },
    written: ['a\\..\\b.png'],
  };
  expect(() => checkMeshResult(result as never, {
    dir,
    act: { actId: 'a1', source: { sourceHash: 'h' } } as never,
    entry: { sha256: 'p', edit } as never,
    artifact: {},
    on: {},
    prior: undefined,
    chainedRig: undefined,
    meshDeltaRefusal: detail => { throw new Error(`REFUSE:${detail}`); },
    correctionBinding: (_d, p) => ({ path: p }),
  })).toThrow('REFUSE:');
});

test('step-plans path helpers reject unsafe paths and symlink escapes', () => {
  expect(insidePath('.')).toBe(false);
  expect(insidePath('plan/')).toBe(false);
  expect(insidePath('a\\b')).toBe(false);
  expect(insidePath(' plan.md ')).toBe(false);
  expect(insidePath('plan.md\0')).toBe(false);
  expect(insidePath('plans/parts.md')).toBe(true);

  const dir = tempDir();
  const outside = tempDir();
  const secret = join(outside, 'secret.md');
  writeFileSync(secret, 'outside secret');
  mkdirSync(join(dir, 'plans'));
  symlinkSync(secret, join(dir, 'plans/escape.md'));
  expect(stepPlanFileHash(dir, 'plans/escape.md')).toBeUndefined();
  expect(stepPlanText(dir, 'plans/escape.md')).toBeUndefined();
});

test('step-plans feedback trims agent check, rejects unsafe bytes and sparse arrays, and validates action/clock', () => {
  const invalid = feedbackFinding({
    source: 'review comment',
    words: 'looks good',
    comment_id: 'c1',
    by: ' agent ',
    relayed_by: 'op',
    said_at: '2026-12-01T00:00:00Z',
    at: '2026-12-01T00:00:00Z',
  }, 'interview.step_plans[0].feedback[0]');
  expect(invalid?.code).toBe('STEP_PLAN_FEEDBACK_INVALID');

  const sparseInputs = new Array(1);
  const refusals: { code: string; path: string; message: string }[] = [];
  checkStepPlans(tempDir(), {
    interview: {
      step_plans: [{
        schema: STEP_PLAN_SCHEMA,
        step: 'parts',
        path: 'plans/parts.md',
        sha256: 'a'.repeat(64),
        bytes: -1,
        inputs: sparseInputs as unknown as JsonObject['inputs'],
        by: 'agent',
        at: '2026-12-01T00:00:00Z',
        feedback: [],
      }],
    },
  }, refusals, []);
  expect(refusals.some(r => r.code === 'STEP_PLAN_INVALID')).toBe(true);

  expect(() => stepPlanCommand(['bogus', 'parts'], Date.now())).toThrow(expect.objectContaining({ code: 'PLAN_OPTION_INVALID' }));
  expect(() => stepPlanCommand(['propose', 'parts'], Number.NaN)).toThrow(expect.objectContaining({ code: 'PLAN_OPTION_INVALID' }));
});

test('agentCommentClosureLines ignores invalid replaces targets', () => {
  const lines = agentCommentClosureLines({
    comments: [{ comments: [{ text: 'minor note' }] }],
    comment_closures: [
      { comment: 0, act_sha256: 'a'.repeat(64), by: 'agent', at: '2026-12-01T00:00:00Z', no_change: true, after: [], reason: 'kept' },
      { comment: 99, replaces: 0, act_sha256: 'b'.repeat(64), by: 'agent', at: '2026-12-02T00:00:00Z', no_change: true, after: [], reason: 'unrelated' },
    ],
  });
  expect(lines).toHaveLength(1);
  expect(lines[0]).toContain('comments[0]');
});
