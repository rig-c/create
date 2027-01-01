import { expect, test } from 'bun:test';
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { type JobOwnerHost as AuditHost } from '@rig-c/review/job-host';
import { JOB_BINDING_FILE, jobHash, writePrivateJson } from '../src/job-outbox.ts';
import { currentJobIdentity } from '../src/job-publication.ts';
import { recordCommand } from '../src/record.ts';
import { tempDir } from './helpers.ts';
import { testClock } from './clock.ts';
import { sceneFixture } from './scene-fixture.ts';
import { type Finding } from '../src/check.ts';
import { type JsonObject } from '../src/templates.ts';
import { correctionCommand, recordMeshDeltaCorrections, type MeshDeltaCorrectionAct } from '../src/correction-writers.ts';
import { checkCorrections, correctionApplied, correctionBytes, correctionHash, feedbackPackageInput } from '../src/corrections.ts';
import { type MeshEditEntry, type MeshEditResult } from '../src/mesh-edit.ts';
import { tmpdir } from 'node:os';
import { agentCommentClosureLines, checkCommentClosures, parseAfterFlag, prepareCommentClosure } from '../src/comment-closures.ts';
import { commentEntry } from '../src/comment-record.ts';
import { decodeReviewAct } from '../src/review-act.ts';
import { buildCommentAct } from './comment-closures-fixture.ts';

import * as jobs from '../src/job-host.ts';
import * as motion from './record-motion-direction-fixture.ts';

const reviewerBinding = { id: 'reviewer', role: 'owner' } as const;
const invalidProject = expect.objectContaining({ code: 'PROJECT_JSON_INVALID' });
const projectTemplate = readFileSync(join(import.meta.dir, '../templates/project.json'));
const startJob = async () => ({
  origin: 'http://127.0.0.1:1', session: { jobId: 'synthetic-job', status: () => ({}) }, stop() {},
} as unknown as AuditHost);

function jobProject(bytes: string | Buffer = projectTemplate) {
  const dir = realpathSync(tempDir());
  const file = join(dir, 'project.json');
  writeFileSync(file, bytes);
  return { dir, file };
}

function bindJob(dir: string, host: AuditHost) {
  const identity = currentJobIdentity({ root: dir, stateDir: join(dir, 'host'), fingerprint: 'synthetic', reviewer: reviewerBinding }, dir);
  writePrivateJson(join(dir, JOB_BINDING_FILE), {
    schema: 'rig-create/job-binding@1', identity, jobId: host.session.jobId, origin: host.origin,
    fetchCapability: 'synthetic-fetch', listenerIncarnation: 'synthetic-listener',
  }, true);
}

const invalidBytes = Buffer.concat([Buffer.from('{"tag":"'), Buffer.from([0xff]), Buffer.from('"}')]);
const duplicateProject = Buffer.from('{"items":[{"id":1,"\\u0069d":2}]}');
const overflowProject = Buffer.from('{"items":[{"value":1e999}]}');
for (const [label, bytes] of [
  ['duplicate', Buffer.from('{"id":1,"id":2}')], ['escaped duplicate', duplicateProject],
  ['invalid UTF-8', invalidBytes], ['number overflow', overflowProject],
] as const) {
  test(`record rejects ${label} before adoption`, () => {
    const original = Buffer.concat([Buffer.from('{"extra":'), bytes, Buffer.from(','), projectTemplate.subarray(1)]);
    const { dir, file } = jobProject(original);
    expect(() => recordCommand(['parts', dir, '--adopt'], 0)).toThrow(invalidProject);
    expect(readFileSync(file)).toEqual(original);
  });
}

test('malformed JSON and non-object records stop before adoption', () => {
  for (const text of ['{', 'null', '[]']) {
    const { dir, file } = jobProject(text);
    expect(() => recordCommand(['parts', dir, '--adopt'], 0)).toThrow(invalidProject);
    expect(readFileSync(file, 'utf8')).toBe(text);
  }
});

test('record rejects a project symlink without replacing it', () => {
  const { dir, file } = jobProject();
  const child = join(dir, 'project');
  mkdirSync(child);
  const link = join(child, 'project.json');
  symlinkSync('../project.json', link);
  expect(() => recordCommand(['parts', child, '--adopt'], 0)).toThrow(invalidProject);
  expect(readlinkSync(link)).toBe('../project.json');
  expect(readFileSync(file)).toEqual(projectTemplate);
});

test('record leaves a dangling destination and staged motion intact', () => {
  const saved = testClock.now();
  try {
    const f = sceneFixture();
    motion.currentRig(f);
    motion.render(f.dir, false);
    const target = join(f.dir, motion.motionRoot);
    symlinkSync('missing', target);
    const original = motion.raw(f.dir, 'project.json');
    const frames = motion.raw(f.dir, `${motion.motionFrom}/frames.json`);
    expect(() => motion.recordMotion(f.dir)).toThrow(expect.objectContaining({ code: 'RECORD_DESTINATION_INVALID' }));
    expect(readlinkSync(target)).toBe('missing');
    expect(motion.raw(f.dir, 'project.json')).toEqual(original);
    expect(motion.raw(f.dir, `${motion.motionFrom}/frames.json`)).toEqual(frames);
  } finally { testClock.set(saved); }
});

test('record refuses linked producer entries and an escaping output parent', () => {
  const { dir } = jobProject();
  const from = join(dir, 'outputs/parts.next');
  mkdirSync(from, { recursive: true });
  symlinkSync('../../project.json', join(from, 'item'));
  const run = () => recordCommand(['parts', dir, '--from', 'outputs/parts.next', '--config', 'config.json'], 0);
  expect(run).toThrow(expect.objectContaining({ code: 'RECORD_FROM_INVALID' }));
  const outside = tempDir();
  mkdirSync(join(outside, 'parts.next'));
  renameSync(join(dir, 'outputs'), join(dir, 'saved'));
  symlinkSync(outside, join(dir, 'outputs'));
  expect(run).toThrow(expect.objectContaining({ code: 'RECORD_FROM_INVALID' }));
});

test('record refuses malformed path components before normalization', () => {
  const { dir } = jobProject('{}');
  for (const name of ['bad\0', 'bad\ud800']) {
    expect(() => recordCommand(['motion', dir, '--from', `outputs/${name}/../motion.next`], 0))
      .toThrow(expect.objectContaining({ code: 'RECORD_FROM_INVALID' }));
    expect(() => recordCommand(['rig', dir, '--from', 'outputs/rig', '--config', `${name}/../config.json`], 0))
      .toThrow(expect.objectContaining({ code: 'RECORD_CONFIG_MISMATCH' }));
    expect(() => recordCommand(['motion', `${dir}/${name}`, '--adopt'], 0))
      .toThrow(expect.objectContaining({ code: 'RECORD_USAGE', exitCode: 2 }));
  }
});

test('record rejects non-string argument values and sparse argument lists', () => {
  const args = ['motion', '--from', 'outputs/motion', '--by'];
  for (const value of [NaN, Infinity, ['agent'], { toString: 'agent' }]) {
    expect(() => recordCommand([...args, value] as string[], 0)).toThrow(expect.objectContaining({ code: 'RECORD_USAGE', exitCode: 2 }));
  }
  const sparse = ['rig', '--adopt'];
  sparse.length++;
  expect(() => recordCommand(sparse, 0)).toThrow(expect.objectContaining({ code: 'RECORD_USAGE', exitCode: 2 }));
});

test('record rejects singleton kind and repeated flags', () => {
  for (const args of [[['motion'], '--adopt'], ['rig', '--adopt', '--adopt']]) {
    expect(() => recordCommand(args as string[], 0)).toThrow(expect.objectContaining({ code: 'RECORD_USAGE', exitCode: 2 }));
  }
});

test('job open refuses numbers that would be rewritten as null', async () => {
  const bytes = Buffer.concat([Buffer.from('{"extra":'), overflowProject, Buffer.from(','), projectTemplate.subarray(1)]);
  const { dir, file } = jobProject(bytes);
  await expect(jobs.openCreateJob(dir, reviewerBinding, 0, startJob)).rejects.toThrow(invalidProject);
  expect(readFileSync(file).equals(bytes)).toBe(true);
});

test('job open refuses duplicate and invalid UTF-8 bytes', async () => {
  for (const bytes of [duplicateProject, invalidBytes]) {
    const { dir, file } = jobProject(bytes);
    await expect(jobs.openCreateJob(dir, reviewerBinding, 0, startJob)).rejects.toThrow(invalidProject);
    expect(readFileSync(file).equals(bytes)).toBe(true);
  }
});

test('own prototype names and valid escaped keys survive a binding write', async () => {
  const extra = '{"__proto__":{"ok":true},"constructor":0,"toString":"ok","\\u0069d":"literal"}';
  const { dir, file } = jobProject(Buffer.concat([Buffer.from(`{"extra":${extra},`), projectTemplate.subarray(1)]));
  await jobs.openCreateJob(dir, reviewerBinding, testClock.now(), startJob);
  const result = JSON.parse(readFileSync(file, 'utf8'));
  expect(result.extra).toEqual(JSON.parse(extra));
  for (const key of ['__proto__', 'constructor', 'toString', 'id']) expect(Object.hasOwn(result.extra, key)).toBe(true);
  expect(result.review_job.jobId).toBe('synthetic-job');
});

test('job open refuses non-string reviewer fields before starting a host', async () => {
  const { dir } = jobProject();
  for (const reviewer of [{ id: ['reviewer'], role: 'owner' }, { id: 'reviewer', role: ['owner'] }]) {
    let started = false;
    await expect(jobs.openCreateJob(dir, reviewer as unknown as typeof reviewerBinding, 0, async () => {
      started = true;
      return startJob();
    })).rejects.toMatchObject({ code: 'JOB_BINDING_INVALID', exitCode: 2 });
    expect(started).toBe(false);
  }
});

test('job acts refuses invalid waits before attachment', async () => {
  const { dir } = jobProject();
  for (const timeoutMs of [NaN, Infinity, -1, 0, 1.5, 600001, '1', [1]]) {
    await expect(jobs.listCreateJobActs(dir, startJob, { timeoutMs: timeoutMs as number }))
      .rejects.toMatchObject({ code: 'JOB_BINDING_INVALID', exitCode: 2 });
  }
});

test('job acts refuses an ambiguous record after host attachment and stops the host', async () => {
  const { dir, file } = jobProject('{}');
  const host = await startJob();
  bindJob(dir, host);
  let stopped = false;
  const start = async () => ({
    ...host, reused: true, stop() { stopped = true; },
    session: { ...host.session, hostCredentials: () => ({ agent: 'synthetic' }) },
    ports: { handleJobApi: async () => {
      writeFileSync(file, duplicateProject);
      return Response.json({ ok: true, value: { status: 'timeout', events: [], cursor: null } });
    } },
  } as unknown as AuditHost);
  await expect(jobs.listCreateJobActs(dir, start, undefined, {})).rejects.toThrow(invalidProject);
  expect(stopped).toBe(true);
  expect(readFileSync(file)).toEqual(duplicateProject);
});

test('job acts refuses a linked locator before attachment', async () => {
  const { dir, file } = jobProject('{}');
  bindJob(dir, await startJob());
  renameSync(file, join(dir, 'elsewhere'));
  symlinkSync('elsewhere', file);
  let started = false;
  await expect(jobs.listCreateJobActs(dir, async () => { started = true; return startJob(); })).rejects.toThrow(invalidProject);
  expect(started).toBe(false);
});

for (const subject of ['draft', 'record', 'current']) {
  test(`${subject} publication rejects an ambiguous project`, async () => {
    const { dir } = jobProject(duplicateProject);
    const host = await startJob();
    bindJob(dir, host);
    const opening = subject === 'draft' ? jobs.openDraftPublication(dir, host, 0, 'absent')
      : subject === 'record' ? jobs.openRecordPublication(dir, host, 'absent', false, 0)
        : jobs.openCurrentPublication(dir, host, 'parts', 0);
    await expect(opening).rejects.toThrow(invalidProject);
  });
}

test('current publication refuses a singleton output array', async () => {
  const { dir } = jobProject('{}');
  const host = await startJob();
  bindJob(dir, host);
  await expect(jobs.openCurrentPublication(dir, host, ['rig'] as unknown as 'rig', 0))
    .rejects.toMatchObject({ code: 'JOB_BINDING_INVALID', exitCode: 2 });
});

test('record publication refuses sparse question selections', async () => {
  const { dir } = jobProject('{"owner":{"language":"en"}}');
  const questions = new Array<string>(2);
  await expect(jobs.openRecordPublication(dir, await startJob(), questions, false, 0))
    .rejects.toMatchObject({ code: 'JOB_RECORD_SUBJECT_INVALID' });
});

const correctionNow = Date.parse('2026-12-01T00:00:00Z');
const adoptedBytes = '{"corrections_contract":{"schema":"rig-create/corrections@1","adopted_at":"2026-11-01T00:00:00Z"},"corrections":[]}';

function refuseCorrectionInput(bytes: Buffer, code: string, args: string[] = [], now = correctionNow) {
  const dir = tempDir();
  const file = join(dir, 'project.json');
  writeFileSync(file, bytes);
  expect(() => correctionCommand(['--adopt', dir, ...args], now)).toThrow(expect.objectContaining({ code }));
  expect(readFileSync(file).equals(bytes)).toBe(true);
}

test('correction – adoption rejects duplicate keys before idempotence', () => {
  refuseCorrectionInput(Buffer.from('{"corrections":[null],' + adoptedBytes.slice(1)), 'PROJECT_JSON_INVALID');
});

test('correction – adoption rejects escaped duplicate keys in nested objects', () => {
  refuseCorrectionInput(Buffer.from('{"extra":[{"id":1,"\\u0069d":2}],' + adoptedBytes.slice(1)), 'PROJECT_JSON_INVALID');
});

test('correction – adoption rejects invalid UTF-8 in a retained path', () => {
  refuseCorrectionInput(Buffer.concat([Buffer.from('{"path":"'), Buffer.from([255]), Buffer.from('",' + adoptedBytes.slice(1))]), 'PROJECT_JSON_INVALID');
});

test('correction – adoption rejects an overflowing project number', () => {
  refuseCorrectionInput(Buffer.from('{"values":[1e999],' + adoptedBytes.slice(1)), 'PROJECT_JSON_INVALID');
});

test('correction – CLI requires an argument list', () => {
  expect(() => correctionCommand(null as unknown as string[], correctionNow))
    .toThrow(expect.objectContaining({ code: 'CORRECTION_USAGE' }));
});

test('correction – malformed project JSON keeps its project refusal', () => {
  refuseCorrectionInput(Buffer.from('{"corrections":'), 'PROJECT_JSON_INVALID');
});

test('correction – literal escaped text and shadowing keys survive idempotent adoption', () => {
  const dir = tempDir();
  const file = join(dir, 'project.json');
  const bytes = Buffer.from('{"__proto__":1,"constructor":2,"toString":"\\u0061",' + adoptedBytes.slice(1));
  writeFileSync(file, bytes);
  expect(correctionCommand(['--adopt', dir], correctionNow).exit).toBe(0);
  expect(readFileSync(file).equals(bytes)).toBe(true);
});

test('correction – project symlinks and escaping ancestors are refused', () => {
  const dir = tempDir();
  const other = tempDir();
  const file = join(other, 'project.json');
  writeFileSync(file, adoptedBytes);
  symlinkSync(file, join(dir, 'project.json'));
  symlinkSync(other, join(dir, 'linked'));
  const refused = expect.objectContaining({ code: 'CORRECTION_FILE' });
  expect(() => correctionCommand(['--adopt', dir], correctionNow)).toThrow(refused);
  expect(() => correctionBytes(dir, 'linked/project.json')).toThrow(refused);
  expect(readFileSync(file, 'utf8')).toBe(adoptedBytes);
});

test('correction – sparse CLI arguments receive a usage refusal', () => {
  refuseCorrectionInput(Buffer.from(adoptedBytes), 'CORRECTION_USAGE', new Array<string>(1));
});

test('correction – invalid command times are named refusals', () => {
  for (const now of [NaN, Infinity]) refuseCorrectionInput(Buffer.from(adoptedBytes), 'CORRECTION_USAGE', [], now);
});

test('correction – feedback package paths require strings', () => {
  expect(() => feedbackPackageInput('.', ['package'] as unknown as string, true))
    .toThrow(expect.objectContaining({ code: 'CORRECTION_APPLIED_INVALID' }));
});

function correctionCase(kind: 'rig' | 'parts') {
  const dir = tempDir();
  cpSync(join(import.meta.dir, 'fixtures/correction-api-path', kind), dir, { recursive: true });
  const project = JSON.parse(readFileSync(join(dir, 'project.json'), 'utf8')) as JsonObject;
  const row = (project.corrections as JsonObject[])[0]!;
  const codes = () => {
    const refusals: Finding[] = [];
    checkCorrections({ dir, project, refusals, warnings: [], items: [] }, correctionNow);
    return refusals.map(f => [f.path, f.code]);
  };
  expect(codes()).toEqual([]);
  return { dir, project, row, codes };
}

test('correction – a replacement must reference a string id', () => {
  const { project, row, codes } = correctionCase('parts');
  const next = { ...row, id: 'second', at: '2026-11-04T09:11:00Z', resolves: row.id };
  project.corrections = [row, next];
  expect(codes()).toEqual([]);
  next.resolves = [row.id];
  expect(codes()).toEqual([['corrections[1]', 'CORRECTION_MALFORMED']]);
});

test('correction – sparse correction rows and own extra fields fail the closed shape', () => {
  const { project, row, codes } = correctionCase('parts');
  for (const key of ['__proto__', 'constructor', 'toString']) {
    project.corrections = [{ ...row, [key]: 'extra' }];
    expect(codes()).toEqual([['corrections[0]', 'CORRECTION_MALFORMED']]);
  }
  project.corrections = new Array<JsonObject>(1);
  expect(codes()).toEqual([['corrections[0]', 'CORRECTION_MALFORMED']]);
});

function pendingApiCorrection(legacy: boolean) {
  const sample = correctionCase('rig');
  const { row } = sample;
  row.outcome = null;
  delete row.closure;
  const art = row.artifact as JsonObject;
  art.state = 'preview/pending';
  if (legacy) delete art.review_read;
  sample.project.stage = 'rig-review';
  expect(sample.codes()).toEqual([]);
  return { ...sample, art };
}

test('correction – historical config patch states cannot be singleton arrays', () => {
  const { art, codes } = pendingApiCorrection(true);
  art.state = [art.state];
  expect(codes()).toEqual([['corrections[0]', 'CORRECTION_MALFORMED']]);
});

test('correction – receipt-backed config patch states cannot be singleton arrays', () => {
  const { art, codes } = pendingApiCorrection(false);
  art.state = [art.state];
  expect(codes()).toEqual([['corrections[0]', 'CORRECTION_MALFORMED']]);
});

function unsupportedCorrection(legacy: boolean) {
  const { row, art, codes } = pendingApiCorrection(legacy);
  const unsupported: JsonObject = {
    kind: 'unsupported', operation: 'other', reason: 'No adapter', producer_schema: 'example/1',
    files: [(art.feedback as JsonObject).file], ...(legacy ? {} : { review_read: art.review_read }),
  };
  row.artifact = unsupported;
  expect(codes()).toEqual([]);
  return { unsupported, codes };
}

test('correction – historical unsupported operations require strings', () => {
  const { unsupported, codes } = unsupportedCorrection(true);
  unsupported.operation = ['other'];
  expect(codes()).toEqual([['corrections[0]', 'CORRECTION_MALFORMED']]);
});

test('correction – receipt-backed unsupported operations require strings', () => {
  const { unsupported, codes } = unsupportedCorrection(false);
  unsupported.operation = ['other'];
  expect(codes()).toEqual([['corrections[0]', 'CORRECTION_MALFORMED']]);
});

test('correction – sparse files cannot omit the CLI receipt binding', () => {
  const { unsupported, codes } = unsupportedCorrection(false);
  unsupported.files = new Array<JsonObject>(1);
  expect(codes()).toEqual([['corrections[0]', 'CORRECTION_MALFORMED']]);
});

function checkAlteredApply(change: (summary: JsonObject, file: JsonObject) => void) {
  const { dir, project, row, codes } = correctionCase('rig');
  const art = row.artifact as JsonObject;
  const { feedback, applied } = correctionApplied(dir, art);
  const handoff = (feedback.reviewedSource as JsonObject).handoff as JsonObject;
  change(applied.check as JsonObject, (handoff.files as JsonObject[])[0]!);
  const bytes = Buffer.from(JSON.stringify(feedback));
  const sha256 = correctionHash(bytes);
  const file = { path: `evidence/review-reads/${sha256}.json`, sha256 };
  writeFileSync(join(dir, file.path), bytes);
  (art.feedback as JsonObject).file = file;
  (art.review_read as JsonObject).stdout = file;
  const origin = (project.versions as JsonObject[])[1]!.review_origin as JsonObject;
  origin.applied = applied;
  origin.feedback = file;
  origin.review_read = art.review_read;
  expect(codes()).toEqual([['corrections[0]', 'CORRECTION_APPLIED_INVALID']]);
}

test('correction – checked Apply source must be a string', () => {
  checkAlteredApply(summary => { summary.source = ['check']; });
});

test('correction – rig handoff path cannot be coerced from an array', () => {
  checkAlteredApply((_summary, file) => { file.path = [file.path]; });
});

test('correction – a shadowing check bar cannot hide a failure', () => {
  checkAlteredApply(summary => { summary.bars = { constructor: 'PASS', toString: 'FAIL' }; });
});

function meshCorrectionCase() {
  const { dir, row } = correctionCase('rig');
  const entry: MeshEditEntry = {
    sha256: 'a'.repeat(64),
    edit: {
      skin: 'default', slot: 'piece', attachment: 'piece', basis: 'setup',
      source: { vertexCount: 3, triangleCount: 1, hullLength: 3, hash: 'b'.repeat(64),
        frame: { width: 8, height: 8 }, positions: [[0, 0], [0, 4], [4, 4]] },
      ops: [{ op: 'move', v: 0, from: [0, 0], to: [1, 0] }],
    },
  };
  const model = (row.on as JsonObject).model as MeshDeltaCorrectionAct['source']['model'];
  const act: MeshDeltaCorrectionAct = {
    schema: 'rig-review/act@8', kind: 'review-verdict', actId: 'edit', at: String(row.at),
    source: { sourceHash: 'c'.repeat(64), selector: { kind: 'rig', version: 1 }, model },
    value: { stage: 'rig-review', verdict: 'changes-requested', meshEdits: [entry] },
  };
  const result: MeshEditResult = {
    status: 'superseded',
    problem: { code: 'REMESH_DELTA_ACT_SUPERSEDED', object: 'piece', detail: 'already superseded' },
    input: { actId: act.actId, actSourceHash: act.source.sourceHash, part: entry.edit.attachment,
      payloadSha256: entry.sha256, edit: entry.edit, rig: dir, config: 'config', parts: 'parts', out: 'out' },
  };
  const file = join(dir, 'project.json');
  const before = readFileSync(file);
  const record = (value: MeshDeltaCorrectionAct, results: MeshEditResult[], now = correctionNow) =>
    recordMeshDeltaCorrections(dir, value, results, now);
  expect(record(act, [result])).toEqual([{ status: 'superseded', ...result.problem }]);
  const invalid = (value: MeshDeltaCorrectionAct, results: MeshEditResult[], now = correctionNow) => {
    expect(() => record(value, results, now)).toThrow(expect.objectContaining({ code: 'CORRECTION_MESH_DELTA_INVALID' }));
    expect(readFileSync(file)).toEqual(before);
  };
  return { act, result, invalid };
}

test('correction – a mesh selector cannot impersonate a rig with an array', () => {
  const { act, result, invalid } = meshCorrectionCase();
  invalid({ ...act, source: { ...act.source, selector: { kind: ['rig'] as unknown as 'rig', version: 1 } } }, [result]);
});

test('correction – a mesh act time must be a string', () => {
  const { act, result, invalid } = meshCorrectionCase();
  invalid({ ...act, at: [act.at] as unknown as string }, [result]);
});

test('correction – nonfinite clocks cannot bypass the mesh time guard', () => {
  const { act, result, invalid } = meshCorrectionCase();
  for (const now of [NaN, Infinity]) invalid(act, [result], now);
});

test('correction – sparse mesh edits receive a named refusal', () => {
  const { act, result, invalid } = meshCorrectionCase();
  invalid({ ...act, value: { ...act.value, meshEdits: new Array<MeshEditEntry>(1) } }, [result]);
});

test('correction – sparse Parts results receive a named refusal', () => {
  const { act, invalid } = meshCorrectionCase();
  invalid(act, new Array<MeshEditResult>(1));
});

test('correction – missing or mismatched Parts results cannot complete a mesh act', () => {
  const { act, result, invalid } = meshCorrectionCase();
  invalid(act, []);
  invalid(act, [{ ...result, input: { ...result.input, actId: 'different' } }]);
});

const closureNow = Date.parse('2026-12-01T12:00:00Z');
const closureFile = 'outputs/rig/skeleton.model.json';
const closureHash = jobHash('changed');
const closureSpec = `${closureFile}=${closureHash}`;
const closureInvalid = expect.objectContaining({ code: 'COMMENT_CLOSURE_INVALID' });
const closureBytes = JSON.stringify({
  ...buildCommentAct(join(import.meta.dir, '../templates'), {
    modelPath: closureFile, modelSha: jobHash('before'), manifestPath: 'outputs/parts/parts.json',
    manifestSha: jobHash('manifest'), partSha: jobHash('image'),
  }),
  at: new Date(closureNow - 1000).toISOString(),
});

function closureCase(bytes = closureBytes) {
  const act = decodeReviewAct(closureBytes, 'comments');
  const sha256 = jobHash(bytes);
  const entry = commentEntry(act, 'user', null);
  const receipt = { schema: 'rig-create/review-act@1', kind: 'comments', comment: 0, bytes, sha256, jobId: act.jobId, actId: act.actId };
  const project = { comments: [entry], review_acts: [receipt] };
  const row = { comment: 0, act_sha256: sha256, by: 'agent', at: new Date(closureNow).toISOString(),
    after: [], no_change: true as const, reason: 'Keep this view.' };
  const input = { comment: 0, actSha256: sha256, by: 'agent', ownerOptions: {}, afterSpecs: [], noChange: true, reason: row.reason };
  return { project, row, input };
}

function expectInvalidClosure(project: JsonObject, dir = '.', verify?: number, now = closureNow) {
  const result = checkCommentClosures(dir, project, now, verify);
  expect(result.findings.map(({ code, path }) => ({ code, path }))).toEqual([
    { code: 'COMMENT_CLOSURE_INVALID', path: 'comment_closures[0]' },
  ]);
  expect(result.closed.size).toBe(0);
}

for (const [label, bytes] of [
  ['malformed JSON', closureBytes.slice(0, -1)],
  ['non-object JSON', '[]'],
  ['duplicate key', closureBytes.replace('"text":', '"text":"hidden","text":')],
  ['escaped duplicate key', closureBytes.replace('"text":', '"te\\u0078t":"hidden","text":')],
  ['unpaired surrogate', closureBytes.replace('"text":"', '"text":"\ud800')],
] as const) {
  test(`comment closure – stored closure rejects hash-matched ${label}`, () => {
    const { project, row } = closureCase(bytes);
    expectInvalidClosure({ ...project, comment_closures: [row] });
  });
}

test('comment closure – new closure rejects ambiguous retained words before projection', () => {
  const { project, input } = closureCase(closureBytes.replace('"text":', '"te\\u0078t":"hidden","text":'));
  expect(() => prepareCommentClosure('.', project, closureNow, input)).toThrow(closureInvalid);
});

test('comment closure – non-string after flag has a named refusal', () => {
  for (const value of [null, NaN, Infinity, { toString: 0 }]) {
    expect(() => parseAfterFlag(value as unknown as string)).toThrow(closureInvalid);
  }
});

test('comment closure – sparse and non-array after arguments have a named refusal', () => {
  const { project, input } = closureCase();
  for (const afterSpecs of [new Array<string>(2), null, closureSpec, [null]]) {
    expect(() => prepareCommentClosure('.', project, closureNow,
      { ...input, noChange: false, afterSpecs: afterSpecs as string[] })).toThrow(closureInvalid);
  }
});

test('comment closure – no-change cannot be selected by truthy coercion', () => {
  const { project, input } = closureCase();
  for (const noChange of [[false], 'false', 1]) {
    expect(() => prepareCommentClosure('.', project, closureNow, { ...input, noChange: noChange as unknown as boolean }))
      .toThrow(closureInvalid);
  }
});

test('comment closure – malformed owner option containers cannot stand for absent flags', () => {
  const { project, input } = closureCase();
  for (const ownerOptions of [[], null, 0]) {
    expect(() => prepareCommentClosure('.', project, closureNow, { ...input, ownerOptions: ownerOptions as unknown as Record<string, string> }))
      .toThrow(closureInvalid);
  }
});

test('comment closure – invalid writer clock has a named refusal', () => {
  const { project, input } = closureCase();
  for (const now of [NaN, Infinity, -Infinity, Number.MAX_VALUE]) {
    expect(() => prepareCommentClosure('.', project, now, input)).toThrow(closureInvalid);
  }
});

test('comment closure – non-finite check clock cannot admit a stored closure', () => {
  const { project, row } = closureCase();
  expectInvalidClosure({ ...project, comment_closures: [row] }, '.', undefined, Infinity);
});

test('comment closure – invalid reasons cannot impersonate agent explanations', () => {
  const { project, row } = closureCase();
  for (const reason of [[row.reason], { toString: null }]) {
    const stored = { ...project, comment_closures: [{ ...row, reason }] };
    expectInvalidClosure(stored);
    expect(agentCommentClosureLines(stored)).toEqual([]);
  }
});

test('comment closure – unambiguous escaped words close and replay', () => {
  const { project, input, row } = closureCase(closureBytes.replace('"text":', '"te\\u0078t":'));
  expect(prepareCommentClosure('.', project, closureNow, input)).toEqual({ row, index: 0, replay: false });
  const stored = { ...project, comment_closures: [row] };
  expect(prepareCommentClosure('.', stored, closureNow + 1, input)).toEqual({ row, index: 0, replay: true });
  expect(agentCommentClosureLines(stored)).toHaveLength(1);
});

test('comment closure – sparse rows, shadow keys and non-scalar identities refuse', () => {
  const { project, row } = closureCase();
  expectInvalidClosure({ ...project, comment_closures: new Array<JsonObject>(1) });
  for (const key of ['__proto__', 'constructor', 'toString']) {
    expectInvalidClosure({ ...project, comment_closures: [{ ...row, [key]: true }] });
  }
  for (const comment of [NaN, Infinity, [0], '0']) expectInvalidClosure({ ...project, comment_closures: [{ ...row, comment }] });
  for (const act_sha256 of [[row.act_sha256], { toString: 0 }]) {
    expectInvalidClosure({ ...project, comment_closures: [{ ...row, act_sha256 }] });
  }
  for (const after of [new Array<JsonObject>(1), [{ path: [closureFile], sha256: closureHash }]]) {
    const changed = { comment: 0, act_sha256: row.act_sha256, by: row.by, at: row.at, after };
    expectInvalidClosure({ ...project, comment_closures: [changed] });
  }
});

test('comment closure – after rejects malformed paths and duplicate bindings but accepts literal names', () => {
  for (const path of ['../outside', 'bad\ud800', 'a\0b']) {
    expect(() => parseAfterFlag(`${path}=${closureHash}`)).toThrow(closureInvalid);
  }
  for (const path of ['__proto__', 'constructor', 'toString', 'a=b/🌱']) {
    expect(parseAfterFlag(`${path}=${closureHash}`)).toEqual({ path, sha256: closureHash });
  }
  const { project, input } = closureCase();
  expect(() => prepareCommentClosure('.', project, closureNow, { ...input, noChange: false, afterSpecs: [closureSpec, closureSpec] }))
    .toThrow(closureInvalid);
});

test('comment closure – file and ancestor symlink escapes fail even with matching bytes', () => {
  const root = mkdtempSync(join(tmpdir(), 'closure-links-'));
  try {
    const { project, row } = closureCase();
    const changed = { comment: 0, act_sha256: row.act_sha256, by: row.by, at: row.at, after: [{ path: closureFile, sha256: closureHash }] };
    const stored = { ...project, comment_closures: [changed] };
    const outside = join(root, 'outside');
    mkdirSync(outside);
    writeFileSync(join(outside, 'skeleton.model.json'), 'changed');
    for (const kind of ['file', 'ancestor', 'regular']) {
      const dir = join(root, kind);
      mkdirSync(join(dir, 'outputs'), { recursive: true });
      if (kind === 'ancestor') symlinkSync(outside, join(dir, 'outputs/rig'));
      else {
        mkdirSync(join(dir, 'outputs/rig'));
        if (kind === 'file') symlinkSync(join(outside, 'skeleton.model.json'), join(dir, closureFile));
        else writeFileSync(join(dir, closureFile), 'changed');
      }
      if (kind === 'regular') expect(checkCommentClosures(dir, stored, closureNow, 0).findings).toEqual([]);
      else expectInvalidClosure(stored, dir, 0);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('comment closure – anchored agent closure warns and a claimed incomplete reply refuses', () => {
  const { project, row } = closureCase();
  const anchored = { ...project, comments: [{ ...project.comments[0], comments: [{ anchor: { id: 'pin' } }] }] };
  const legacy = checkCommentClosures('.', { ...anchored, comment_closures: [row] }, closureNow);
  expect(legacy.warnings.map(f => f.code)).toEqual(['COMMENT_NO_CHANGE_OWNER_REPLY_REQUIRED']);
  expect([...legacy.closed]).toEqual([0]);
  const claimed = checkCommentClosures('.', { ...anchored, comment_closures: [{ ...row, by: 'owner' }] }, closureNow);
  expect(claimed.findings.map(f => f.code)).toEqual(['COMMENT_NO_CHANGE_OWNER_REPLY_REQUIRED']);
  expect(claimed.closed.size).toBe(0);
});
