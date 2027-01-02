import { expect, test } from 'bun:test';
import { mkdirSync, readFileSync, readlinkSync, realpathSync, renameSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type JobOwnerHost as AuditHost } from '@rig-c/review/job-host';
import { JOB_BINDING_FILE, writePrivateJson } from '../src/job-outbox.ts';
import { currentJobIdentity } from '../src/job-publication.ts';
import { recordCommand } from '../src/record.ts';
import { tempDir } from './helpers.ts';
import { testClock } from './clock.ts';
import { sceneFixture } from './scene-fixture.ts';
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
