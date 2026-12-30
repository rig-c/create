import { afterEach, expect, test } from 'bun:test';
import { cpSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { startJobHost } from '@rig-c/review/job-host';
import { closeCreateJob } from '../src/job-host.ts';
import { JOB_BINDING_FILE, readWriterBinding, writePrivateJson, type WriterBinding } from '../src/job-outbox.ts';
import { OLD_ENUMERATOR_VERSION, cleanupJobs, setupProject, openLegacyBoundHost, storedJobActive } from './job-close-retirement-fixture.ts';

afterEach(cleanupJobs);

test('wrong or copied root, replaced root inode, tampered descriptor/binding fields, and wrong close authority refuse before retiring a host, and only a matching binding is removed', async () => {
  const { root: originalRoot } = setupProject();
  const { host: originalHost, binding: originalBinding } = await openLegacyBoundHost(originalRoot, {
    enumeratorVersion: OLD_ENUMERATOR_VERSION,
  });

  // 1. Direct copied binding in another root refuses JOB_HOST_REUSE_MISMATCH on root without contacting or retiring originalHost.
  const { root: copyRoot } = setupProject();
  cpSync(join(originalRoot, 'project.json'), join(copyRoot, 'project.json'));
  writePrivateJson(join(copyRoot, JOB_BINDING_FILE), originalBinding, true);
  const copyBeforeBytes = readFileSync(join(copyRoot, 'project.json'));
  let contactedHost = false;
  await expect(closeCreateJob(copyRoot, async opts => {
    contactedHost = true;
    return await startJobHost(opts);
  })).rejects.toMatchObject({
    code: 'JOB_HOST_REUSE_MISMATCH',
    message: expect.stringContaining('root'),
  });
  expect(contactedHost).toBe(false);
  expect(originalHost.session.status().status).toBe('active');
  expect(readFileSync(join(copyRoot, 'project.json'))).toEqual(copyBeforeBytes);

  // 2. Copied binding with tampered identity.root = copyRoot still pointing at originalHost stateDir/jobId/origin refuses on root in local SQLite check before retiring originalHost.
  writePrivateJson(join(copyRoot, JOB_BINDING_FILE), {
    ...originalBinding,
    identity: { ...originalBinding.identity, root: copyRoot },
  }, true);
  await expect(closeCreateJob(copyRoot)).rejects.toMatchObject({
    code: 'JOB_HOST_REUSE_MISMATCH',
    message: expect.stringContaining('root'),
  });
  expect(originalHost.session.status().status).toBe('active');

  // 3. Wrong close authority (tampered fetchCapability) on the bound root refuses JOB_BINDING_INVALID before close and preserves active host + binding.
  const originalBeforeBytes = readFileSync(join(originalRoot, 'project.json'));
  writePrivateJson(join(originalRoot, JOB_BINDING_FILE), {
    ...originalBinding,
    fetchCapability: '0'.repeat(64),
  }, true);
  await expect(closeCreateJob(originalRoot)).rejects.toMatchObject({
    code: 'JOB_BINDING_INVALID',
  });
  expect(originalHost.session.status().status).toBe('active');
  expect(existsSync(join(originalRoot, JOB_BINDING_FILE))).toBe(true);
  expect(readFileSync(join(originalRoot, 'project.json'))).toEqual(originalBeforeBytes);

  // 4. Missing listenerIncarnation (pre-incarnation binding shape) refuses JOB_HOST_REUSE_MISMATCH, and an unsupported enumeratorVersion refuses JOB_BINDING_INVALID via Review's contract parser without retiring originalHost.
  const withoutIncarnation = { ...originalBinding } as Record<string, unknown>;
  delete withoutIncarnation.listenerIncarnation;
  writePrivateJson(join(originalRoot, JOB_BINDING_FILE), withoutIncarnation, true);
  await expect(closeCreateJob(originalRoot)).rejects.toMatchObject({
    code: 'JOB_HOST_REUSE_MISMATCH',
    message: expect.stringContaining('listenerIncarnation'),
  });
  expect(originalHost.session.status().status).toBe('active');

  writePrivateJson(join(originalRoot, JOB_BINDING_FILE), {
    ...originalBinding,
    identity: { ...originalBinding.identity, enumeratorVersion: '2.24.0' },
  }, true);
  await expect(closeCreateJob(originalRoot)).rejects.toMatchObject({
    code: 'JOB_BINDING_INVALID',
  });
  expect(originalHost.session.status().status).toBe('active');

  // 5. Wrong listenerIncarnation, origin, jobId, stateDir, descriptor fields (readerId, partsEnumeratorVersion), or reviewer refuses without retiring originalHost.
  for (const [label, mutated, expectedCode] of [
    ['listenerIncarnation', { ...originalBinding, listenerIncarnation: '33333333-3333-4333-8333-333333333333' }, 'JOB_HOST_REUSE_MISMATCH'],
    ['origin', { ...originalBinding, origin: 'http://127.0.0.1:43199' }, 'JOB_HOST_REUSE_MISMATCH'],
    ['jobId', { ...originalBinding, jobId: 'job-unrelated-id' }, 'JOB_HOST_REUSE_MISMATCH'],
    ['readerId', { ...originalBinding, identity: { ...originalBinding.identity, readerId: 'rig-create/publication-reader/999' } }, 'JOB_HOST_REUSE_MISMATCH'],
    ['partsEnumeratorVersion', { ...originalBinding, identity: { ...originalBinding.identity, enumeratorVersion: '2.34.0' } }, 'JOB_HOST_REUSE_MISMATCH'],
    ['reviewer.id', { ...originalBinding, identity: { ...originalBinding.identity, reviewer: { id: 'other-user', role: 'owner' as const } } }, 'JOB_HOST_REUSE_MISMATCH'],
    ['reviewer.role', { ...originalBinding, identity: { ...originalBinding.identity, reviewer: { id: 'synthetic-owner', role: 'delegate' as const } } }, 'JOB_HOST_REUSE_MISMATCH'],
    ['state', { ...originalBinding, identity: { ...originalBinding.identity, stateDir: `${originalBinding.identity.stateDir}-missing` } }, 'JOB_HOST_ATTACH_REFUSED'],
  ] as const) {
    writePrivateJson(join(originalRoot, JOB_BINDING_FILE), mutated, true);
    await expect(closeCreateJob(originalRoot)).rejects.toMatchObject({
      code: expectedCode,
      message: expect.stringContaining(label),
    });
    expect(originalHost.session.status().status).toBe('active');
    expect(existsSync(join(originalRoot, JOB_BINDING_FILE))).toBe(true);
  }

  // 6. Replaced root inode at the same path refuses JOB_HOST_ATTACH_REFUSED (reason=replaced, phase=state) without retiring originalHost.
  writePrivateJson(join(originalRoot, JOB_BINDING_FILE), originalBinding, true);
  const backupRoot = `${originalRoot}-backup`;
  renameSync(originalRoot, backupRoot);
  try {
    mkdirSync(originalRoot, { mode: 0o700 });
    cpSync(join(backupRoot, 'project.json'), join(originalRoot, 'project.json'));
    writePrivateJson(join(originalRoot, JOB_BINDING_FILE), originalBinding, true);
    await expect(closeCreateJob(originalRoot)).rejects.toMatchObject({
      code: 'JOB_HOST_ATTACH_REFUSED',
      message: expect.stringContaining('reason=replaced, phase=state'),
    });
    expect(originalHost.session.status().status).toBe('active');
  } finally {
    rmSync(originalRoot, { recursive: true, force: true });
    renameSync(backupRoot, originalRoot);
  }

  // 7. If the binding on disk no longer matches the binding being closed, close refuses to delete the replacement binding.
  writePrivateJson(join(originalRoot, JOB_BINDING_FILE), originalBinding, true);
  const replacementBinding: WriterBinding = {
    ...originalBinding,
    jobId: 'job-replacement-after-attach',
  };
  await expect(closeCreateJob(originalRoot, async opts => {
    const attached = await startJobHost(opts);
    writePrivateJson(join(originalRoot, JOB_BINDING_FILE), replacementBinding, true);
    return attached;
  })).rejects.toMatchObject({ code: 'JOB_BINDING_INVALID' });
  expect(readWriterBinding(originalRoot)).toEqual(replacementBinding);
  expect(readFileSync(join(originalRoot, 'project.json'))).toEqual(originalBeforeBytes);
});

test('#1076 stopped older-pin close still refuses copied, replaced, tampered or unauthorized bindings', async () => {
  const { root: originalRoot } = setupProject();
  const { host: originalHost, binding: originalBinding } = await openLegacyBoundHost(originalRoot, {
    enumeratorVersion: '2.44.0',
  });
  const descriptorPath = join(originalBinding.identity.stateDir, 'job-ui', `${originalBinding.jobId}.json`);
  const originalDescriptor = readFileSync(descriptorPath);
  const originalBytes = readFileSync(join(originalRoot, 'project.json'));
  originalHost.stop();

  // 1. Copied binding in another root (direct copy and tampered identity.root) refuses without retiring originalRoot's job.
  const { root: copyRoot } = setupProject();
  cpSync(join(originalRoot, 'project.json'), join(copyRoot, 'project.json'));
  writePrivateJson(join(copyRoot, JOB_BINDING_FILE), originalBinding, true);
  await expect(closeCreateJob(copyRoot)).rejects.toMatchObject({
    code: 'JOB_HOST_REUSE_MISMATCH',
    message: expect.stringContaining('root'),
  });
  writePrivateJson(join(copyRoot, JOB_BINDING_FILE), {
    ...originalBinding,
    identity: { ...originalBinding.identity, root: copyRoot },
  }, true);
  await expect(closeCreateJob(copyRoot)).rejects.toMatchObject({
    code: 'JOB_HOST_REUSE_MISMATCH',
    message: expect.stringContaining('root'),
  });
  expect(storedJobActive(originalBinding.identity.stateDir, originalBinding.jobId)).toBe(1);

  // 2. Tampered fetchCapability, non-canonical missing stateDir, and mismatched binding/descriptor fields refuse and preserve state.
  writePrivateJson(join(originalRoot, JOB_BINDING_FILE), {
    ...originalBinding,
    fetchCapability: '0'.repeat(64),
  }, true);
  await expect(closeCreateJob(originalRoot)).rejects.toMatchObject({ code: 'JOB_BINDING_INVALID' });
  expect(storedJobActive(originalBinding.identity.stateDir, originalBinding.jobId)).toBe(1);
  expect(readFileSync(descriptorPath)).toEqual(originalDescriptor);

  for (const [label, mutated, expectedCode] of [
    ['listenerIncarnation', { ...originalBinding, listenerIncarnation: '33333333-3333-4333-8333-333333333333' }, 'JOB_HOST_REUSE_MISMATCH'],
    ['origin', { ...originalBinding, origin: 'http://127.0.0.1:43199' }, 'JOB_HOST_REUSE_MISMATCH'],
    ['jobId', { ...originalBinding, jobId: 'job-unrelated-id' }, 'JOB_HOST_REUSE_MISMATCH'],
    ['fingerprint', { ...originalBinding, identity: { ...originalBinding.identity, fingerprint: 'rig-create/other/1' } }, 'JOB_HOST_REUSE_MISMATCH'],
    ['reviewer.id', { ...originalBinding, identity: { ...originalBinding.identity, reviewer: { id: 'other-user', role: 'owner' as const } } }, 'JOB_HOST_REUSE_MISMATCH'],
    ['reviewer.role', { ...originalBinding, identity: { ...originalBinding.identity, reviewer: { id: 'synthetic-owner', role: 'delegate' as const } } }, 'JOB_HOST_REUSE_MISMATCH'],
    ['state', { ...originalBinding, identity: { ...originalBinding.identity, stateDir: `${originalBinding.identity.stateDir}-missing` } }, 'JOB_HOST_ATTACH_REFUSED'],
  ] as const) {
    writePrivateJson(join(originalRoot, JOB_BINDING_FILE), mutated, true);
    await expect(closeCreateJob(originalRoot)).rejects.toMatchObject({
      code: expectedCode,
      message: expect.stringContaining(label),
    });
    expect(storedJobActive(originalBinding.identity.stateDir, originalBinding.jobId)).toBe(1);
    expect(existsSync(join(originalRoot, JOB_BINDING_FILE))).toBe(true);
  }

  // 3. Replaced root inode at the same path still refuses JOB_HOST_ATTACH_REFUSED (reason=replaced, phase=state).
  writePrivateJson(join(originalRoot, JOB_BINDING_FILE), originalBinding, true);
  const backupRoot = `${originalRoot}-backup`;
  renameSync(originalRoot, backupRoot);
  try {
    mkdirSync(originalRoot, { mode: 0o700 });
    cpSync(join(backupRoot, 'project.json'), join(originalRoot, 'project.json'));
    writePrivateJson(join(originalRoot, JOB_BINDING_FILE), originalBinding, true);
    await expect(closeCreateJob(originalRoot)).rejects.toMatchObject({
      code: 'JOB_HOST_ATTACH_REFUSED',
      message: expect.stringContaining('reason=replaced, phase=state'),
    });
    expect(storedJobActive(originalBinding.identity.stateDir, originalBinding.jobId)).toBe(1);
  } finally {
    rmSync(originalRoot, { recursive: true, force: true });
    renameSync(backupRoot, originalRoot);
  }

  // 4. Copied binding pointing at another root's absent stateDir also refuses JOB_HOST_ATTACH_REFUSED.
  expect(readFileSync(join(originalRoot, 'project.json'))).toEqual(originalBytes);
  await closeCreateJob(originalRoot);
  expect(storedJobActive(originalBinding.identity.stateDir, originalBinding.jobId)).toBe(0);
  rmSync(originalBinding.identity.stateDir, { recursive: true, force: true });
  writePrivateJson(join(copyRoot, JOB_BINDING_FILE), {
    ...originalBinding,
    identity: { ...originalBinding.identity, root: copyRoot },
  }, true);
  await expect(closeCreateJob(copyRoot)).rejects.toMatchObject({ code: 'JOB_HOST_ATTACH_REFUSED' });
  expect(existsSync(join(copyRoot, JOB_BINDING_FILE))).toBe(true);
});
