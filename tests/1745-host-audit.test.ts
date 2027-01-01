import { afterEach, expect, mock, spyOn, test } from 'bun:test';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, readdirSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { JobOwnerHost } from '@rig-c/review/job-host';
import * as spawn from '../src/git-spawn.ts';
import { checkTarget, initProject, type InitOptions } from '../src/init.ts';
import { attachCreateJobForClose, closeCreateJob } from '../src/job-close.ts';
import * as hostState from '../src/job-host-state.ts';
import { JOB_BINDING_FILE, type WriterBinding } from '../src/job-outbox.ts';
import { currentJobIdentity } from '../src/job-publication.ts';

const now = Date.parse('2026-12-21T12:00:00Z');
const temporaryRoots: string[] = [];

function sandbox(): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'create-1745-')));
  temporaryRoots.push(root);
  return root;
}

afterEach(() => {
  for (const root of temporaryRoots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function closeFixture(retired = false) {
  const parent = sandbox();
  const root = join(parent, 'project');
  mkdirSync(root);
  const stateDir = join(parent, 'host');
  const identity = currentJobIdentity({
    root,
    stateDir,
    fingerprint: 'rig-create/live-review/1',
    reviewer: { id: 'synthetic-owner', role: 'owner' },
  }, root);
  const binding: WriterBinding = {
    schema: 'rig-create/job-binding@1',
    jobId: 'synthetic-job',
    origin: 'http://127.0.0.1:1',
    fetchCapability: 'a'.repeat(64),
    listenerIncarnation: 'synthetic-listener',
    identity: retired ? { ...identity, readerId: 'synthetic-old-reader' } : identity,
  };
  const locator = { jobId: binding.jobId, origin: binding.origin };
  const project = JSON.stringify({ review_job: locator }) + '\n';
  const projectPath = join(root, 'project.json');
  const bindingPath = join(root, JOB_BINDING_FILE);
  writeFileSync(projectPath, project);
  writeFileSync(bindingPath, JSON.stringify(binding), { mode: 0o600 });
  return { parent, root, stateDir, binding, locator, projectPath, project, bindingPath };
}

function fakeHost(binding: WriterBinding, reused = true) {
  const verbs: string[] = [];
  const stop = mock(() => {});
  const host = {
    origin: binding.origin,
    reused,
    stop,
    session: {
      jobId: binding.jobId,
      authorize() {},
      status: () => ({ generation: 1 }),
      hostCredentials: () => ({ agent: 'synthetic-capability' }),
    },
    ports: {
      async handleJobApi(request: Request) {
        const body = await request.json() as { verb: string };
        verbs.push(body.verb);
        return Response.json({ ok: true, value: { events: [] } });
      },
    },
  } as unknown as JobOwnerHost;
  return { host, verbs, stop };
}

const invalidProject = {
  code: 'PROJECT_JSON_INVALID',
  exitCode: 1,
  message: 'project.json: project record is not a JSON object',
};

const malformedBinding = {
  code: 'JOB_BINDING_INVALID',
  exitCode: 1,
  message: 'project.json: malformed private live-job binding; reopen the job through rig-create job open',
};

function unexpectedAttach(): never {
  throw new Error('unexpected host attachment');
}

test.each([
  ['duplicate locator', (raw: string) => '{"review_job":null,' + raw.slice(1)],
  ['escaped duplicate locator', (raw: string) => '{"review_jo\\u0062":[],' + raw.slice(1)],
  ['overflowing number', (raw: string) => '{"extra":[1e400],' + raw.slice(1)],
  ['invalid UTF-8', (raw: string) => Buffer.concat([Buffer.from('{"extra":"'), Buffer.from([0xc3, 0x28]), Buffer.from('",' + raw.slice(1))])],
] as const)('#1745 close rejects a project record with %s before attachment', async (_label, corrupt) => {
  const { root, projectPath, bindingPath, project } = closeFixture();
  writeFileSync(projectPath, corrupt(project));
  const original = readFileSync(projectPath);
  const binding = readFileSync(bindingPath);
  await expect(closeCreateJob(root, unexpectedAttach)).rejects.toMatchObject(invalidProject);
  expect(readFileSync(projectPath)).toEqual(original);
  expect(readFileSync(bindingPath)).toEqual(binding);
});

test('#1745 close preserves exact refusals for missing or malformed project state', async () => {
  const { root, projectPath, bindingPath } = closeFixture();
  const binding = readFileSync(bindingPath);
  rmSync(projectPath);
  await expect(closeCreateJob(root, unexpectedAttach)).rejects.toMatchObject(invalidProject);
  for (const corrupt of ['null', '[{}]', '{"extra":[,1]}', '{"extra":"\0"}']) {
    writeFileSync(projectPath, corrupt);
    await expect(closeCreateJob(root, unexpectedAttach)).rejects.toMatchObject(invalidProject);
    expect(readFileSync(projectPath, 'utf8')).toBe(corrupt);
  }
  expect(readFileSync(bindingPath)).toEqual(binding);
});

test('#1745 close refuses a project record symlink before attachment', async () => {
  const { root, projectPath, parent, project, bindingPath } = closeFixture();
  const binding = readFileSync(bindingPath);
  const outside = join(parent, 'outside.json');
  writeFileSync(outside, project);
  rmSync(projectPath);
  symlinkSync(outside, projectPath);
  await expect(closeCreateJob(root, unexpectedAttach)).rejects.toMatchObject(invalidProject);
  expect(readlinkSync(projectPath)).toBe(outside);
  expect(readFileSync(outside, 'utf8')).toBe(project);
  expect(readFileSync(bindingPath)).toEqual(binding);
});

test.each([
  ['escaped duplicate identity', (raw: string) => '{"i\\u0064entity":null,' + raw.slice(1)],
  ['invalid UTF-8', (raw: string) => Buffer.concat([Buffer.from('{"extra":"'), Buffer.from([0xc3, 0x28]), Buffer.from('",' + raw.slice(1))])],
] as const)('#1745 close rejects a stored binding with %s before attachment', async (_label, corrupt) => {
  const { root, bindingPath, projectPath } = closeFixture();
  writeFileSync(bindingPath, corrupt(readFileSync(bindingPath, 'utf8')));
  const original = readFileSync(bindingPath);
  const project = readFileSync(projectPath);
  await expect(closeCreateJob(root, unexpectedAttach)).rejects.toMatchObject(malformedBinding);
  expect(readFileSync(bindingPath)).toEqual(original);
  expect(readFileSync(projectPath)).toEqual(project);
});

test.each([
  ['NUL', String.fromCharCode(0)],
  ['lone surrogate', String.fromCharCode(0xd800)],
] as const)('#1745 close rejects a stored state directory containing a %s', async (_label, suffix) => {
  const { root, stateDir, binding, bindingPath } = closeFixture();
  const original = JSON.stringify({ ...binding, identity: { ...binding.identity, stateDir: stateDir + suffix } });
  writeFileSync(bindingPath, original);
  await expect(closeCreateJob(root, unexpectedAttach)).rejects.toMatchObject(malformedBinding);
  expect(readFileSync(bindingPath, 'utf8')).toBe(original);
});

test('#1745 direct close attachment still accepts a caller-supplied binding and maps a missing listener', async () => {
  const { root, binding, bindingPath } = closeFixture();
  const { host } = fakeHost(binding);
  rmSync(bindingPath);
  expect(await attachCreateJobForClose(root, binding, async options => {
    expect(options.reuseOnly?.expected.listenerIncarnation).toBe(binding.listenerIncarnation);
    return host;
  })).toBe(host);
  await expect(attachCreateJobForClose(root, { ...binding, listenerIncarnation: '' }, unexpectedAttach)).rejects.toMatchObject({
    code: 'JOB_HOST_REUSE_MISMATCH',
    message: 'project.json: listenerIncarnation expected=a bound listener found=absent in the private binding; reopen the live job through rig-create job open, then run rig-create job close',
  });
});

test('#1745 close preserves Review’s incarnation-missing report for a same-pin binding', async () => {
  const { root, bindingPath } = closeFixture();
  const original = readFileSync(bindingPath);
  await expect(closeCreateJob(root, async () => attachRefused('incarnation-missing', 'record')))
    .rejects.toMatchObject(offlineRefusal('incarnation-missing', 'record'));
  expect(readFileSync(bindingPath)).toEqual(original);
});

test('#1745 exact locator and ordinary own keys still permit live close', async () => {
  const { root, binding, bindingPath, project, projectPath } = closeFixture();
  const original = '{"__proto__":{"review_job":null},"constructor":{},"extra":[9007199254740991,1.5],' + project.slice(1);
  writeFileSync(projectPath, original);
  const { host, verbs, stop } = fakeHost(binding);
  expect(await closeCreateJob(root, async () => host)).toEqual({ status: 'closed' });
  expect(verbs).toEqual(['next', 'close']);
  expect(stop).toHaveBeenCalledTimes(1);
  expect(existsSync(bindingPath)).toBe(false);
  expect(readFileSync(projectPath, 'utf8')).toBe(original);
});

test.each([
  ['project record', 'project.json', 'project.json: record changed during close; retry against the current record'],
  ['private binding', JOB_BINDING_FILE, 'project.json: private live-job binding changed during close; restore the writer-owned binding'],
] as const)('#1745 close refuses a lock-held %s destination swap before contacting the attached host', async (kind, filename, message) => {
  const { parent, root, binding, bindingPath, projectPath } = closeFixture();
  const { host, verbs, stop } = fakeHost(binding);
  const path = join(root, filename);
  const retained = join(parent, 'retained');
  const before = readFileSync(path);
  await expect(closeCreateJob(root, async () => {
    expect(readdirSync(join(root, '.rig-create-job-write.lock'))).toHaveLength(1);
    renameSync(path, retained);
    if (kind === 'project record') symlinkSync(retained, path);
    else writeFileSync(path, before, { mode: 0o600 });
    return host;
  })).rejects.toMatchObject({ code: 'JOB_BINDING_INVALID', exitCode: 1, message });
  expect(verbs).toEqual([]);
  expect(stop).toHaveBeenCalledTimes(1);
  expect(readFileSync(retained)).toEqual(before);
  expect(lstatSync(projectPath).isSymbolicLink()).toBe(kind === 'project record');
  expect(readFileSync(bindingPath, 'utf8')).toBe(JSON.stringify(binding));
  expect(existsSync(join(root, '.rig-create-job-write.lock'))).toBe(false);
});

function attachRefused(reason: string, phase: string): never {
  throw Object.assign(new Error('synthetic attach refusal'), { code: 'JOB_HOST_ATTACH_REFUSED', reason, phase });
}

function offlineRefusal(reason: string, phase: string) {
  return { code: 'JOB_HOST_ATTACH_REFUSED', exitCode: 1, message: expect.stringContaining(`reason=${reason}, phase=${phase}`) };
}

function fakeStore(stateDir: string, withDatabase: boolean): string {
  mkdirSync(stateDir, { mode: 0o700 });
  if (withDatabase) writeFileSync(join(stateDir, 'jobs.sqlite'), 'synthetic store recognized by the fake host', { mode: 0o600 });
  const control = join(stateDir, 'job-ui');
  mkdirSync(control, { mode: 0o700 });
  return control;
}

test('#1745 stopped close refuses a disappeared store before starting a fallback host', async () => {
  const { root, binding, bindingPath, stateDir } = closeFixture(true);
  const control = fakeStore(stateDir, false);
  const { host, verbs } = fakeHost(binding, false);
  const probe = spyOn(hostState, 'hostPortRefuses').mockResolvedValue(true);
  let attempts = 0;
  try {
    await expect(closeCreateJob(root, async options => {
      attempts++;
      if (options.reuseOnly) attachRefused('probe', 'record');
      return host;
    })).rejects.toMatchObject(offlineRefusal('probe', 'record'));
    expect(attempts).toBe(1);
    expect(verbs).toEqual([]);
    expect(readdirSync(control)).toEqual([]);
    expect(existsSync(bindingPath)).toBe(true);
  } finally { probe.mockRestore(); }
});

test.each(['corrupt', 'dangling'] as const)('#1745 stopped close refuses a %s descriptor for a closed row', async kind => {
  const { root, binding, bindingPath, stateDir } = closeFixture(true);
  const control = fakeStore(stateDir, true);
  const descriptorPath = join(control, `${binding.jobId}.json`);
  const missing = join(control, 'missing.json');
  if (kind === 'corrupt') writeFileSync(descriptorPath, 'null', { mode: 0o600 });
  else symlinkSync(missing, descriptorPath);
  const probe = spyOn(hostState, 'hostPortRefuses').mockResolvedValue(true);
  try {
    await expect(closeCreateJob(root, async () => attachRefused('closed', 'state')))
      .rejects.toMatchObject(offlineRefusal('closed', 'state'));
    if (kind === 'corrupt') expect(readFileSync(descriptorPath, 'utf8')).toBe('null');
    else expect(readlinkSync(descriptorPath)).toBe(missing);
    expect(existsSync(bindingPath)).toBe(true);
  } finally { probe.mockRestore(); }
});

test('#1745 stopped close cannot restore a descriptor through a lock-held directory swap', async () => {
  const { root, binding, bindingPath, parent, locator, stateDir } = closeFixture(true);
  const control = fakeStore(stateDir, true);
  const descriptorName = `${binding.jobId}.json`;
  const original = JSON.stringify({ ...locator, listenerIncarnation: binding.listenerIncarnation });
  writeFileSync(join(control, descriptorName), original, { mode: 0o600 });
  const outside = join(parent, 'outside');
  mkdirSync(outside);
  const outsideDescriptor = join(outside, descriptorName);
  writeFileSync(outsideDescriptor, 'outside sentinel', { mode: 0o600 });
  const retained = join(stateDir, 'retained');
  const probe = spyOn(hostState, 'hostPortRefuses').mockResolvedValue(true);
  let attempts = 0;
  try {
    await expect(closeCreateJob(root, async options => {
      attempts++;
      if (options.reuseOnly) attachRefused('probe', 'record');
      expect(readdirSync(join(root, '.rig-create-job-write.lock'))).toHaveLength(1);
      renameSync(control, retained);
      symlinkSync(outside, control);
      throw new Error('temporary host start failed after the swap');
    })).rejects.toMatchObject(offlineRefusal('probe', 'record'));
    expect(attempts).toBe(2);
    expect(readFileSync(outsideDescriptor, 'utf8')).toBe('outside sentinel');
    expect(readFileSync(join(retained, descriptorName), 'utf8')).toBe(original);
    expect(readlinkSync(control)).toBe(outside);
    expect(existsSync(bindingPath)).toBe(true);
  } finally { probe.mockRestore(); }
});

test('#1745 init writes the project and guides through a stable parent alias', () => {
  const root = sandbox();
  const parent = join(root, 'projects');
  mkdirSync(parent);
  symlinkSync(parent, join(root, 'alias'));
  const target = join(root, 'alias', 'new', 'project');
  const command = spyOn(spawn, 'spawnCommandSync').mockImplementation(() => {
    throw new Error('stop before git init');
  });
  try {
    expect(() => initProject(target, { install: false, now })).toThrow('stop before git init');
    expect(command).toHaveBeenCalledTimes(1);
    expect(command.mock.calls[0]?.[0]).toEqual(['git', 'init', '-q']);
    expect(JSON.parse(readFileSync(join(target, 'project.json'), 'utf8')).name).toBe('project');
    for (const file of ['AGENTS.md', 'CLAUDE.md', 'AGENT-REFERENCE.md', 'package.json', 'inputs/references/.gitkeep', 'evidence/.gitkeep']) {
      expect(lstatSync(join(parent, 'new', 'project', file)).isFile()).toBe(true);
    }
  } finally { command.mockRestore(); }
});

test.each([true, false])('#1745 init refuses a destination symlink (referent exists: %s)', present => {
  const parent = sandbox();
  const outside = join(parent, 'outside');
  if (present) mkdirSync(outside);
  const target = join(parent, 'target');
  symlinkSync(outside, target);
  const command = spyOn(spawn, 'spawnCommandSync').mockImplementation(() => { throw new Error('unexpected init subprocess'); });
  try {
    expect(() => initProject(target, { install: false, now })).toThrow(expect.objectContaining({
      code: 'INIT_NOT_A_DIRECTORY', exitCode: 1, message: `${target} exists and is not a directory`,
    }));
    expect(command).not.toHaveBeenCalled();
    expect(readlinkSync(target)).toBe(outside);
    if (present) expect(readdirSync(outside)).toEqual([]);
    else expect(existsSync(outside)).toBe(false);
  } finally { command.mockRestore(); }
});

test('#1745 init rechecks a destination populated during preflight', () => {
  const target = join(sandbox(), 'target');
  mkdirSync(target);
  expect(() => checkTarget(target)).not.toThrow();
  const record = join(target, 'project.json');
  const original = 'record created by another writer';
  const options: InitOptions = {
    install: false,
    now,
    get ownerLanguage() {
      writeFileSync(record, original);
      return undefined;
    },
  };
  const command = spyOn(spawn, 'spawnCommandSync').mockImplementation(() => { throw new Error('unexpected init subprocess'); });
  try {
    expect(() => initProject(target, options)).toThrow(expect.objectContaining({
      code: 'INIT_DIR_NOT_EMPTY', exitCode: 1, message: `${target} is not empty (1 entries: project.json)`,
    }));
    expect(command).not.toHaveBeenCalled();
    expect(readFileSync(record, 'utf8')).toBe(original);
    expect(readdirSync(target)).toEqual(['project.json']);
  } finally { command.mockRestore(); }
});

test('#1745 init rechecks a missing destination whose ancestor was redirected during preflight', () => {
  const parent = sandbox();
  const intended = join(parent, 'intended');
  const outside = join(parent, 'outside');
  const retained = join(parent, 'retained');
  const target = join(intended, 'new', 'project');
  mkdirSync(intended);
  mkdirSync(outside);
  const options: InitOptions = {
    install: false,
    now,
    get ownerLanguage() {
      renameSync(intended, retained);
      symlinkSync(outside, intended);
      return undefined;
    },
  };
  const command = spyOn(spawn, 'spawnCommandSync').mockImplementation(() => { throw new Error('unexpected init subprocess'); });
  try {
    expect(() => initProject(target, options)).toThrow(expect.objectContaining({
      code: 'INIT_NOT_A_DIRECTORY', exitCode: 1,
      message: `${target} changed while initializing; choose a new or empty directory and retry`,
    }));
    expect(command).not.toHaveBeenCalled();
    expect(readlinkSync(intended)).toBe(outside);
    expect(readdirSync(outside)).toEqual([]);
    expect(readdirSync(retained)).toEqual([]);
  } finally { command.mockRestore(); }
});
