import { afterEach, expect, test } from 'bun:test';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { attachCreateJobForClose, closeHostOptions, failClosedCloseEnumerate, failClosedCloseInstallBinding, failClosedCloseReadPublished } from '../src/job-close.ts';
import { attachCreateJob, closeCreateJob, openCreateJob, publishPending, reconcileCreateJob } from '../src/job-host.ts';
import { reportOwnerSubmitRefusal } from '../src/job-refusal.ts';
import { enqueuePublication, failPublication, jobHash, jobPrivateRoot, pendingPublications, readWriterBinding } from '../src/job-outbox.ts';
import { currentJobIdentity, partsEnumerator, prepareLiveManifest } from '../src/job-publication.ts';
import { CLI, now, OLD_ENUMERATOR_VERSION, OLD_READER_ID, hosts, cleanupJobs, setupProject, openLegacyBoundHost } from './job-close-retirement-fixture.ts';

afterEach(cleanupJobs);

test('closeHostOptions wires fail-closed callbacks so close attach can never serve old identity with new producer logic', async () => {
  const { root } = setupProject();
  const { host, binding } = await openLegacyBoundHost(root, {
    enumeratorVersion: OLD_ENUMERATOR_VERSION,
    readerId: OLD_READER_ID,
  });
  const opts = closeHostOptions(binding);
  expect(opts.readerId).toBe(OLD_READER_ID);
  expect(opts.partsEnumerator?.version).toBe(OLD_ENUMERATOR_VERSION);
  expect(opts.readPublished).toBe(failClosedCloseReadPublished);
  expect(opts.partsEnumerator?.enumerate).toBe(failClosedCloseEnumerate);
  expect(opts.installWriterBinding).toBe(failClosedCloseInstallBinding);
  expect(opts.onRefusal).toBe(reportOwnerSubmitRefusal);

  await expect(opts.readPublished!({
    root,
    record: { path: 'project.json', sha256: '0'.repeat(64) },
    result: { path: 'review-live-v1.json', selector: { kind: 'rig', version: 1 } },
  })).rejects.toMatchObject({ code: 'JOB_HOST_REUSE_MISMATCH' });
  expect(() => opts.partsEnumerator!.enumerate(root)).toThrow(expect.objectContaining({ code: 'JOB_HOST_REUSE_MISMATCH' }));
  await expect(opts.installWriterBinding!({
    jobId: binding.jobId,
    origin: binding.origin,
    fetchCapability: binding.fetchCapability,
  })).rejects.toMatchObject({ code: 'JOB_HOST_REUSE_MISMATCH' });

  const attached = await attachCreateJobForClose(root, binding);
  try {
    expect(attached.reused).toBe(true);
    expect(attached.session.jobId).toBe(binding.jobId);
    expect(() => attached.session.authorize('consumer', `Bearer ${binding.fetchCapability}`)).not.toThrow();
    expect(() => attached.session.authorize('consumer', `Bearer ${'0'.repeat(64)}`)).toThrow();
  } finally {
    attached.stop();
  }
  expect(host.session.status().status).toBe('active');
});

test('closeCreateJob retires a live host bound with an older enumeratorVersion and readerId, revokes the grant, and keeps project.json byte-identical while normal attach/reconcile stay strict', async () => {
  const { root, project } = setupProject();
  const { host, binding } = await openLegacyBoundHost(root, {
    enumeratorVersion: OLD_ENUMERATOR_VERSION,
    readerId: OLD_READER_ID,
  });
  const beforeProjectBytes = readFileSync(join(root, 'project.json'));
  const beforeProjectSha256 = jobHash(beforeProjectBytes);

  // Normal attach / publish / reconcile must stay strict against the current identity.
  const manifestPath = prepareLiveManifest(root, project, 1);
  const entry = enqueuePublication(root, binding, { path: manifestPath, selector: { kind: 'rig', version: 1 } });
  await expect(attachCreateJob(entry)).rejects.toMatchObject({ code: 'JOB_HOST_REUSE_MISMATCH' });
  await expect(publishPending(entry)).rejects.toMatchObject({ code: 'JOB_HOST_REUSE_MISMATCH' });
  await expect(reconcileCreateJob(root)).rejects.toMatchObject({ code: 'JOB_PUBLISH_PENDING' });
  expect(pendingPublications(root)[0]?.failure?.code).toBe('JOB_HOST_REUSE_MISMATCH');
  expect(host.session.status().generation).toBe(0);
  expect(host.session.status().status).toBe('active');

  // Pending publication blocks close until reconciled or cleared.
  await expect(closeCreateJob(root)).rejects.toMatchObject({ code: 'JOB_PUBLISH_PENDING' });
  expect(host.session.status().status).toBe('active');

  // Clear the synthetic pending receipt so close can proceed.
  rmSync(join(jobPrivateRoot(root), 'outbox'), { recursive: true, force: true });

  // Before close, the consumer fetchCapability is authorized on the live session.
  expect(() => host.session.authorize('consumer', `Bearer ${binding.fetchCapability}`)).not.toThrow();
  expect(host.session.writerGrant()).toEqual({ jobId: binding.jobId, fetchCapability: binding.fetchCapability });

  // Close-specific retirement succeeds using the stored binding and valid close authority.
  await closeCreateJob(root);
  expect(host.session.status().status).toBe('closed');
  expect(() => host.session.authorize('consumer', `Bearer ${binding.fetchCapability}`)).toThrow();
  expect(() => host.session.writerGrant()).toThrow();
  const postCloseFetch = await host.ports.handleJobApi(new Request(`${host.origin}/jobs/${binding.jobId}/api`, {
    method: 'POST',
    headers: { authorization: `Bearer ${binding.fetchCapability}`, 'content-type': 'application/json' },
    body: JSON.stringify({ schema: 'rig-review/job-api@2', verb: 'fetch-act', jobId: binding.jobId, actId: 'act-1', requestId: 'req-1' }),
  }));
  expect((await postCloseFetch.json() as { ok: boolean; error?: { code: string } })).toMatchObject({
    ok: false,
    error: { code: 'JOB_CLOSED' },
  });
  expect(readWriterBinding(root)).toBeNull();
  const afterProjectBytes = readFileSync(join(root, 'project.json'));
  expect(afterProjectBytes).toEqual(beforeProjectBytes);
  expect(jobHash(afterProjectBytes)).toBe(beforeProjectSha256);

  // Subsequent open at the current pin succeeds with a fresh jobId and fetchCapability.
  const next = await openCreateJob(root, { id: 'synthetic-owner', role: 'owner' }, now);
  hosts.push(next);
  const nextBinding = readWriterBinding(root)!;
  expect(next.session.jobId).not.toBe(binding.jobId);
  expect(nextBinding.fetchCapability).not.toBe(binding.fetchCapability);
  expect(nextBinding.identity.enumeratorVersion).toBe(partsEnumerator.version);
  expect(nextBinding.identity.readerId).toBe(currentJobIdentity(nextBinding.identity, root).readerId);
});

test('CLI job close retires a live host bound with an older enumeratorVersion and keeps project.json byte-identical', async () => {
  const { root } = setupProject();
  const { host, binding } = await openLegacyBoundHost(root, { enumeratorVersion: '2.45.0' });
  const beforeProjectBytes = readFileSync(join(root, 'project.json'));
  const beforeProjectSha256 = jobHash(beforeProjectBytes);

  expect(host.session.status().generation).toBe(0);
  const reuse = Bun.spawnSync([
    process.execPath, CLI, 'job', 'open', root, '--reviewer', 'synthetic-owner', '--role', 'owner',
  ], { cwd: root, stdout: 'pipe', stderr: 'pipe' });
  expect(reuse.exitCode).toBe(1);
  const detail = reuse.stderr.toString();
  expect(detail).toContain('JOB_HOST_REUSE_MISMATCH');
  expect(detail).toContain('enumeratorVersion expected="2.45.0" found=' + JSON.stringify(partsEnumerator.version));
  expect(detail).toContain('if the change was unintended, restore the bound host configuration');
  expect(detail).toContain('For an intended pin or hook bump, follow job retirement (docs/JOB-RETIREMENT.md): run rig-create job close <project>');
  expect(host.session.writerGrant()).toEqual({ jobId: binding.jobId, fetchCapability: binding.fetchCapability });
  expect(readFileSync(join(root, 'project.json'))).toEqual(beforeProjectBytes);

  const child = Bun.spawn([process.execPath, CLI, 'job', 'close', root], { cwd: root, stdout: 'pipe', stderr: 'pipe' });
  const [stdout, stderr, exit] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  expect({ exit, stdout: stdout.trim(), stderr }).toEqual({ exit: 0, stdout: 'job: closed', stderr: '' });
  expect(host.session.status().status).toBe('closed');
  expect(() => host.session.authorize('consumer', `Bearer ${binding.fetchCapability}`)).toThrow();
  expect(readWriterBinding(root)).toBeNull();
  const afterProjectBytes = readFileSync(join(root, 'project.json'));
  expect(afterProjectBytes).toEqual(beforeProjectBytes);
  expect(jobHash(afterProjectBytes)).toBe(beforeProjectSha256);
});

test('#535 explicit close recovery archives refused pending publications without acknowledging or changing the record', async () => {
  const { root, project } = setupProject();
  const host = await openCreateJob(root, { id: 'synthetic-owner', role: 'owner' }, now);
  hosts.push(host);
  const path = prepareLiveManifest(root, project, 1);
  const entry = enqueuePublication(root, readWriterBinding(root)!, { path, selector: { kind: 'rig', version: 1 } });
  const before = readFileSync(join(root, 'project.json'));
  await expect(closeCreateJob(root, undefined, true)).rejects.toMatchObject({ code: 'JOB_PUBLISH_PENDING' });
  failPublication(root, entry, { code: 'JOB_PUBLICATION_INVALID', message: 'project.json: planted refusal; restore retained sources' });
  await expect(closeCreateJob(root)).rejects.toMatchObject({ code: 'JOB_PUBLISH_PENDING', message: expect.stringContaining('job close --retire-refused') });
  const receipt = pendingPublications(root)[0]!;
  const child = Bun.spawn([process.execPath, CLI, 'job', 'close', root, '--retire-refused'], { stdout: 'pipe', stderr: 'pipe' });
  const [exit, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
  expect({ exit, stdout: stdout.trim(), stderr }).toEqual({ exit: 0, stdout: 'job: closed', stderr: '' });
  expect(host.session.status().status).toBe('closed');
  expect(pendingPublications(root)).toEqual([]);
  expect(JSON.parse(readFileSync(join(jobPrivateRoot(root), 'retired-publications', `${entry.id}.json`), 'utf8'))).toEqual(receipt);
  expect(readFileSync(join(root, 'project.json'))).toEqual(before);
  expect(readWriterBinding(root)).toBeNull();
  expect(existsSync(join(jobPrivateRoot(root), 'acknowledged-publications'))).toBe(false);
});
