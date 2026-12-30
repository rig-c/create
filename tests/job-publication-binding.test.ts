import { expect, test } from 'bun:test';
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { startJobHost } from '@rig-c/review/job-host';
import { closeCreateJob, openCreateJob, publishPending, reconcileCreateJob } from '../src/job-host.ts';
import { acquireJobLock, cancelUncommittedIntent, enqueuePublication, failPublication, JOB_BINDING_FILE, jobHash, jobPrivateRoot, pendingPublications, publicationVersionHash, readAcknowledgedPublication, readWriterBinding, reconcilePublication, writePrivateJson } from '../src/job-outbox.ts';
import { jobRuntimeExecArgv } from '../src/job-writer.ts';
import { partsEnumerator, prepareLiveManifest, readPublished, readRecordPublished } from '../src/job-publication.ts';
import { checkProject, formatReport } from '../src/check.ts';
import { refuse } from '../src/refusal.ts';
import type { JsonObject } from '../src/templates.ts';
import { registerCleanup, roots, hosts, now, setup, bound } from './helpers/job-publication.ts';

registerCleanup();

test('bound publication retains the committed record hash and the exact parts rows', async () => {
  const { root, host, entry } = await bound();
  await readPublished({ root, record: { path: 'project.json', sha256: entry.recordHash }, result: entry.result });
  await reconcilePublication(root, entry, publishPending);
  const status = host.session.status();
  const acknowledged = readAcknowledgedPublication(root, host.session.jobId, status.publication!.publicationId)!;
  // The publication, then one ask per declared subject (#352).
  expect(status.publication!.generation).toBe(1);
  expect(status.generation).toBe(1 + acknowledged.subjects!.length);
  expect(status.pending.map(ask => ask.subject)).toEqual([...acknowledged.subjects!]);
  expect(status.publication?.source.projectHash).toBe(entry.recordHash);
  expect(acknowledged.versionHash).toBe(entry.versionHash!);
  expect(acknowledged.generation).toBe(status.publication!.generation);
  expect(lstatSync(join(root, '.rig-create-review/acknowledged-publications')).mode & 0o077).toBe(0);
  expect(status.publication?.source.parts?.images.map(row => ({ path: row.path, role: row.role })))
    .toEqual(partsEnumerator.enumerate(join(root, 'derived/review/v1/out')));
  const cancellation = new AbortController();
  const events = host.ports.subscribeJob({ jobId: host.session.jobId, after: null, signal: cancellation.signal })[Symbol.asyncIterator]();
  const update = await events.next();
  expect(update.value?.type).toBe('published');
  if (update.value?.type === 'published') expect(update.value.publication.source.projectHash).toBe(entry.recordHash);
  cancellation.abort();
  await events.return?.();
  expect(pendingPublications(root)).toEqual([]);
});

test('binding is private, ignored and unstaged in a tracked project', async () => {
  const { root } = setup();
  for (const args of [['init', '-q'], ['config', 'user.name', 'Synthetic Test'],
    ['config', 'user.email', 'synthetic@example.invalid'], ['add', '--', 'project.json'], ['commit', '-qm', 'Seed synthetic project']]) {
    expect(Bun.spawnSync(['git', ...args], { cwd: root, stdout: 'pipe', stderr: 'pipe' }).exitCode).toBe(0);
  }
  const host = await openCreateJob(root, { id: 'reviewer', role: 'owner' }, now);
  hosts.push(host);
  expect(lstatSync(join(root, JOB_BINDING_FILE)).mode & 0o077).toBe(0);
  expect(Bun.spawnSync(['git', 'check-ignore', JOB_BINDING_FILE], { cwd: root }).exitCode).toBe(0);
  expect(Bun.spawnSync(['git', 'ls-files', JOB_BINDING_FILE], { cwd: root }).stdout.toString()).toBe('');
  expect(Bun.spawnSync(['git', 'show', '--format=', '--name-only', 'HEAD'], { cwd: root }).stdout.toString().trim()).toBe('project.json');
  expect(JSON.parse(readFileSync(join(root, 'project.json'), 'utf8')).review_job).toEqual({ jobId: host.session.jobId, origin: host.origin });
});

test('failed publication is a named check HOLE and reconciliation clears it without changing the record', async () => {
  const { root, entry } = await bound();
  const before = readFileSync(join(root, 'project.json'));
  failPublication(root, entry, { code: 'JOB_SOURCE_MISMATCH', message: 'project.json: planted failure' });
  const report = checkProject(root, undefined, { now });
  expect(report.holes?.map(hole => hole.code)).toEqual(['JOB_PUBLISH_PENDING']);
  expect(formatReport(report)).toContain('HOLE JOB_PUBLISH_PENDING');
  expect(await reconcileCreateJob(root)).toBe(1);
  expect(checkProject(root, undefined, { now }).holes ?? []).toEqual([]);
  expect(readFileSync(join(root, 'project.json'))).toEqual(before);
});

test('stateDir mismatch records both values in a pending receipt and publishes nothing', async () => {
  const { root, host, entry } = await bound();
  const requested = { ...entry.identity, stateDir: `${entry.identity.stateDir}-different` };
  await expect(reconcileCreateJob(root, item => publishPending(item, requested))).rejects.toMatchObject({ code: 'JOB_PUBLISH_PENDING' });
  const failure = pendingPublications(root)[0].failure!;
  expect(failure.code).toBe('JOB_HOST_REUSE_MISMATCH');
  expect(failure.message).toContain('stateDir');
  expect(failure.message).toContain(requested.stateDir);
  expect(failure.message).toContain(entry.identity.stateDir);
  expect(existsSync(requested.stateDir)).toBe(false);
  expect(host.session.status().generation).toBe(0);
});

test('a copied binding refuses the actual root instead of publishing the original project', async () => {
  const { host, binding } = await bound();
  const { root } = setup();
  enqueuePublication(root, binding, { path: 'review-live-v1.json', selector: { kind: 'rig', version: 1 } });
  await expect(reconcileCreateJob(root)).rejects.toMatchObject({ code: 'JOB_PUBLISH_PENDING' });
  expect(pendingPublications(root)[0].failure?.code).toBe('JOB_HOST_REUSE_MISMATCH');
  expect(pendingPublications(root)[0].failure?.message).toContain('root');
  expect(host.session.status().generation).toBe(0);
});

test('check preserves a live precommit intent and refusal cancels it without a project write', async () => {
  const { root } = setup();
  const host = await openCreateJob(root, { id: 'reviewer', role: 'owner' }, now);
  hosts.push(host);
  const original = readFileSync(join(root, 'project.json'));
  const release = acquireJobLock(root)!;
  const project = JSON.parse(original.toString());
  project.versions.push({ ...project.versions[0], n: 2 });
  const intent = enqueuePublication(root, readWriterBinding(root)!, { path: 'review-live-v2.json', selector: { kind: 'rig', version: 2 } }, Buffer.from(JSON.stringify(project)))!;
  const path = join(jobPrivateRoot(root), 'outbox', `${intent.id}.json`);
  try {
    expect(checkProject(root, undefined, { now }).holes ?? []).toEqual([]);
    expect(existsSync(path)).toBe(true);
    cancelUncommittedIntent(root, intent);
    expect(existsSync(path)).toBe(false);
    expect(readFileSync(join(root, 'project.json'))).toEqual(original);
  } finally { release(); }
});

test('private binding and discard log refuse dangling symlinks without creating their targets', async () => {
  const { root } = setup();
  const target = join(root, 'uncreated-target');
  symlinkSync(target, join(root, JOB_BINDING_FILE));
  expect(() => readWriterBinding(root)).toThrow(expect.objectContaining({ code: 'JOB_PRIVATE_STORAGE_INVALID' }));
  rmSync(join(root, JOB_BINDING_FILE));
  const host = await openCreateJob(root, { id: 'reviewer', role: 'owner' }, now);
  hosts.push(host);
  const project = JSON.parse(readFileSync(join(root, 'project.json'), 'utf8'));
  project.versions.push({ ...project.versions[0], n: 2 });
  enqueuePublication(root, readWriterBinding(root)!, { path: 'review-live-v2.json', selector: { kind: 'rig', version: 2 } }, Buffer.from(JSON.stringify(project)));
  symlinkSync(target, join(jobPrivateRoot(root), 'discarded-intents.jsonl'));
  expect(checkProject(root, undefined, { now }).holes?.map(hole => hole.code)).toEqual(['JOB_OUTBOX_INVALID']);
  expect(existsSync(target)).toBe(false);
});

test('host loss after preflight refuses strict attach without starting a replacement and leaves a named pending receipt', async () => {
  const { root, host, entry } = await bound();
  await expect(reconcileCreateJob(root, item => publishPending(item, undefined, () => host.stop())))
    .rejects.toMatchObject({ code: 'JOB_PUBLISH_PENDING' });
  const failure = pendingPublications(root)[0].failure!;
  expect(failure.code).toBe('JOB_HOST_ATTACH_REFUSED');
  expect(failure.message).toContain('reason=probe, phase=probe');
  const fresh = await startJobHost({ ...entry.identity, readPublished, readRecordPublished, partsEnumerator,
    installWriterBinding: () => {}, partsEnumeratorId: entry.identity.partsEnumeratorId });
  hosts.push(fresh);
  expect(fresh.reused).toBe(false);
  expect(fresh.session.status().generation).toBe(0);
});

test('a changed live listener incarnation or reader ID preserves the public mismatch field and values', async () => {
  const { root, entry, host, binding } = await bound();
  host.stop();
  const changed = await startJobHost({ ...entry.identity, port: Number(new URL(entry.origin).port),
    readerId: 'changed-reader', readPublished, readRecordPublished, partsEnumerator, installWriterBinding: () => {} });
  hosts.push(changed);
  await expect(reconcileCreateJob(root)).rejects.toMatchObject({ code: 'JOB_PUBLISH_PENDING' });
  const incarnationFailure = pendingPublications(root)[0].failure!;
  expect(incarnationFailure.code).toBe('JOB_HOST_REUSE_MISMATCH');
  expect(incarnationFailure.message).toContain('listenerIncarnation');
  expect(incarnationFailure.message).toContain(binding.listenerIncarnation);
  expect(incarnationFailure.message).toContain(changed.attachment!.listenerIncarnation);
  writePrivateJson(join(root, JOB_BINDING_FILE), { ...binding, listenerIncarnation: changed.attachment!.listenerIncarnation }, true);
  await expect(reconcileCreateJob(root)).rejects.toMatchObject({ code: 'JOB_PUBLISH_PENDING' });
  const failure = pendingPublications(root)[0].failure!;
  expect(failure.code).toBe('JOB_HOST_REUSE_MISMATCH');
  expect(failure.message).toContain('readerId');
  expect(failure.message).toContain('changed-reader');
  expect(failure.message).toContain(entry.identity.readerId);
  expect(changed.session.status().generation).toBe(0);
});

test('check and reconcile name a changed version entry and preserve its receipt', async () => {
  const { root } = await bound();
  const project = JSON.parse(readFileSync(join(root, 'project.json'), 'utf8'));
  project.versions[0].changed = 'Changed after publication intent';
  writeFileSync(join(root, 'project.json'), JSON.stringify(project));
  expect(checkProject(root, undefined, { now }).holes?.map(hole => hole.code)).toEqual(['JOB_PUBLICATION_STALE']);
  await expect(reconcileCreateJob(root)).rejects.toMatchObject({ code: 'JOB_PUBLISH_PENDING' });
  expect(pendingPublications(root)[0].failure?.code).toBe('JOB_PUBLICATION_STALE');
});

test('lost acknowledgment replays the same request without a second publication', async () => {
  const { root, project } = setup();
  project.stage = 'rig-review';
  writeFileSync(join(root, 'project.json'), JSON.stringify(project));
  const host = await openCreateJob(root, { id: 'reviewer', role: 'owner' }, now);
  hosts.push(host);
  const path = prepareLiveManifest(root, project, 1);
  enqueuePublication(root, readWriterBinding(root)!, { path, selector: { kind: 'rig', version: 1 } });
  await expect(reconcileCreateJob(root, async entry => {
    await publishPending(entry);
    refuse('JOB_PUBLISH_PENDING', 'project.json: planted acknowledgment loss');
  })).rejects.toMatchObject({ code: 'JOB_PUBLISH_PENDING' });
  const first = host.session.status();
  expect(first.generation).toBe(1);
  expect(first.pending).toEqual([]);
  expect(first.publication).not.toBeNull();
  const publicationId = first.publication!.publicationId;
  expect(readAcknowledgedPublication(root, host.session.jobId, publicationId)?.subjects).toEqual([]);

  expect(await reconcileCreateJob(root)).toBe(1);
  const replay = host.session.status();
  expect(replay.generation).toBe(1);
  expect(replay.publication?.publicationId).toBe(publicationId);
  expect(replay.pending).toEqual([]);
  expect(readAcknowledgedPublication(root, host.session.jobId, publicationId)?.subjects).toEqual([]);
  expect(pendingPublications(root)).toEqual([]);
});

test('explicit close removes the fetch binding and the next incarnation gets a fresh grant', async () => {
  const { root } = setup();
  const first = await openCreateJob(root, { id: 'reviewer', role: 'owner' }, now);
  hosts.push(first);
  const original = readWriterBinding(root)!;
  await closeCreateJob(root);
  expect(first.session.status().status).toBe('closed');
  expect(readWriterBinding(root)).toBeNull();
  const next = await openCreateJob(root, { id: 'reviewer', role: 'owner' }, now);
  hosts.push(next);
  expect(next.session.jobId === original.jobId).toBe(false);
  expect(readWriterBinding(root)!.fetchCapability === original.fetchCapability).toBe(false);
});

test('public job CLI opens and explicitly closes its foreground host', async () => {
  const { root } = setup();
  const cli = join(import.meta.dir, '../src/cli.ts');
  const opening = Bun.spawn([process.execPath, ...jobRuntimeExecArgv(), cli, 'job', 'open', root, '--reviewer', 'reviewer', '--role', 'owner'], {
    stdout: 'pipe', stderr: 'pipe',
  });
  try {
    const output = opening.stdout.getReader();
    const first = await output.read();
    expect(first.done).toBe(false);
    expect(new TextDecoder().decode(first.value).startsWith('http://127.0.0.1:')).toBe(true);
    expect(readWriterBinding(root) !== null).toBe(true);
    const closing = Bun.spawn([process.execPath, ...jobRuntimeExecArgv(), cli, 'job', 'close', root], { stdout: 'pipe', stderr: 'pipe' });
    expect(await closing.exited).toBe(0);
    expect(await new Response(closing.stderr).text()).toBe('');
    expect(await opening.exited).toBe(0);
    expect(readWriterBinding(root)).toBeNull();
    await output.cancel();
  } finally {
    if (readWriterBinding(root)) await closeCreateJob(root);
    if (opening.exitCode === null) opening.kill();
  }
});

test('public current Parts job prints the owner link after the acknowledgment is durable', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'create-current-parts-link-')));
  roots.push(root);
  cpSync(join(import.meta.dir, '../templates/example-current'), root, { recursive: true });
  const cli = join(import.meta.dir, '../src/cli.ts');
  const opening = Bun.spawn([process.execPath, ...jobRuntimeExecArgv(), cli, 'job', 'open', root,
    '--current', 'parts', '--reviewer', 'reviewer', '--role', 'owner'], { stdout: 'pipe', stderr: 'pipe' });
  const output = opening.stdout.getReader();
  try {
    const first = await output.read();
    expect(first.done).toBe(false);
    expect(new TextDecoder().decode(first.value).startsWith('http://127.0.0.1:')).toBe(true);
    const directory = join(jobPrivateRoot(root), 'acknowledged-publications');
    const [receiptFile] = readdirSync(directory);
    const { jobId, publicationId } = JSON.parse(readFileSync(join(directory, receiptFile!), 'utf8'));
    expect(readAcknowledgedPublication(root, jobId, publicationId)?.partsDisplay?.observedAt).toBeDefined();
    await closeCreateJob(root);
    expect(await opening.exited).toBe(0);
  } finally {
    if (readWriterBinding(root)) await closeCreateJob(root);
    if (opening.exitCode === null) opening.kill();
    await output.cancel();
  }
});

test('durable ignored outbox survives a restart with another TMPDIR and preserves tracked ignore bytes', async () => {
  const { root } = setup();
  const ignore = '/derived/\n/review-live-*.json\n';
  writeFileSync(join(root, '.gitignore'), ignore);
  const git = (args: string[]) => Bun.spawnSync(['git', '-c', 'user.name=Synthetic', '-c', 'user.email=synthetic@example.invalid', ...args],
    { cwd: root, stdout: 'pipe', stderr: 'pipe' });
  expect(git(['init', '-q']).exitCode).toBe(0);
  expect(git(['add', '--', 'project.json', '.gitignore']).exitCode).toBe(0);
  expect(git(['commit', '-qm', 'Synthetic initial record']).exitCode).toBe(0);
  const host = await openCreateJob(root, { id: 'reviewer', role: 'owner' }, now);
  hosts.push(host);
  const entry = enqueuePublication(root, readWriterBinding(root)!, { path: 'review-live-v1.json', selector: { kind: 'rig', version: 1 } });
  failPublication(root, entry, { code: 'JOB_PUBLISH_PENDING', message: 'project.json: planted pending publish' });
  expect(readFileSync(join(root, '.gitignore'), 'utf8')).toBe(ignore);
  expect(git(['log', '-1', '--format=%s']).stdout.toString().trim()).toBe(`job open: bind job ${host.session.jobId.replaceAll('-', '').slice(0, 8)}`);
  expect(git(['check-ignore', JOB_BINDING_FILE, '.rig-create-review/outbox/receipt.json']).exitCode).toBe(0);
  expect(git(['status', '--porcelain']).stdout.toString()).toBe('');
  expect(lstatSync(jobPrivateRoot(root)).mode & 0o077).toBe(0);
  expect(lstatSync(join(jobPrivateRoot(root), 'outbox', `${entry.id}.json`)).mode & 0o077).toBe(0);
  const otherTemp = realpathSync(mkdtempSync(join(tmpdir(), 'create-job-other-temp-')));
  roots.push(otherTemp);
  const before = readFileSync(join(root, 'project.json'));
  const worker = `
    import { readFileSync } from 'node:fs';
    import { checkProject } from ${JSON.stringify(join(import.meta.dir, '../src/check.ts'))};
    import { reconcileCreateJob } from ${JSON.stringify(join(import.meta.dir, '../src/job-host.ts'))};
    const {root, now} = JSON.parse(readFileSync(0, 'utf8'));
    const before = checkProject(root, undefined, {now}).holes?.map(hole => hole.code);
    const count = await reconcileCreateJob(root);
    console.log(JSON.stringify({before, count, after: checkProject(root, undefined, {now}).holes ?? []}));
  `;
  const child = Bun.spawn([process.execPath, ...jobRuntimeExecArgv(), '--eval', worker], { env: { ...process.env, TMPDIR: otherTemp },
    stdin: new Blob([JSON.stringify({ root, now })]), stdout: 'pipe', stderr: 'pipe' });
  const [exit, output, errors] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
  expect(errors).toBe('');
  expect(exit).toBe(0);
  expect(JSON.parse(output)).toEqual({ before: ['JOB_PUBLISH_PENDING'], count: 1, after: [] });
  expect(readFileSync(join(root, 'project.json'))).toEqual(before);
  expect(git(['status', '--porcelain']).stdout.toString()).toBe('');
});

test('existing nested projects receive project-relative private excludes in the containing repository', async () => {
  const { root: container } = setup();
  const root = join(container, 'member');
  mkdirSync(root);
  for (const path of ['project.json', 'derived']) cpSync(join(container, path), join(root, path), { recursive: true });
  roots.unshift(root);
  expect(Bun.spawnSync(['git', 'init', '-q'], { cwd: container, stdout: 'ignore', stderr: 'ignore' }).exitCode).toBe(0);
  const host = await openCreateJob(root, { id: 'reviewer', role: 'owner' }, now);
  hosts.push(host);
  enqueuePublication(root, readWriterBinding(root)!, { path: 'review-live-v1.json', selector: { kind: 'rig', version: 1 } });
  expect(Bun.spawnSync(['git', 'check-ignore', JOB_BINDING_FILE, '.rig-create-review/outbox/receipt.json'],
    { cwd: root, stdout: 'ignore', stderr: 'ignore' }).exitCode).toBe(0);
  expect(existsSync(join(root, '.gitignore'))).toBe(false);
});

test('unbound writer publishes nothing and allocates no outbox', async () => {
  const { root } = setup();
  const { publishCommittedVersion } = await import('../src/job-writer.ts');
  publishCommittedVersion(root, 'synthetic');
  expect(existsSync(jobPrivateRoot(root))).toBe(false);
  expect(existsSync(join(root, 'review-live-v1.json'))).toBe(false);
});

test.each(['before-commit', 'after-commit', 'publish-failed'])('process kill %s recovers a legacy version intent across an independent writer', async phase => {
  const { root } = setup();
  const host = await openCreateJob(root, { id: 'reviewer', role: 'owner' }, now);
  hosts.push(host);
  const projectFile = join(root, 'project.json');
  const original = readFileSync(projectFile);
  const project = JSON.parse(original.toString()) as { inputs: JsonObject[]; versions: JsonObject[] };
  project.versions.push({ ...project.versions[0], n: 2 });
  const candidate = Buffer.from(JSON.stringify(project));
  const result = { path: 'review-live-v2.json', selector: { kind: 'rig' as const, version: 2 } };
  cpSync(join(root, 'derived/review/v1'), join(root, 'derived/review/v2'), { recursive: true });
  const worker = `
    import { readFileSync, writeFileSync, renameSync } from 'node:fs';
    import { join } from 'node:path';
    import { acquireJobLock, enqueuePublication, readWriterBinding, reconcilePublication, failPublication } from ${JSON.stringify(join(import.meta.dir, '../src/job-outbox.ts'))};
    const {root, bytes, phase, result} = JSON.parse(readFileSync(0, 'utf8'));
    acquireJobLock(root);
    const candidate = Buffer.from(bytes);
    const intent = enqueuePublication(root, readWriterBinding(root), result, candidate);
    if (phase !== 'before-commit') {
      writeFileSync(join(root, 'project.crash-control'), candidate);
      renameSync(join(root, 'project.crash-control'), join(root, 'project.json'));
    }
    if (phase === 'publish-failed') {
      try { await reconcilePublication(root, intent, async () => { throw Error('planted publish failure'); }); }
      catch { failPublication(root, intent, {code: 'JOB_PUBLISH_PENDING', message: 'project.json: planted publish failure'}); }
    }
    process.kill(process.pid, 'SIGKILL');
  `;
  const child = Bun.spawn([process.execPath, ...jobRuntimeExecArgv(), '--eval', worker], {
    stdin: new Blob([JSON.stringify({ root, bytes: [...candidate], phase, result })]), stdout: 'pipe', stderr: 'pipe',
  });
  await child.exited;
  expect(child.signalCode).toBe('SIGKILL');
  if (phase !== 'before-commit') {
    const path = 'later.txt';
    const bytes = Buffer.from('Later independent input');
    const origin = 'synthetic later input';
    writeFileSync(join(root, path), bytes);
    const input = Bun.spawnSync([process.execPath, ...jobRuntimeExecArgv(), join(import.meta.dir, '../src/cli.ts'), 'input', 'add', path, root, '--origin', origin], { stdout: 'pipe', stderr: 'pipe' });
    expect(input.stderr.toString()).toStartWith('rig-create: JOB_PUBLISH_PENDING: ');
    expect(input.stdout.toString()).toBe('');
    expect(input.exitCode).toBe(1);
    expect(readFileSync(projectFile)).toEqual(candidate);

    // Model an out-of-band edit after the crash to exercise recovery against a different record hash.
    project.inputs.push({ path, sha256: jobHash(bytes), bytes: bytes.length, origin, at: new Date(now).toISOString() });
    writeFileSync(projectFile, JSON.stringify(project));
  }
  const current = readFileSync(projectFile);
  const report = checkProject(root, undefined, { now });
  if (phase === 'before-commit') {
    expect(report.holes ?? []).toEqual([]);
    expect(current).toEqual(original);
    const discarded = JSON.parse(readFileSync(join(jobPrivateRoot(root), 'discarded-intents.jsonl'), 'utf8').trim());
    expect(discarded.versionHash).toBe(publicationVersionHash(candidate, result));
    expect(discarded.id).toMatch(/^[a-f0-9]{64}$/);
    expect(await reconcileCreateJob(root)).toBe(0);
  } else {
    expect(report.holes?.map(hole => hole.code)).toEqual(['JOB_PUBLISH_PENDING']);
    expect(jobHash(current)).not.toBe(jobHash(candidate));
    const versionHash = publicationVersionHash(candidate, result);
    expect(publicationVersionHash(current, result)).toBe(versionHash);
    expect(pendingPublications(root)).toEqual([expect.objectContaining({ recordHash: jobHash(candidate), versionHash })]);
    expect(await reconcileCreateJob(root)).toBe(1);
    expect(checkProject(root, undefined, { now }).holes ?? []).toEqual([]);
    expect(host.session.status().publication?.source.projectHash).toBe(jobHash(current));
    expect(host.session.status().publication?.source.selector).toEqual({ kind: 'rig', version: 2 });
    expect(readFileSync(projectFile)).toEqual(current);
    expect(await reconcileCreateJob(root)).toBe(0);
  }
  expect(pendingPublications(root)).toEqual([]);
});
