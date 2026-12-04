import { checkExampleParts } from '../scripts/generate-example-parts.ts';
import { seedRetainedDraft } from './numbered-seed.ts';
import { checkInputs } from '../src/inputs.ts';
import { checkpointProblem } from '../src/signable.ts';
import { stepHash } from '../src/step-hash.ts';
import { afterEach, expect, test } from 'bun:test';
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { EXAMPLE_NOW } from '../scripts/example-time.ts';
import { JOB_API_SCHEMA, JOB_API_V3_SCHEMA, startJobHost, type JobHostAttachFailure, type JobHostOptions, type JobOwnerHost } from '@rig-c/review/job-host';
import { attachCreateJob, closeCreateJob, openCreateJob, openCurrentPublication, openDraftPublication, openRecordPublication, publishPending, reconcileCreateJob, requestedRecordResult } from '../src/job-host.ts';
import { reportOwnerSubmitRefusal } from '../src/job-refusal.ts';
import { acquireJobLock, cancelUncommittedIntent, enqueuePublication, failPublication, JOB_BINDING_FILE, jobHash, jobHostStateRoot, jobPrivateRoot, pendingPublications, publicationVersionHash, readAcknowledgedPublication, readWriterBinding, reconcilePublication, retireRefusedPublications, writePrivateJson } from '../src/job-outbox.ts';
import { jobRuntimeExecArgv } from '../src/job-writer.ts';
import { CURRENT_LIVE_MANIFEST, draftPublicationContext, draftPublishedContext, inspectCurrentPublication, liveManifestPath, loadedPartsIdentity, partsEnumerator, prepareDraftManifest, prepareLiveManifest, readPublished, readRecordPublished } from '../src/job-publication.ts';
import { checkProject, collectItems, formatReport } from '../src/check.ts';
import { currentRigConfigBinding, currentRigRun } from '../src/current.ts';
import { interviewAnswerCommand, interviewOptionsCommand } from '../src/choice-writers.ts';
import { structureSnapshotCommand } from '../src/structure-snapshot.ts';
import { diffClassesCommand } from '../src/diff-classes.ts';
import { advanceCommand } from '../src/progress-writers.ts';
import { refuse } from '../src/refusal.ts';
import type { JsonObject } from '../src/templates.ts';
import { retainPublicationGeneration, retainRigPublicationGeneration } from './publication-generation-fixture.ts';
import { parsePassedTestNames, SOURCE_ONLY_TESTS, validateSourceOnlyList, type SourceOnlyTestEntry } from './source-only.ts';

const roots: string[] = [];
const hosts: JobOwnerHost[] = [];
const now = Date.parse('2026-11-08T00:00:00Z');
afterEach(() => {
  for (const host of hosts.splice(0)) host.stop();
  for (const root of roots.splice(0)) {
    rmSync(jobPrivateRoot(root), { recursive: true, force: true });
    rmSync(jobHostStateRoot(root), { recursive: true, force: true });
    rmSync(root, { recursive: true, force: true });
  }
});

/** A synthetic setup mesh in place of the fixture's region, and the rig build's config (#679). */
const chestMesh = { kind: 'mesh', uvs: [0, 0, 1, 0, 1, 1, 0, 1], triangles: [0, 1, 2, 0, 2, 3],
  vertices: { weighted: false, xy: [-4, 16, 4, 16, 4, 0, -4, 0] }, hull: 4, width: 8, height: 16 };

function setup(build?: { config: JsonObject; mesh?: boolean }): { root: string; project: JsonObject } {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'create-job-test-')));
  roots.push(root);
  const project: JsonObject = { schema: 'rig-create/project@0', owner: { language: 'en' }, stage: 'interview', stage_values: [],
    interview: {}, plan: { steps: [] }, versions: [{ n: 1, kind: 'rig' }] };
  const put = (path: string, bytes: string | Buffer): void => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), bytes);
  };
  put('project.json', JSON.stringify(project));
  cpSync(join(import.meta.dir, 'fixtures/rig-registration/build'), join(root, 'derived/review/v1/out/check/build'), { recursive: true });
  const png = readFileSync(join(import.meta.dir, 'fixtures/rig-registration/build/rectangle.png'));
  project.inputs = [{ path: 'derived/review/v1/out/painting_in_rig.png', sha256: jobHash(png), bytes: png.length, origin: 'synthetic original', at: new Date(now).toISOString() }];
  put('derived/review/v1/out/parts.json', JSON.stringify({ rig_size: [8, 16], scale_rig_per_source: 1, ghost_px: {},
    painting_in_rig: { path: 'painting_in_rig.png', sha256: jobHash(png), resample: 'lanczos3-rgb-opaque' },
    parts: [{ name: 'rectangle', from: 'painting:rectangle', x: 0, y: 0, w: 8, h: 16, opaque_px: 128,
      projected_core_px: 128, source_px_taken: 128, refused_drift_px: 0, merged_px: 0, seam_override_px: 0 }] }));
  put('derived/review/v1/out/parts/rectangle.png', png);
  put('derived/review/v1/out/painting_in_rig.png', png);
  if (build?.mesh) {
    const modelPath = 'derived/review/v1/out/check/build/skeleton.model.json';
    const model = JSON.parse(readFileSync(join(root, modelPath), 'utf8')) as JsonObject;
    ((((model.skins as JsonObject[])[0]!.attachments as JsonObject).rectangle as JsonObject).rectangle) = chestMesh;
    put(modelPath, JSON.stringify(model));
  }
  if (build) put('derived/review/v1/config.json', JSON.stringify(build.config));
  (project.versions as JsonObject[])[0].review_package = { files: [...(build ? ['config.json'] : []), 'out/parts.json', 'out/painting_in_rig.png', 'out/parts/rectangle.png',
    ...['rectangle.png', 'skeleton.json', 'skeleton.model.json', 'skeleton.atlas'].map(name => `out/check/build/${name}`)]
    .map(path => ({ path, sha256: jobHash(readFileSync(join(root, 'derived/review/v1', path))) })) };
  put('project.json', JSON.stringify(project));
  return { root, project };
}

async function bound(build?: Parameters<typeof setup>[0]) {
  const { root, project } = setup(build);
  const host = await openCreateJob(root, { id: 'reviewer', role: 'owner' }, now);
  hosts.push(host);
  const binding = readWriterBinding(root)!;
  const path = prepareLiveManifest(root, project, 1);
  const entry = enqueuePublication(root, binding, { path, selector: { kind: 'rig', version: 1 } });
  return { root, project, host, binding, entry };
}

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

async function boundCurrentPublication() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'create-current-publication-')));
  roots.push(root);
  cpSync(join(import.meta.dir, '../templates/example-current'), root, { recursive: true });
  const host = await openCreateJob(root, { id: 'reviewer', role: 'owner' }, EXAMPLE_NOW);
  hosts.push(host);
  const binding = readWriterBinding(root)!;
  const record = readFileSync(join(root, 'project.json'));
  const enqueue = (output: 'rig' | 'parts') => enqueuePublication(root, binding, {
    path: CURRENT_LIVE_MANIFEST, selector: { kind: 'current', output, record: jobHash(record) },
  });
  return { root, host, record, enqueue };
}

test('current Parts preserves its sealed acknowledgment and first observation on an exact replay', async () => {
  const { root, host, enqueue } = await boundCurrentPublication();
  enqueue('parts');
  const started = Date.now();
  expect(await reconcileCreateJob(root, async entry => {
    await publishPending(entry, undefined, undefined, undefined, undefined, EXAMPLE_NOW);
    const publication = host.session.status().publication!;
    const receipt = readAcknowledgedPublication(root, host.session.jobId, publication.publicationId)!;
    const display = receipt.partsDisplay!;
    expect(display).toMatchObject({ sourceHash: publication.source.sourceHash, parts: publication.source.parts });
    const publishedAt = 'publishedAt' in publication && typeof publication.publishedAt === 'string' ? publication.publishedAt : undefined;
    expect(display.publishedAt).toBe(publishedAt);
    expect(Date.parse(display.observedAt)).toBeGreaterThanOrEqual(started);
    expect(Date.parse(display.observedAt)).toBeLessThanOrEqual(Date.now());

    await publishPending(entry, undefined, undefined, undefined, undefined, EXAMPLE_NOW);
    expect(host.session.status().publication!.publicationId).toBe(publication.publicationId);
    expect(readAcknowledgedPublication(root, host.session.jobId, publication.publicationId)).toEqual(receipt);
  }, EXAMPLE_NOW)).toBe(1);
});

test.each(['legacy', 'generation-keyed'] as const)('#1119 current %s lost acknowledgment replays before a fresh generation publishes', async keyKind => {
  const { root, host, record, enqueue } = await boundCurrentPublication();
  const entry = enqueue('rig');
  const initialGeneration = host.session.status().generation;
  if (keyKind === 'legacy') {
    entry.generation = initialGeneration;
    failPublication(root, entry, null);
  }
  const bodies: string[] = [];
  const observePublish = async (options: JobHostOptions): Promise<JobOwnerHost> => {
    const attached = await startJobHost(options);
    return { ...attached, ports: { ...attached.ports, handleJobApi: async request => {
      const body = await request.clone().text();
      const response = await attached.ports.handleJobApi(request);
      if (JSON.parse(body).verb === 'publish') {
        bodies.push(body);
        if (bodies.length === 1) throw new Error('planted loss of the Review response');
      }
      return response;
    } } };
  };
  const reconcile = () => reconcileCreateJob(root, item => publishPending(item, undefined, undefined, observePublish, undefined, EXAMPLE_NOW), EXAMPLE_NOW);
  await expect(reconcile()).rejects.toMatchObject({ code: 'JOB_PUBLISH_PENDING' });
  const first = host.session.status().publication!;
  expect(first.generation).toBe(initialGeneration + 1);
  expect(readAcknowledgedPublication(root, host.session.jobId, first.publicationId)).toBeNull();
  expect(pendingPublications(root)).toMatchObject([{ id: entry.id, generation: initialGeneration }]);
  expect(enqueue('rig').id).toBe(entry.id);
  expect(pendingPublications(root)).toHaveLength(1);

  expect(await reconcile()).toBe(1);
  expect(bodies).toHaveLength(2);
  expect(bodies[1]).toBe(bodies[0]);
  const identity = [entry.id, entry.recordHash];
  const originalKey = jobHash(JSON.stringify(keyKind === 'legacy' ? identity : [...identity, initialGeneration]));
  expect(JSON.parse(bodies[0]!)).toMatchObject({ requestId: originalKey, idempotencyKey: originalKey, expectedGeneration: initialGeneration });
  expect(host.session.status()).toMatchObject({ generation: first.generation, publication: { publicationId: first.publicationId } });
  const firstReceipt = readAcknowledgedPublication(root, host.session.jobId, first.publicationId);
  expect(firstReceipt).toMatchObject({ requestId: originalKey, generation: first.generation });
  expect(pendingPublications(root)).toEqual([]);

  // Parts drains first and advances the generation before the requested rig is sent.
  const parts = enqueue('parts');
  expect(parts.generation).toBeUndefined();
  expect(await openCurrentPublication(root, host, 'rig', EXAMPLE_NOW)).toContain('job: pending current parts published');
  const latest = host.session.status().publication!;
  expect(latest.generation).toBe(first.generation + 2);
  expect(latest.publicationId).not.toBe(first.publicationId);
  expect(readAcknowledgedPublication(root, host.session.jobId, latest.publicationId)).toMatchObject({
    requestId: jobHash(JSON.stringify([...identity, latest.generation - 1])), generation: latest.generation,
  });
  expect(readAcknowledgedPublication(root, host.session.jobId, first.publicationId)).toEqual(firstReceipt);
  expect(pendingPublications(root)).toEqual([]);
  expect(readFileSync(join(root, 'project.json'))).toEqual(record);
});

test('#1119 a legacy current publication key conflict recovers on the second job reconcile', async () => {
  const { root, host, record, enqueue } = await boundCurrentPublication();
  const rig = enqueue('rig');
  rig.generation = host.session.status().generation;
  failPublication(root, rig, null);
  expect(await reconcileCreateJob(root, undefined, EXAMPLE_NOW)).toBe(1);
  const originalRig = host.session.status().publication!;
  const legacyKey = jobHash(JSON.stringify([rig.id, rig.recordHash]));
  expect(readAcknowledgedPublication(root, host.session.jobId, originalRig.publicationId)?.requestId).toBe(legacyKey);

  await openCurrentPublication(root, host, 'parts', EXAMPLE_NOW);
  const parts = host.session.status().publication!;
  expect(parts.source).toMatchObject({ selector: { kind: 'current', output: 'parts' } });
  const pending = enqueue('rig');
  expect(pending.id).toBe(rig.id);
  expect(pending.generationKeyed).toBeUndefined();
  pending.generation = parts.generation;
  failPublication(root, pending, null);

  const reconcile = async () => {
    const child = Bun.spawn([process.execPath, ...jobRuntimeExecArgv(), join(import.meta.dir, '../src/cli.ts'),
      'job', 'reconcile', root], { cwd: root, stdout: 'pipe', stderr: 'pipe' });
    const [exit, stdout, stderr] = await Promise.all([
      child.exited, new Response(child.stdout).text(), new Response(child.stderr).text(),
    ]);
    return { exit, stdout, stderr };
  };
  expect(await reconcile()).toMatchObject({ exit: 1, stderr: expect.stringMatching(/^JOB_PUBLISH_PENDING: .*JOB_IDEMPOTENCY_CONFLICT/m) });
  expect(host.session.status().publication?.publicationId).toBe(parts.publicationId);
  const [failed] = pendingPublications(root);
  expect(failed).toMatchObject({ id: pending.id, failure: { code: 'JOB_IDEMPOTENCY_CONFLICT' } });
  expect(failed?.generation).toBeUndefined();
  expect(checkProject(root, undefined, { now: EXAMPLE_NOW }).holes?.map(hole => hole.code)).toEqual(['JOB_PUBLISH_PENDING']);
  expect(readFileSync(join(root, 'project.json'))).toEqual(record);

  expect(await reconcile()).toMatchObject({ exit: 0, stdout: 'job: reconciled 1 publication(s)\n' });
  const recovered = host.session.status().publication!;
  expect(recovered.source).toMatchObject({ selector: { kind: 'current', output: 'rig' } });
  expect(new Set([originalRig.publicationId, parts.publicationId, recovered.publicationId]).size).toBe(3);
  expect(readAcknowledgedPublication(root, host.session.jobId, recovered.publicationId)?.requestId)
    .toBe(jobHash(JSON.stringify([pending.id, pending.recordHash, parts.generation])));
  expect(pendingPublications(root)).toEqual([]);
  expect(checkProject(root, undefined, { now: EXAMPLE_NOW }).holes ?? []).toEqual([]);
  expect(readFileSync(join(root, 'project.json'))).toEqual(record);
}, 15_000);

test('#1119 retirement preserves the original path and distinct generations or failures of one current outbox ID', async () => {
  const { root, enqueue } = await boundCurrentPublication();
  const archive = join(jobPrivateRoot(root), 'retired-publications');
  const original = enqueue('rig');
  const archived = new Map<string, Buffer>();
  const release = acquireJobLock(root)!;
  try {
    for (const [generation, message] of [[0, 'legacy refusal'], [2, 'later refusal'], [2, 'different refusal'], [2, 'different refusal']] as const) {
      const entry = enqueue('rig');
      expect(entry.id).toBe(original.id);
      entry.generation = generation;
      if (generation !== 0) entry.generationKeyed = true;
      failPublication(root, entry, { code: generation === 0 ? 'JOB_IDEMPOTENCY_CONFLICT' : 'JOB_RECORD_INCOMPLETE', message });
      const pending = pendingPublications(root);
      const content = JSON.stringify(pending[0]);
      const name = generation === 0 ? `${entry.id}.json` : `${entry.id}-${jobHash(content)}.json`;
      retireRefusedPublications(root, pending);
      archived.set(name, Buffer.from(`${content}\n`));
      for (const [file, bytes] of archived) expect(readFileSync(join(archive, file)).equals(bytes)).toBe(true);
      expect(pendingPublications(root)).toEqual([]);
    }
    expect(archived.size).toBe(3);
    expect(readdirSync(archive).sort()).toEqual([...archived.keys()].sort());
  } finally { release(); }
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

function stageQuestions(extra: readonly string[] = []) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'create-job-stage-questions-')));
  roots.push(root);
  cpSync(join(import.meta.dir, '../templates/example-chain/checkpoints/0a-interview-options'), root, { recursive: true });
  const first = 'evidence/interview/rig_type.json';
  const template = JSON.parse(readFileSync(join(root, first), 'utf8'));
  const paths = [first];
  for (const question of extra) {
    const path = `evidence/interview/${question}.json`;
    const ids = question === 'seethrough' ? ['layers', 'resolution', 'head_crop', 'seed'] : [question];
    const bundled = ids.length > 1;
    const set = { ...template, id: `chain-${question}`, question,
      assembly: { rule: bundled ? 'concat' : 'single' },
      asks: ids.map(id => ({ ...template.asks[0], id,
        options: template.asks[0].options.map((option: JsonObject) => bundled && option.kind === 'value'
          ? { ...option, fragment: [option.fragment] }
          : option) })) };
    writeFileSync(join(root, path), JSON.stringify(set));
    interviewOptionsCommand([question, root, '--file', path], EXAMPLE_NOW);
    paths.push(path);
  }
  return { root, paths, file: join(root, 'project.json') };
}

test('public job open rejects --plan before reading the project', () => {
  const root = mkdtempSync(join(tmpdir(), 'create-job-retired-plan-'));
  roots.push(root);
  const cli = join(import.meta.dir, '../src/cli.ts');
  const result = Bun.spawnSync([process.execPath, ...jobRuntimeExecArgv(), cli,
    'job', 'open', root, '--reviewer', 'reviewer', '--role', 'owner', '--plan'], { stdout: 'pipe', stderr: 'pipe' });
  expect(result.exitCode).toBe(2);
  expect(result.stdout.toString()).toBe('');
  expect(result.stderr.toString()).toContain('JOB_BINDING_INVALID:');
  expect(result.stderr.toString()).toContain('job open --plan was removed');
  expect(readdirSync(root)).toEqual([]);
});

test('retained plan publication still resolves its sealed step bindings', () => {
  const root = join(import.meta.dir, '../templates/example-current');
  const bytes = readFileSync(join(root, 'project.json'));
  const project = JSON.parse(bytes.toString('utf8')) as { plan: { steps: JsonObject[] } };
  const request = { root, record: { path: 'project.json' as const, sha256: jobHash(bytes) }, result: { kind: 'plan' as const } };
  const inventory = readRecordPublished({ ...request, phase: 'inventory' }, EXAMPLE_NOW);
  const retained = readRecordPublished({ ...request, phase: 'retained', parts: inventory.parts }, EXAMPLE_NOW);
  expect(retained).toEqual(inventory);
  expect(retained.plan.steps).toEqual(project.plan.steps.map(step => ({ id: String(step.id), hash: stepHash(step) })));
  expect(retained.subjects).toEqual([]);
});

test('#558 a single pending set keeps the singular result and reader bytes', () => {
  const { root, file, paths } = stageQuestions();
  const bytes = readFileSync(file);
  const result = requestedRecordResult(root, true, false, EXAMPLE_NOW);
  const singular = '{"kind":"option-set","questionId":"rig_type","setId":"chain-rig_type"}';
  expect(JSON.stringify(result)).toBe(singular);
  expect(JSON.stringify(requestedRecordResult(root, 'rig_type', false, EXAMPLE_NOW))).toBe(singular);
  if (!result || result.kind !== 'option-set') throw Error('missing option-set result');
  const record = { path: 'project.json' as const, sha256: jobHash(bytes) };
  const inputs = [{ path: 'inputs/painting.png', sha256: jobHash(readFileSync(join(root, 'inputs/painting.png'))) }];
  const expected = { label: 'option-set rig_type / chain-rig_type', parts: loadedPartsIdentity(root, 'project'),
    inputs, files: [{ path: paths[0]!, sha256: jobHash(readFileSync(join(root, paths[0]!))) }, ...inputs, record], plan: null,
    subjects: [] };
  expect(JSON.stringify(readRecordPublished({ root, record, result, phase: 'inventory' }, EXAMPLE_NOW))).toBe(JSON.stringify(expected));
  expect(readFileSync(file)).toEqual(bytes);
});

test('#558 selects by effective stage or explicit order and rejects repetition before writing', () => {
  const { root, file } = stageQuestions(['reference']);
  const project = JSON.parse(readFileSync(file, 'utf8')) as JsonObject;
  project.stage = 'paused';
  project.signoffs = [...(project.signoffs as JsonObject[]),
    { stage: 'paused', checkpoint: null, by: 'reviewer', at: new Date(EXAMPLE_NOW).toISOString(), verbatim: 'Pause the synthetic interview.' }];
  writeFileSync(file, JSON.stringify(project));
  const bytes = readFileSync(file);
  expect(checkProject(root, project, { now: EXAMPLE_NOW, readOnly: true, rawStageReport: true }).effective_stage).toBe('interview');
  const rigType = { questionId: 'rig_type', setId: 'chain-rig_type' };
  const reference = { questionId: 'reference', setId: 'chain-reference' };
  expect(requestedRecordResult(root, true, false, EXAMPLE_NOW))
    .toEqual({ kind: 'option-set', ...rigType, sets: [rigType, reference] });
  expect(requestedRecordResult(root, ['reference', 'rig_type'], false, EXAMPLE_NOW))
    .toEqual({ kind: 'option-set', ...reference, sets: [reference, rigType] });
  const outcome = Bun.spawnSync([process.execPath, ...jobRuntimeExecArgv(), join(import.meta.dir, '../src/cli.ts'),
    'job', 'open', root, '--reviewer', 'reviewer', '--role', 'owner', '--question', 'rig_type', '--question', 'rig_type'],
  { stdout: 'pipe', stderr: 'pipe' });
  expect(outcome.exitCode).toBe(1);
  expect(outcome.stderr.toString().split(':')[0]).toBe('JOB_OPTION_SET_DUPLICATE');
  expect(readWriterBinding(root)).toBeNull();
  expect(readFileSync(file)).toEqual(bytes);
}, 15_000);

test('#558 a three-set publication seals each binding and refreshes the remaining ask', async () => {
  const { root, file, paths } = stageQuestions(['reference', 'seethrough']);
  const host = await openCreateJob(root, { id: 'reviewer', role: 'owner' }, EXAMPLE_NOW, undefined, true);
  hosts.push(host);
  const bytes = readFileSync(file);
  const project = JSON.parse(bytes.toString('utf8')) as JsonObject;
  const sets = ['rig_type', 'reference', 'seethrough'].map(questionId => ({ questionId, setId: `chain-${questionId}` }));
  const items = collectItems(project, { collection: null });
  const files = sets.map(({ questionId }, index) => {
    const path = paths[index]!;
    const binding = { path, sha256: jobHash(readFileSync(join(root, path))) };
    expect(items.find(item => item.id === questionId)?.record.pending_options).toEqual(binding);
    return binding;
  });
  await openRecordPublication(root, host, true, false, EXAMPLE_NOW);
  const status = host.session.status();
  const publication = status.publication!;
  expect(status.pending).toEqual([]);
  expect(publication.source).toMatchObject({
    projectHash: jobHash(bytes),
    selection: { kind: 'option-set', ...sets[0], sets },
    subjects: [],
    optionSets: sets.map(({ questionId, setId }, index) => ({
      questionId, setId, optionSet: { id: setId, sha256: files[index]!.sha256 }, optionSetFile: files[index],
    })),
  });
  const source = publication.source;
  if (!('files' in source)) throw Error('expected a record publication with sealed files');
  for (const file of files) expect(source.files).toContainEqual(file);
  expect(pendingPublications(root)).toEqual([]);
  expect(readFileSync(file)).toEqual(bytes);
  await openRecordPublication(root, host, ['rig_type', 'reference', 'seethrough'], false, EXAMPLE_NOW);
  expect(host.session.status()).toEqual(status);

  const words = join(root, 'owner-answer.txt');
  writeFileSync(words, 'Use the kept choices for the rig type and reference.');
  for (const [index, { questionId }] of sets.slice(0, 2).entries()) {
    interviewAnswerCommand([questionId, root, '--set', files[index]!.path, '--sha256', files[index]!.sha256,
      '--pick', `${questionId}=keep`, '--by', 'reviewer', '--owner-chat', words,
      '--said-at', new Date(EXAMPLE_NOW).toISOString(), '--relayed-by', 'agent'], EXAMPLE_NOW);
  }
  const partiallyAnswered = readFileSync(file);
  await openRecordPublication(root, host, true, false, EXAMPLE_NOW);
  const refreshed = host.session.status();
  expect(refreshed.publication?.publicationId).not.toBe(publication.publicationId);
  expect(refreshed.publication?.source.projectHash).toBe(jobHash(partiallyAnswered));
  expect(refreshed.pending).toEqual([]);
  expect(JSON.stringify(readAcknowledgedPublication(root, host.session.jobId, refreshed.publication!.publicationId)!.result))
    .toBe('{"kind":"option-set","questionId":"seethrough","setId":"chain-seethrough"}');
  expect(readFileSync(file)).toEqual(partiallyAnswered);
}, 15_000);

test('#676 job open --draft publishes a writer-recorded assemble-only draft and asks for its parts verdict', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'create-job-assemble-only-')));
  roots.push(root);
  const chain = join(import.meta.dir, '../templates/example-chain');
  cpSync(join(chain, 'checkpoints/1-parts-verdict'), root, { recursive: true });
  cpSync(join(chain, 'evidence/diff-components.json'), join(root, 'evidence/diff-components.json'));

  const draftRoot = 'derived/drafts/chain';
  const input = `${draftRoot}/input`;
  const assembled = `${draftRoot}/assembled`;
  const parts = `${assembled}/rig`;
  const stack = `${assembled}/render/recomposite_rig.png`;
  mkdirSync(dirname(join(root, stack)), { recursive: true });
  renameSync(join(root, input, 'recomposite_rig.png'), join(root, stack));
  renameSync(join(root, input), join(root, parts));
  rmSync(join(root, draftRoot, 'out'), { recursive: true });

  // Strip the copied checkpoint's rig draft before recording the assemble output.
  const recordPath = join(root, 'project.json');
  const project = JSON.parse(readFileSync(recordPath, 'utf8')) as JsonObject;
  delete project.drafts;
  writeFileSync(recordPath, JSON.stringify(project));
  expect(seedRetainedDraft(['chain', root, '--config', `${draftRoot}/config.json`, '--from', assembled], now).exit).toBe(0);
  expect(JSON.parse(readFileSync(recordPath, 'utf8'))).toMatchObject({ drafts: [
    { id: 'chain', layout: 'assemble-only', parts: { path: parts } },
  ] });

  const partsCheck = 'evidence/parts-check.json';
  writeFileSync(join(root, partsCheck), checkExampleParts(join(root, parts), join(root, 'derived/parts-check')));
  structureSnapshotCommand([root, '--draft', 'chain']);
  advanceCommand(['rigging', root, '--parts-check', partsCheck, '--parts', parts], now);
  diffClassesCommand([root, '--diff-report', 'evidence/diff-components.json', '--by', 'agent'], now);

  // Reuse a real host so the public CLI exits after publishing and asking.
  const host = await openCreateJob(root, { id: 'reviewer', role: 'owner' }, now);
  hosts.push(host);
  const record = readFileSync(recordPath);
  const opening = Bun.spawn([process.execPath, ...jobRuntimeExecArgv(), join(import.meta.dir, 'cli-at.ts'), new Date(now).toISOString(),
    'job', 'open', root, '--draft', 'chain', '--reviewer', 'reviewer', '--role', 'owner'], { stdout: 'pipe', stderr: 'pipe' });
  const [stdout, stderr, exit] = await Promise.all([
    new Response(opening.stdout).text(), new Response(opening.stderr).text(), opening.exited,
  ]);
  expect({ exit, stderr }).toEqual({ exit: 0, stderr: '' });
  const status = host.session.status();
  const publication = status.publication!;
  expect(stdout.trimEnd().split('\n')).toContain(`job: draft chain published (publication ${publication.publicationId})`);
  expect(stdout).not.toContain('job: asked parts-verdict');
  const selector = { kind: 'draft', id: 'chain' } as const;
  expect(publication.source.selector).toEqual(selector);
  expect(publication.source.projectHash).toBe(jobHash(record));
  expect(publication.source.model).toBeNull();
  const partsManifest = `${parts}/parts.json`;
  expect(publication.source.parts?.manifest).toEqual({ path: partsManifest, sha256: jobHash(readFileSync(join(root, partsManifest))) });
  expect(status.pending).toEqual([]);
  const result = { path: 'review-draft-chain.json', selector };
  expect(readAcknowledgedPublication(root, host.session.jobId, publication.publicationId)).toMatchObject({ result, subjects: [] });
  expect(pendingPublications(root)).toEqual([]);
  expect(readFileSync(recordPath)).toEqual(record);

  const context = await readPublished({ root, record: { path: 'project.json', sha256: jobHash(record) }, result });
  expect(context.files).toContainEqual({ path: stack, sha256: jobHash(readFileSync(join(root, stack))) });
  const manifest = JSON.parse(readFileSync(join(root, result.path), 'utf8'));
  expect(manifest).not.toHaveProperty('model');
  const entry = host.session.displayPublication(publication.publicationId).routes.entry;
  const response = await fetch(`${host.origin}${entry}api/stage-parts`);
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ differenceAvailable: true });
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

test('Review carries completed scene-answer diagnostics on publication and refuses invalid editable pending_options with JOB_RECORD_INCOMPLETE', async () => {
  const { root, host } = await bound();
  const options = { schema: 'rig-create/interview-options@1', id: 'scene-options', question: 'post_timing', stage: 'post-interview',
    drafted_by: 'agent', drafted_at: '2026-11-06T00:00:00Z', context: { kind: 'scene' }, assembly: { rule: 'single' },
    asks: [{ id: 'timing', prompt: 'Choose timing', options: [
      { id: 'first', kind: 'value', label: 'First', effect: 'First timing', recommended: true, reason: 'Simple', fragment: 1 },
      { id: 'second', kind: 'value', label: 'Second', effect: 'Second timing', recommended: false, fragment: 2 },
      { id: 'other', kind: 'other', label: 'Other', effect: 'Describe timing', recommended: false },
      { id: 'auto', kind: 'auto', label: 'Auto', effect: 'Delegate timing', recommended: false },
    ] }] };
  const optionBytes = Buffer.from(JSON.stringify(options));
  const setRef = { path: 'scene-options.json', sha256: jobHash(optionBytes) };
  writeFileSync(join(root, 'scene-options.json'), optionBytes);
  const project = JSON.parse(readFileSync(join(root, 'project.json'), 'utf8'));
  project.interview = { post: { items: [{ id: 'post_timing', guide: { at: '2026-11-07T00:00:00Z',
    choice: { spec: 'rig-create/interview-choice@1', set: setRef } } }] } };
  writeFileSync(join(root, 'project.json'), JSON.stringify(project));
  const entry = enqueuePublication(root, readWriterBinding(root)!, { path: 'review-live-v1.json', selector: { kind: 'rig', version: 1 } });
  await publishPending(entry);
  const status = host.session.status();
  const acknowledged = readAcknowledgedPublication(root, host.session.jobId, status.publication!.publicationId)!;
  expect(status.publication?.generation).toBe(1);
  expect(status.generation).toBe(1 + acknowledged.subjects!.length);
  expect(status.publication?.source).toMatchObject({
    projectHash: entry.recordHash,
    selector: { kind: 'rig', version: 1 },
  });
  expect(status.publication?.interview).toMatchObject({
    schema: 'rig-review/job-interview@1',
    project: { path: 'project.json', sha256: entry.recordHash },
    records: [{
      questionId: 'post_timing',
      record: 'interview.post.items[0].guide',
      setId: 'scene-options',
      ref: setRef,
      observedSet: setRef,
      timeKind: 'answer',
      at: '2026-11-07T00:00:00Z',
    }],
    diagnostics: [{
      record: 'interview.post.items[0].guide',
      at: '2026-11-07T00:00:00Z',
      code: 'INTERVIEW_OPTIONS_STALE',
      severity: 'error',
    }],
  });

  const generationBeforeInvalid = status.generation;
  project.interview = { post: { items: [{ id: 'post_timing', pending_options: setRef }] } };
  writeFileSync(join(root, 'project.json'), JSON.stringify(project));
  writeFileSync(join(root, setRef.path), Buffer.concat([optionBytes, Buffer.from('\n')]));
  const invalidEntry = enqueuePublication(root, readWriterBinding(root)!, { path: 'review-live-v1.json', selector: { kind: 'rig', version: 1 } });
  await expect(publishPending(invalidEntry)).rejects.toMatchObject({ code: 'JOB_RECORD_INCOMPLETE' });
  expect(host.session.status().generation).toBe(generationBeforeInvalid);
});

test.each(['drop', 'reorder', 'version'])('review refuses the C4 %s control', async control => {
  const { entry, host } = await bound();
  // The valid two-row fixture makes positional reordering observable.
  const corrupt: typeof readPublished = async input => {
    const context = await readPublished(input);
    const identity = context.parts!;
    const images = [...identity.images];
    if (control === 'drop') images.pop();
    if (control === 'reorder') images.reverse();
    return { ...context, parts: { ...identity, images, enumeratorVersion: control === 'version' ? '4.0.0' : identity.enumeratorVersion } };
  };
  host.stop();
  const corruptedHost = await startJobHost({ ...entry.identity, readPublished: corrupt, readRecordPublished, partsEnumerator,
    installWriterBinding: () => {} });
  hosts.push(corruptedHost);
  const response = await corruptedHost.ports.handleJobApi(new Request(`${corruptedHost.origin}/jobs/${entry.jobId}/api`, {
    method: 'POST', headers: { authorization: `Bearer ${corruptedHost.session.hostCredentials().agent}`, 'content-type': 'application/json' },
    body: JSON.stringify({ schema: entry.identity.apiSchema, verb: 'publish', jobId: entry.jobId, requestId: entry.id,
      idempotencyKey: entry.id, expectedGeneration: 0, result: entry.result,
      freeze: { kind: 'producer-held', holdId: entry.id, record: { path: 'project.json', sha256: entry.recordHash } } }),
  }));
  const result = await response.json() as { ok: boolean; error: { code: string; detail: string } };
  expect(result.ok).toBe(false);
  expect(result.error.code).toBe(control === 'version' ? 'JOB_SOURCE_UNRETAINABLE' : 'JOB_SOURCE_MISMATCH');
  expect(corruptedHost.session.status().generation).toBe(0);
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

function mockedOwnerHost(
  jobId: string,
  origin: string,
  reused: boolean,
  attachment: JobOwnerHost['attachment'],
): JobOwnerHost {
  return {
    session: {
      jobId,
      publicationMode: 'record-and-package',
      apiSchema: JOB_API_V3_SCHEMA,
      status: () => ({ jobId, generation: 0, status: 'active' as const, publication: null, pending: [], cursor: null }),
      hostCredentials: () => ({ agent: 'a'.repeat(64), ui: 'b'.repeat(64) }),
      dispose: () => {},
    } as unknown as JobOwnerHost['session'],
    ports: {
      handleJobApi: async () => Response.json({
        schema: 'rig-review/job-api@2', verb: 'publish', jobId, requestId: 'synthetic-req', generation: 1,
        ok: true, value: { publicationId: 'pub-synthetic-1', generation: 1 },
      }),
      subscribeJob: () => { throw Error('unused'); },
      readPublication: () => { throw Error('unused'); },
      commitUIAct: () => { throw Error('unused'); },
      ackDisplayed: () => { throw Error('unused'); },
      jobLiveness: async () => ({ ok: true as const, value: { active: true, busy: false } }),
    },
    origin,
    ownerUrl: `${origin}/jobs/${jobId}/#cap=${'b'.repeat(64)}`,
    reused,
    attachment,
    stop: () => {},
  };
}

test('strict reuseOnly attach passes expected jobId, origin, listenerIncarnation and binding from the locked WriterBinding', async () => {
  const { root, project } = setup();
  const jobId = 'job-synthetic-strict';
  const origin = 'http://127.0.0.1:43111';
  const initialIncarnation = '11111111-1111-4111-8111-111111111111';
  const rotatedIncarnation = '22222222-2222-4222-8222-222222222222';
  const openMock = async (opts: JobHostOptions): Promise<JobOwnerHost> => {
    expect(opts.reuseOnly).toBeUndefined();
    expect(opts.onRefusal).toBe(reportOwnerSubmitRefusal);
    await opts.installWriterBinding?.({ jobId, origin, fetchCapability: 'c'.repeat(64) });
    return mockedOwnerHost(jobId, origin, false, {
      jobId,
      origin,
      listenerIncarnation: initialIncarnation,
      binding: {
        root: opts.root,
        stateDir: opts.stateDir,
        fingerprint: opts.fingerprint,
        reviewer: opts.reviewer,
        readerId: opts.readerId ?? null,
        bindingId: opts.bindingId ?? null,
        partsEnumeratorId: opts.partsEnumeratorId ?? null,
        partsEnumeratorVersion: opts.partsEnumerator?.version ?? null,
        apiSchema: 'rig-review/job-api@2',
        actSchema: 'rig-review/act@2',
      },
    });
  };
  await openCreateJob(root, { id: 'reviewer', role: 'owner' }, now, openMock);
  const binding = readWriterBinding(root)!;
  expect(binding.listenerIncarnation).toBe(initialIncarnation);
  const path = prepareLiveManifest(root, project, 1);
  const entry = enqueuePublication(root, binding, { path, selector: { kind: 'rig', version: 1 } });
  expect('listenerIncarnation' in entry).toBe(false);
  writePrivateJson(join(root, JOB_BINDING_FILE), { ...binding, listenerIncarnation: rotatedIncarnation }, true);
  let capturedOptions: JobHostOptions | undefined;
  let lockHeldDuringAttach = false;
  const attachMock = async (opts: JobHostOptions): Promise<JobOwnerHost> => {
    expect(opts.onRefusal).toBe(reportOwnerSubmitRefusal);
    capturedOptions = opts;
    lockHeldDuringAttach = acquireJobLock(root, false) === null;
    return mockedOwnerHost(jobId, origin, true, opts.reuseOnly!.expected);
  };
  expect(await reconcileCreateJob(root, item => publishPending(item, undefined, undefined, attachMock))).toBe(1);
  expect(lockHeldDuringAttach).toBe(true);
  expect(capturedOptions?.reuseOnly).toEqual({
    expected: {
      jobId,
      origin,
      listenerIncarnation: rotatedIncarnation,
      binding: {
        root: entry.identity.root,
        stateDir: entry.identity.stateDir,
        fingerprint: entry.identity.fingerprint,
        reviewer: entry.identity.reviewer,
        readerId: entry.identity.readerId,
        bindingId: entry.identity.bindingId,
        partsEnumeratorId: entry.identity.partsEnumeratorId,
        partsEnumeratorVersion: entry.identity.enumeratorVersion,
        apiSchema: 'rig-review/job-api@2',
        actSchema: 'rig-review/act@2',
      },
    },
  });
});

test('ordinary GET reuse returning attachment: null is not strictly attached, not an error, and does not reinstall', async () => {
  const { root } = setup();
  const jobId = 'job-synthetic-get-reuse';
  const origin = 'http://127.0.0.1:43112';
  const incarnation = '11111111-1111-4111-8111-111111111111';
  await openCreateJob(root, { id: 'reviewer', role: 'owner' }, now, async opts => {
    await opts.installWriterBinding?.({ jobId, origin, fetchCapability: 'c'.repeat(64) });
    return mockedOwnerHost(jobId, origin, false, {
      jobId,
      origin,
      listenerIncarnation: incarnation,
      binding: {
        root: opts.root,
        stateDir: opts.stateDir,
        fingerprint: opts.fingerprint,
        reviewer: opts.reviewer,
        readerId: opts.readerId ?? null,
        bindingId: opts.bindingId ?? null,
        partsEnumeratorId: opts.partsEnumeratorId ?? null,
        partsEnumeratorVersion: opts.partsEnumerator?.version ?? null,
        apiSchema: 'rig-review/job-api@2',
        actSchema: 'rig-review/act@2',
      },
    });
  });
  const bindingPath = join(root, JOB_BINDING_FILE);
  const beforeSha256 = jobHash(readFileSync(bindingPath));
  let calls = 0;
  const reusedHost = await openCreateJob(root, { id: 'reviewer', role: 'owner' }, now, async opts => {
    calls++;
    await opts.installWriterBinding?.({ jobId, origin, fetchCapability: 'd'.repeat(64) });
    return mockedOwnerHost(jobId, origin, true, null);
  });
  expect(calls).toBe(1);
  expect(reusedHost.reused).toBe(true);
  expect(reusedHost.attachment).toBeNull();
  expect(jobHash(readFileSync(bindingPath))).toBe(beforeSha256);
  expect(readWriterBinding(root)!.listenerIncarnation).toBe(incarnation);

  const { root: unboundRoot } = setup();
  let unboundCalls = 0;
  const unboundHost = await openCreateJob(unboundRoot, { id: 'reviewer', role: 'owner' }, now, async opts => {
    unboundCalls++;
    await opts.installWriterBinding?.({ jobId, origin, fetchCapability: 'e'.repeat(64) });
    return mockedOwnerHost(jobId, origin, true, null);
  });
  expect(unboundCalls).toBe(1);
  expect(unboundHost.reused).toBe(true);
  expect(unboundHost.attachment).toBeNull();
  expect(existsSync(join(unboundRoot, JOB_BINDING_FILE))).toBe(false);
});

test('JOB_HOST_ATTACH_REFUSED and field-level JOB_HOST_REUSE_MISMATCH map to named Refusals and preserve reasons in pending receipts', async () => {
  const { root, project } = setup();
  const jobId = 'job-synthetic-refusals';
  const origin = 'http://127.0.0.1:43113';
  const incarnation = '11111111-1111-4111-8111-111111111111';
  await openCreateJob(root, { id: 'reviewer', role: 'owner' }, now, async opts => {
    await opts.installWriterBinding?.({ jobId, origin, fetchCapability: 'c'.repeat(64) });
    return mockedOwnerHost(jobId, origin, false, {
      jobId,
      origin,
      listenerIncarnation: incarnation,
      binding: {
        root: opts.root,
        stateDir: opts.stateDir,
        fingerprint: opts.fingerprint,
        reviewer: opts.reviewer,
        readerId: opts.readerId ?? null,
        bindingId: opts.bindingId ?? null,
        partsEnumeratorId: opts.partsEnumeratorId ?? null,
        partsEnumeratorVersion: opts.partsEnumerator?.version ?? null,
        apiSchema: 'rig-review/job-api@2',
        actSchema: 'rig-review/act@2',
      },
    });
  });
  const binding = readWriterBinding(root)!;
  const path = prepareLiveManifest(root, project, 1);
  enqueuePublication(root, binding, { path, selector: { kind: 'rig', version: 1 } });

  const attachRefusals: Extract<JobHostAttachFailure, { code: 'JOB_HOST_ATTACH_REFUSED' }>[] = [
    { code: 'JOB_HOST_ATTACH_REFUSED', reason: 'incarnation-missing', phase: 'record' },
    { code: 'JOB_HOST_ATTACH_REFUSED', reason: 'incarnation-missing', phase: 'probe' },
    { code: 'JOB_HOST_ATTACH_REFUSED', reason: 'closed', phase: 'acceptance' },
    { code: 'JOB_HOST_ATTACH_REFUSED', reason: 'stopped', phase: 'acceptance' },
    { code: 'JOB_HOST_ATTACH_REFUSED', reason: 'race', phase: 'adoption' },
  ];
  for (const refusal of attachRefusals) {
    const thrown = Object.assign(new Error(`${refusal.code}: ${refusal.reason} (${refusal.phase})`), refusal);
    await expect(attachCreateJob(pendingPublications(root)[0]!, undefined, undefined, async () => { throw thrown; }))
      .rejects.toMatchObject({ code: 'JOB_HOST_ATTACH_REFUSED' });
    await expect(reconcileCreateJob(root, item => publishPending(item, undefined, undefined, async () => { throw thrown; })))
      .rejects.toMatchObject({ code: 'JOB_PUBLISH_PENDING' });
    const receipt = pendingPublications(root)[0]!.failure!;
    expect(receipt.code).toBe('JOB_HOST_ATTACH_REFUSED');
    expect(receipt.message).toContain(refusal.reason);
    expect(receipt.message).toContain(refusal.phase);
  }

  const mismatchFailures: Extract<JobHostAttachFailure, { code: 'JOB_HOST_REUSE_MISMATCH' }>[] = [
    { code: 'JOB_HOST_REUSE_MISMATCH', field: 'listenerIncarnation', expected: incarnation, actual: '33333333-3333-4333-8333-333333333333' },
    { code: 'JOB_HOST_REUSE_MISMATCH', field: 'readerId', expected: binding.identity.readerId, actual: 'different-reader' },
    { code: 'JOB_HOST_REUSE_MISMATCH', field: 'origin', expected: origin, actual: 'http://127.0.0.1:43199' },
  ];
  for (const mismatch of mismatchFailures) {
    const thrown = Object.assign(new Error(`${mismatch.code}: ${mismatch.field}`), mismatch);
    await expect(attachCreateJob(pendingPublications(root)[0]!, undefined, undefined, async () => { throw thrown; }))
      .rejects.toMatchObject({ code: 'JOB_HOST_REUSE_MISMATCH' });
    await expect(reconcileCreateJob(root, item => publishPending(item, undefined, undefined, async () => { throw thrown; })))
      .rejects.toMatchObject({ code: 'JOB_PUBLISH_PENDING' });
    const receipt = pendingPublications(root)[0]!.failure!;
    expect(receipt.code).toBe('JOB_HOST_REUSE_MISMATCH');
    expect(receipt.message).toContain(mismatch.field);
    expect(receipt.message).toContain(String(mismatch.expected));
    expect(receipt.message).toContain(String(mismatch.actual));
  }
});

test('reuse-only attach never writes the binding and leaves its sha256 identical before and after', async () => {
  const { root, project } = setup();
  const jobId = 'job-synthetic-readonly-binding';
  const origin = 'http://127.0.0.1:43114';
  const incarnation = '44444444-4444-4444-8444-444444444444';
  await openCreateJob(root, { id: 'reviewer', role: 'owner' }, now, async opts => {
    await opts.installWriterBinding?.({ jobId, origin, fetchCapability: 'c'.repeat(64) });
    return mockedOwnerHost(jobId, origin, false, {
      jobId,
      origin,
      listenerIncarnation: incarnation,
      binding: {
        root: opts.root,
        stateDir: opts.stateDir,
        fingerprint: opts.fingerprint,
        reviewer: opts.reviewer,
        readerId: opts.readerId ?? null,
        bindingId: opts.bindingId ?? null,
        partsEnumeratorId: opts.partsEnumeratorId ?? null,
        partsEnumeratorVersion: opts.partsEnumerator?.version ?? null,
        apiSchema: 'rig-review/job-api@2',
        actSchema: 'rig-review/act@2',
      },
    });
  });
  const bindingPath = join(root, JOB_BINDING_FILE);
  const beforeSha256 = jobHash(readFileSync(bindingPath));
  const binding = readWriterBinding(root)!;
  const path = prepareLiveManifest(root, project, 1);
  const entry = enqueuePublication(root, binding, { path, selector: { kind: 'rig', version: 1 } });
  const attached = await attachCreateJob(entry, undefined, undefined, async opts => {
    await opts.installWriterBinding?.({ jobId: 'tampered', origin: 'http://127.0.0.1:49999', fetchCapability: 'f'.repeat(64) });
    return mockedOwnerHost(jobId, origin, true, opts.reuseOnly!.expected);
  });
  attached.stop();
  const afterAttachSha256 = jobHash(readFileSync(bindingPath));
  expect(afterAttachSha256).toBe(beforeSha256);
  expect(await reconcileCreateJob(root, item => publishPending(item, undefined, undefined, async opts => {
    await opts.installWriterBinding?.({ jobId: 'tampered', origin: 'http://127.0.0.1:49999', fetchCapability: 'f'.repeat(64) });
    return mockedOwnerHost(jobId, origin, true, opts.reuseOnly!.expected);
  }))).toBe(1);
  const afterReconcileSha256 = jobHash(readFileSync(bindingPath));
  expect(afterReconcileSha256).toBe(beforeSha256);
});

test('#382 draft publication binds inputs[0] in producer.source, seals it in files, and refuses missing or drifted painting bytes before manifest write', () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'create-draft-pub-test-')));
  roots.push(root);
  cpSync(join(import.meta.dir, '../templates/example-chain/checkpoints/1-parts-verdict'), root, { recursive: true });
  const manifestPath = join(root, 'review-draft-chain.json');
  rmSync(manifestPath, { force: true });
  const readRecord = (): JsonObject => JSON.parse(readFileSync(join(root, 'project.json'), 'utf8'));

  const missingInputs = readRecord();
  missingInputs.inputs = [];
  expect(() => draftPublishedContext(root, missingInputs, 'chain')).toThrow(expect.objectContaining({ code: 'JOB_PUBLICATION_INVALID' }));
  expect(() => prepareDraftManifest(root, missingInputs, 'chain')).toThrow(expect.objectContaining({ code: 'JOB_PUBLICATION_INVALID' }));
  expect(existsSync(manifestPath)).toBe(false);

  const originalPainting = readFileSync(join(root, 'inputs/painting.png'));
  writeFileSync(join(root, 'inputs/painting.png'), Buffer.concat([originalPainting, Buffer.from([0x00])]));
  expect(() => draftPublishedContext(root, readRecord(), 'chain')).toThrow(expect.objectContaining({ code: 'JOB_PUBLICATION_INVALID' }));
  expect(() => prepareDraftManifest(root, readRecord(), 'chain')).toThrow(expect.objectContaining({ code: 'JOB_PUBLICATION_INVALID' }));
  expect(existsSync(manifestPath)).toBe(false);

  rmSync(join(root, 'inputs/painting.png'));
  expect(() => prepareDraftManifest(root, readRecord(), 'chain')).toThrow(expect.objectContaining({ code: 'JOB_PUBLICATION_INVALID' }));
  expect(existsSync(manifestPath)).toBe(false);

  writeFileSync(join(root, 'inputs/painting.png'), originalPainting);
  const project = readRecord();
  const context = draftPublishedContext(root, project, 'chain');
  const expectedPainting = (project.inputs as JsonObject[])[0]!;
  expect(context.files).toContainEqual({
    path: String(expectedPainting.path),
    sha256: String(expectedPainting.sha256),
  });
  const written = prepareDraftManifest(root, project, 'chain');
  expect(written).toBe('review-draft-chain.json');
  const parsed = JSON.parse(readFileSync(manifestPath, 'utf8')) as JsonObject;
  expect(parsed.producer).toEqual({
    config: 'derived/drafts/chain/config.json',
    parts: 'derived/drafts/chain/input',
    source: 'inputs/painting.png',
  });

  expect(validateSourceOnlyList(SOURCE_ONLY_TESTS).size).toBe(SOURCE_ONLY_TESTS.length);
  const sourceCiTests = validateSourceOnlyList(JSON.parse(
    readFileSync(join(import.meta.dir, '../scripts/source-ci-tests.json'), 'utf8'),
  ) as SourceOnlyTestEntry[]);
  for (const entry of SOURCE_ONLY_TESTS) expect(sourceCiTests.get(entry.name)?.file).toBe(entry.file);
  expect(validateSourceOnlyList([]).size).toBe(0);
  expect(() =>
    validateSourceOnlyList([
      { file: 'tests/a.test.ts', name: 'same', reason: 'r1' },
      { file: 'tests/b.test.ts', name: 'same', reason: 'r2' },
    ]),
  ).toThrow('Duplicate source-only test entry');
  const parsedNames = parsePassedTestNames(
    '\u001b[32m(pass)\u001b[0m exact test name extended [12.34ms]\r\n✓ second exact test [2s]\n(fail) failed test [1.00ms]\n',
  );
  expect(parsedNames.has('exact test name extended')).toBe(true);
  expect(parsedNames.has('exact test name')).toBe(false);
  expect(parsedNames.has('second exact test')).toBe(true);
  expect(parsedNames.has('failed test')).toBe(false);
});

test('#404 draft publication binds the declared painting in producer.source when it is not inputs[0]', () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'create-draft-pub-test-')));
  roots.push(root);
  cpSync(join(import.meta.dir, '../templates/example-chain/checkpoints/1-parts-verdict'), root, { recursive: true });
  rmSync(join(root, 'review-draft-chain.json'), { force: true });
  const project = JSON.parse(readFileSync(join(root, 'project.json'), 'utf8')) as JsonObject;
  const first = (project.inputs as JsonObject[])[0]!;
  const bytes = Buffer.concat([readFileSync(join(root, String(first.path))), Buffer.from([0x00])]);
  writeFileSync(join(root, 'inputs/declared.png'), bytes);
  project.inputs = [...(project.inputs as JsonObject[]), { path: 'inputs/declared.png', sha256: jobHash(bytes), bytes: bytes.length, origin: 'synthetic', at: String(first.at) }];
  project.painting = 'inputs/declared.png';
  const context = draftPublishedContext(root, project, 'chain');
  expect(context.files).toContainEqual({ path: 'inputs/declared.png', sha256: jobHash(bytes) });
  prepareDraftManifest(root, project, 'chain');
  const parsed = JSON.parse(readFileSync(join(root, 'review-draft-chain.json'), 'utf8')) as JsonObject;
  expect((parsed.producer as JsonObject).source).toBe('inputs/declared.png');
});

test('#382 source-linked draft publication serves /review-painting and stage-parts painting metadata with and without painting_in_rig', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'create-draft-source-consumer-')));
  roots.push(root);
  cpSync(join(import.meta.dir, '../templates/example-chain/checkpoints/1-parts-verdict'), root, { recursive: true });
  rmSync(join(root, 'review-draft-chain.json'), { force: true });

  const host = await openCreateJob(root, { id: 'reviewer', role: 'owner' }, now);
  hosts.push(host);
  const project = JSON.parse(readFileSync(join(root, 'project.json'), 'utf8')) as JsonObject;
  const expectedPainting = (project.inputs as JsonObject[])[0]!;
  const paintingBytes = readFileSync(join(root, String(expectedPainting.path)));
  expect(jobHash(paintingBytes)).toBe(String(expectedPainting.sha256));

  const binding = readWriterBinding(root)!;
  const manifestRel = prepareDraftManifest(root, project, 'chain');
  const entry = enqueuePublication(root, binding, { path: manifestRel, selector: { kind: 'draft', id: 'chain' } });
  await reconcilePublication(root, entry, publishPending);

  const publicationId = host.session.status().publication!.publicationId;
  const entryBase = host.session.displayPublication(publicationId).routes.entry;
  const stageRes = await fetch(`${host.origin}${entryBase}api/stage-parts`);
  expect(stageRes.status).toBe(200);
  const stageJson = await stageRes.json() as {
    differenceAvailable?: boolean;
    painting?: {
      sha256: string;
      width: number;
      height: number;
    } | null;
  };
  expect(stageJson.differenceAvailable).toBe(true);
  expect(stageJson.painting).toEqual({
    sha256: String(expectedPainting.sha256),
    width: expect.any(Number),
    height: expect.any(Number),
  });

  const paintingRes = await fetch(`${host.origin}${entryBase}review-painting`);
  expect(paintingRes.status).toBe(200);
  expect(paintingRes.headers.get('content-type')).toBe('image/png');
  const servedBytes = Buffer.from(await paintingRes.arrayBuffer());
  expect(jobHash(servedBytes)).toBe(String(expectedPainting.sha256));

  // Historical draft without painting_in_rig in parts.json keeps Original (/review-painting) available while differenceAvailable is false.
  const rootNoDiff = realpathSync(mkdtempSync(join(tmpdir(), 'create-draft-source-nodiff-')));
  roots.push(rootNoDiff);
  cpSync(join(import.meta.dir, '../templates/example-chain/checkpoints/1-parts-verdict'), rootNoDiff, { recursive: true });
  rmSync(join(rootNoDiff, 'review-draft-chain.json'), { force: true });
  const partsManifestRel = 'derived/drafts/chain/input/parts.json';
  const partsManifestAbs = join(rootNoDiff, partsManifestRel);
  const partsManifest = JSON.parse(readFileSync(partsManifestAbs, 'utf8')) as JsonObject;
  delete partsManifest.painting_in_rig;
  const newPartsManifestBytes = Buffer.from(`${JSON.stringify(partsManifest, null, 2)}\n`);
  writeFileSync(partsManifestAbs, newPartsManifestBytes);
  const projectNoDiff = JSON.parse(readFileSync(join(rootNoDiff, 'project.json'), 'utf8')) as JsonObject;
  const draftNoDiff = (projectNoDiff.drafts as JsonObject[])[0]!;
  const draftPartsFiles = ((draftNoDiff.parts as JsonObject).files as JsonObject[]).filter(f => f.path !== 'derived/drafts/chain/input/painting_in_rig.png');
  for (const file of draftPartsFiles) {
    if (file.path === partsManifestRel) file.sha256 = jobHash(newPartsManifestBytes);
  }
  (draftNoDiff.parts as JsonObject).files = draftPartsFiles;
  writeFileSync(join(rootNoDiff, 'project.json'), `${JSON.stringify(projectNoDiff, null, 2)}\n`);

  const hostNoDiff = await openCreateJob(rootNoDiff, { id: 'reviewer', role: 'owner' }, now);
  hosts.push(hostNoDiff);
  const projectNoDiffAfterOpen = JSON.parse(readFileSync(join(rootNoDiff, 'project.json'), 'utf8')) as JsonObject;
  const bindingNoDiff = readWriterBinding(rootNoDiff)!;
  const manifestNoDiff = prepareDraftManifest(rootNoDiff, projectNoDiffAfterOpen, 'chain');
  const entryNoDiff = enqueuePublication(rootNoDiff, bindingNoDiff, { path: manifestNoDiff, selector: { kind: 'draft', id: 'chain' } });
  await reconcilePublication(rootNoDiff, entryNoDiff, publishPending);

  const pubNoDiffId = hostNoDiff.session.status().publication!.publicationId;
  const entryBaseNoDiff = hostNoDiff.session.displayPublication(pubNoDiffId).routes.entry;
  const stageNoDiffRes = await fetch(`${hostNoDiff.origin}${entryBaseNoDiff}api/stage-parts`);
  expect(stageNoDiffRes.status).toBe(200);
  const stageNoDiffJson = await stageNoDiffRes.json() as typeof stageJson;
  expect(stageNoDiffJson.differenceAvailable).toBe(false);
  expect(stageNoDiffJson.painting).toEqual({
    sha256: String(expectedPainting.sha256),
    width: expect.any(Number),
    height: expect.any(Number),
  });
  const paintingNoDiffRes = await fetch(`${hostNoDiff.origin}${entryBaseNoDiff}review-painting`);
  expect(paintingNoDiffRes.status).toBe(200);
  expect(jobHash(Buffer.from(await paintingNoDiffRes.arrayBuffer()))).toBe(String(expectedPainting.sha256));
});

test('#389 parts-review drafts publish without unready approval and recover through agent diff_map', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'create-draft-diffmap-gate-')));
  roots.push(root);
  cpSync(join(import.meta.dir, '../templates/example-chain/checkpoints/1-parts-verdict'), root, { recursive: true });
  cpSync(join(import.meta.dir, '../templates/example-chain/evidence/diff-components.json'), join(root, 'evidence/diff-components.json'));

  const jobId = 'job-synthetic-diffmap-389';
  const origin = 'http://127.0.0.1:43189';
  const incarnation = '38938938-3893-4389-8389-389389389389';
  const apiCalls: { schema: string; verb: string; subject?: unknown }[] = [];
  let publicationCount = 0;
  const makeHost = (reused: boolean, expected?: NonNullable<JobHostOptions['reuseOnly']>['expected']): JobOwnerHost => {
    const base = mockedOwnerHost(jobId, origin, reused, expected ?? null);
    base.ports.handleJobApi = async req => {
      const body = JSON.parse(await req.text()) as { schema: string; verb: string; subject?: unknown };
      if (body.verb !== 'progress') {
        apiCalls.push({ schema: body.schema, verb: body.verb, ...(body.subject !== undefined ? { subject: body.subject } : {}) });
      }
      if (body.verb === 'next') {
        return Response.json({
          schema: JOB_API_V3_SCHEMA, verb: 'next', jobId, requestId: 'synthetic-next', generation: 1,
          ok: true, value: { status: 'timeout', events: [], cursor: null },
        });
      }
      return Response.json({
        schema: JOB_API_SCHEMA, verb: 'publish', jobId, requestId: 'synthetic-pub', generation: 1,
        ok: true, value: { publicationId: `pub-synthetic-389-${++publicationCount}`, generation: 1 },
      });
    };
    return base;
  };

  await openCreateJob(root, { id: 'reviewer', role: 'owner' }, now, async opts => {
    await opts.installWriterBinding?.({ jobId, origin, fetchCapability: 'c'.repeat(64) });
    return makeHost(false, {
      jobId,
      origin,
      listenerIncarnation: incarnation,
      binding: {
        root: opts.root,
        stateDir: opts.stateDir,
        fingerprint: opts.fingerprint,
        reviewer: opts.reviewer,
        readerId: opts.readerId ?? null,
        bindingId: opts.bindingId ?? null,
        partsEnumeratorId: opts.partsEnumeratorId ?? null,
        partsEnumeratorVersion: opts.partsEnumerator?.version ?? null,
        apiSchema: 'rig-review/job-api@2',
        actSchema: 'rig-review/act@2',
      },
    });
  });
  const binding = readWriterBinding(root)!;

  // Parts-stage inventory can publish without asking the owner before evidence and advance.
  const partsProject = JSON.parse(readFileSync(join(root, 'project.json'), 'utf8')) as JsonObject;
  const partsManifest = prepareDraftManifest(root, partsProject, 'chain');
  const partsPublished = await readPublished({
    root,
    record: { path: 'project.json', sha256: jobHash(readFileSync(join(root, 'project.json'))) },
    result: { path: partsManifest, selector: { kind: 'draft', id: 'chain' } },
  });
  expect(partsPublished.subjects).toEqual([]);
  structureSnapshotCommand([root, '--draft', 'chain', '--out', 'evidence/structure-chain.json']);

  // Use the sealed arrival to exercise the historical parts-review diagnostics without a diff map.
  const sealed = JSON.parse(readFileSync(join(import.meta.dir, '../templates/example-chain/project.json'), 'utf8')) as JsonObject;
  const arrival = (sealed.advances as JsonObject[]).find(move => move.stage === 'parts-review')!;
  partsProject.stage = 'parts-review';
  partsProject.advances = [...(partsProject.advances as JsonObject[]), arrival];
  writeFileSync(join(root, 'project.json'), `${JSON.stringify(partsProject, null, 2)}\n`);
  const unsignedRecordBytes = readFileSync(join(root, 'project.json'));
  const unsignedProject = JSON.parse(unsignedRecordBytes.toString('utf8')) as JsonObject;
  const draftManifest = prepareDraftManifest(root, unsignedProject, 'chain');
  const result = { path: draftManifest, selector: { kind: 'draft' as const, id: 'chain' } };

  const warnings: import('../src/check.ts').Finding[] = [];
  const unready = draftPublicationContext(root, unsignedProject, 'chain', warnings);
  expect(warnings.map(finding => finding.code)).toEqual(['DIFF_MAP_MISSING']);
  expect(warnings[0]!.message).toContain('signoffs[3] diff_map');
  expect(unready.subjects).toEqual([]);
  const published = await readPublished({
    root, record: { path: 'project.json', sha256: jobHash(unsignedRecordBytes) }, result,
  });
  expect(published.subjects).toEqual(unready.subjects);
  enqueuePublication(root, binding, result, unsignedRecordBytes);
  expect(await reconcileCreateJob(root, item => publishPending(item, undefined, undefined,
    async opts => makeHost(true, opts.reuseOnly!.expected)))).toBe(1);
  expect(apiCalls).toEqual([
    { schema: JOB_API_SCHEMA, verb: 'publish' },
  ]);
  expect(readAcknowledgedPublication(root, jobId, 'pub-synthetic-389-1')!.subjects).toEqual(unready.subjects);
  expect(readFileSync(join(root, 'project.json'))).toEqual(unsignedRecordBytes);
  expect(pendingPublications(root)).toEqual([]);
  apiCalls.length = 0;

  // An invalid agent map still withholds the verdict, using its existing named finding.
  const brokenProject = structuredClone(unsignedProject);
  brokenProject.diff_map = { by: 'user', at: '2026-11-08T00:00:00Z' };
  const brokenWarnings: import('../src/check.ts').Finding[] = [];
  expect(draftPublicationContext(root, brokenProject, 'chain', brokenWarnings).subjects).toEqual(unready.subjects);
  expect(brokenWarnings.map(finding => finding.code)).toEqual(['DIFF_MAP_NOT_AGENT']);

  // Acknowledged inventory publication leaves the public repair writer usable.
  diffClassesCommand([root, '--diff-report', 'evidence/diff-components.json', '--by', 'agent'], now);
  const readyBytes = readFileSync(join(root, 'project.json'));
  const readyProject = JSON.parse(readyBytes.toString('utf8')) as JsonObject;
  const readyManifest = prepareDraftManifest(root, readyProject, 'chain');
  const readyContext = await readPublished({
    root,
    record: { path: 'project.json', sha256: jobHash(readyBytes) },
    result: { path: readyManifest, selector: { kind: 'draft', id: 'chain' } },
  });
  expect(readyContext.subjects).toEqual([]);

  enqueuePublication(root, binding, { path: readyManifest, selector: result.selector }, readyBytes);
  expect(
    await reconcileCreateJob(root, item => publishPending(item, undefined, undefined, async opts => makeHost(true, opts.reuseOnly!.expected))),
  ).toBe(1);
  expect(pendingPublications(root)).toEqual([]);
  expect(apiCalls).toEqual([
    { schema: JOB_API_SCHEMA, verb: 'publish' },
  ]);
  const acknowledged = readAcknowledgedPublication(root, jobId, 'pub-synthetic-389-2')!;
  expect(acknowledged.subjects).toEqual([]);

  // A structurally broken committed publication stays pending and blocks unrelated writes.
  writeFileSync(join(root, 'project.json'), unsignedRecordBytes);
  enqueuePublication(root, binding, result);
  apiCalls.length = 0;
  const painting = (unsignedProject.inputs as JsonObject[])[0]!;
  writeFileSync(join(root, String(painting.path)), 'synthetic changed painting');
  await expect(
    publishPending(pendingPublications(root)[0]!, undefined, undefined, async opts => makeHost(true, opts.reuseOnly!.expected)),
  ).rejects.toMatchObject({ code: 'JOB_PUBLICATION_INVALID' });
  expect(apiCalls).toEqual([]);

  await expect(
    reconcileCreateJob(root, item => publishPending(item, undefined, undefined, async opts => makeHost(true, opts.reuseOnly!.expected))),
  ).rejects.toMatchObject({ code: 'JOB_PUBLISH_PENDING' });
  const pendingFailure = pendingPublications(root)[0]!.failure!;
  expect(pendingFailure.code).toBe('JOB_PUBLICATION_INVALID');
  expect(pendingFailure.message).toContain('inputs[0]');
  expect(apiCalls).toEqual([]);

  expect(() => diffClassesCommand([root, '--diff-report', 'evidence/diff-components.json', '--by', 'agent'], now))
    .toThrow(expect.objectContaining({ code: 'JOB_PUBLISH_PENDING' }));
  expect(readFileSync(join(root, 'project.json'))).toEqual(unsignedRecordBytes);
  expect(pendingPublications(root)).toHaveLength(1);
});


test('normal publication omits only the withdrawn checkpoint and retains its signed step bytes', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'create-withdraw-publication-')));
  roots.push(root);
  cpSync(join(import.meta.dir, '../templates/example-chain/checkpoints/1-parts-verdict'), root, { recursive: true });
  const project = JSON.parse(readFileSync(join(root, 'project.json'), 'utf8')) as JsonObject;
  const plan = project.plan as JsonObject;
  const steps = plan.steps as JsonObject[];
  const assemble = steps.find(step => step.id === 'assemble')!;
  assemble.status = 'at-checkpoint'; assemble.status_history = [];
  project.signoffs = (project.signoffs as JsonObject[]).filter(signoff => signoff.checkpoint !== 'assemble');
  writeFileSync(join(root, 'project.json'), JSON.stringify(project));
  const hash = stepHash(assemble);
  expect(checkpointProblem(project, 'parts', 'assemble')).toBeNull();
  plan.checkpoint_withdrawals = [{ schema: 'rig-create/checkpoint-withdrawal@1', step: structuredClone(assemble),
    sha256: hash, generation: 0, by: 'operator', at: new Date(now).toISOString(), reason: 'Retire one checkpoint.',
    verbatim: 'Keep its evidence.' }];
  writeFileSync(join(root, 'project.json'), JSON.stringify(project));
  const after = JSON.parse(readFileSync(join(root, 'project.json'), 'utf8')) as JsonObject;
  expect(checkpointProblem(after, 'parts', 'assemble')).not.toBeNull();
  const path = prepareDraftManifest(root, after, 'chain');
  const published = await readPublished({ root, record: { path: 'project.json', sha256: jobHash(readFileSync(join(root, 'project.json'))) },
    result: { path, selector: { kind: 'draft', id: 'chain' } } });
  expect(published.subjects).toEqual([]);
  expect(stepHash(((after.plan as JsonObject).steps as JsonObject[])[1]!)).toBe(hash);
  const rigStep = { id: 'meshes', phase: 'rig', status: 'at-checkpoint', checkpoint: { delegated: false, value: true, by: 'user', at: '2026-11-06T00:00:00Z', verbatim: 'Inspect.' } };
  const motionStep = { ...rigStep, id: 'motion' };
  const rig: JsonObject = { plan: { steps: [rigStep, motionStep], checkpoint_withdrawals: [{ schema: 'rig-create/checkpoint-withdrawal@1', step: rigStep,
    sha256: stepHash(rigStep), generation: 0, by: 'operator', at: '2026-11-07T00:00:00Z', reason: 'Retire meshes.', verbatim: 'Keep motion.' }] } };
  expect(checkpointProblem(rig, 'rigging', 'meshes')).not.toBeNull();
  expect(checkpointProblem(rig, 'rigging', 'motion')).toBeNull();
});

test.each(['rig', 'post'] as const)('new %s publication binds exactly one original PNG without writing the project', kind => {
  const { root, project } = setup();
  if (kind === 'post') (project.versions as JsonObject[]).push({ n: 2, kind: 'post', rig_version: 1 });
  const before = readFileSync(join(root, 'project.json'));
  const path = prepareLiveManifest(root, project, kind === 'post' ? 2 : 1);
  const manifest = JSON.parse(readFileSync(join(root, path), 'utf8'));
  const painting = (project.inputs as JsonObject[])[0];
  expect(manifest.references).toEqual([{ id: 'original-painting', label: 'Original painting', type: 'image', path: painting.path, width: 8, height: 16 }]);
  expect(jobHash(readFileSync(join(root, manifest.references[0].path)))).toBe(String(painting.sha256));
  expect(readFileSync(join(root, 'project.json')).equals(before)).toBe(true);
  const bytes = readFileSync(join(root, path));
  expect(prepareLiveManifest(root, project, kind === 'post' ? 2 : 1)).toBe(path);
  expect(readFileSync(join(root, path)).equals(bytes)).toBe(true);
});

test.each(['rig', 'post'] as const)('old %s publication stays byte-identical and arbitrary edits are refused', kind => {
  const { root, project } = setup();
  if (kind === 'post') (project.versions as JsonObject[]).push({ n: 2, kind: 'post', rig_version: 1 });
  const n = kind === 'post' ? 2 : 1;
  const path = prepareLiveManifest(root, project, n);
  const manifest = JSON.parse(readFileSync(join(root, path), 'utf8'));
  manifest.references = [];
  const bytes = Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`);
  writeFileSync(join(root, path), bytes);
  // Legacy reopening must not acquire a new source requirement.
  const inputs = project.inputs;
  delete project.inputs;
  expect(prepareLiveManifest(root, project, n)).toBe(path);
  expect(readFileSync(join(root, path)).equals(bytes)).toBe(true);
  project.inputs = inputs;
  manifest.title = 'Arbitrary replacement';
  const changed = JSON.stringify(manifest);
  writeFileSync(join(root, path), changed);
  expect(() => prepareLiveManifest(root, project, n)).toThrow(expect.objectContaining({ code: 'JOB_PUBLICATION_INVALID' }));
  expect(readFileSync(join(root, path), 'utf8')).toBe(changed);
});

test.each(['hash', 'header', 'path'] as const)('invalid original painting %s refuses before publication', defect => {
  const { root, project } = setup();
  const painting = (project.inputs as JsonObject[])[0];
  if (defect === 'hash') painting.sha256 = '0'.repeat(64);
  if (defect === 'header') {
    const bytes = Buffer.from('not a PNG');
    writeFileSync(join(root, String(painting.path)), bytes);
    painting.sha256 = jobHash(bytes);
    painting.bytes = bytes.length;
  }
  if (defect === 'path') painting.path = '../painting.png';
  const before = readFileSync(join(root, 'project.json'));
  expect(() => prepareLiveManifest(root, project, 1)).toThrow(expect.objectContaining({ code: 'JOB_PUBLICATION_INVALID' }));
  expect(existsSync(join(root, 'review-live-v1.json'))).toBe(false);
  expect(readFileSync(join(root, 'project.json')).equals(before)).toBe(true);
});


test('an SVG original publishes exactly one image reference without dimensions', () => {
  const { root, project } = setup();
  const bytes = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="8" height="16"><rect width="8" height="16"/></svg>');
  const source = 'derived/review/v1/original.svg';
  writeFileSync(join(root, source), bytes);
  project.inputs = [{ path: source, sha256: jobHash(bytes), bytes: bytes.length }];
  const before = readFileSync(join(root, 'project.json'));
  const path = prepareLiveManifest(root, project, 1);
  const manifest = JSON.parse(readFileSync(join(root, path), 'utf8'));
  expect(manifest.references).toEqual([{ id: 'original-painting', label: 'Original painting', type: 'image', path: source }]);
  expect(jobHash(readFileSync(join(root, manifest.references[0].path)))).toBe(jobHash(bytes));
  expect(readFileSync(join(root, 'project.json')).equals(before)).toBe(true);
});


test.each(['rig', 'post'] as const)('#404 a %s publication references the declared painting when it is not inputs[0]', kind => {
  const { root, project } = setup();
  if (kind === 'post') (project.versions as JsonObject[]).push({ n: 2, kind: 'post', rig_version: 1 });
  const n = kind === 'post' ? 2 : 1;
  const painting = (project.inputs as JsonObject[])[0]!;
  const decoy = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"/>');
  writeFileSync(join(root, 'derived/review/v1/sketch.svg'), decoy);
  const sketch = { path: 'derived/review/v1/sketch.svg', sha256: jobHash(decoy), bytes: decoy.length, origin: 'synthetic sketch', at: new Date(now).toISOString() };
  project.inputs = [sketch, painting];
  // An undeclared record keeps the positional original.
  const undeclared = prepareLiveManifest(root, project, n);
  expect(JSON.parse(readFileSync(join(root, undeclared), 'utf8')).references).toEqual([{ id: 'original-painting', label: 'Original painting', type: 'image', path: sketch.path }]);
  rmSync(join(root, undeclared));
  project.painting = painting.path;
  const declared = prepareLiveManifest(root, project, n);
  expect(JSON.parse(readFileSync(join(root, declared), 'utf8')).references).toEqual([{ id: 'original-painting', label: 'Original painting', type: 'image', path: painting.path, width: 8, height: 16 }]);
  rmSync(join(root, declared));
  project.painting = 'derived/review/v1/unregistered.png';
  expect(() => prepareLiveManifest(root, project, n)).toThrow(expect.objectContaining({ code: 'JOB_PUBLICATION_INVALID' }));
  expect(existsSync(join(root, declared))).toBe(false);
});

test.each(['rig', 'post'] as const)('a %s publication without an original preserves the optional-input contract', kind => {
  for (const inputs of [undefined, []]) {
    const { root, project } = setup();
    if (inputs === undefined) delete project.inputs;
    else project.inputs = inputs;
    if (kind === 'post') (project.versions as JsonObject[]).push({ n: 2, kind: 'post', rig_version: 1 });
    const before = readFileSync(join(root, 'project.json'));
    const n = kind === 'post' ? 2 : 1;
    const path = prepareLiveManifest(root, project, n);
    const bytes = readFileSync(join(root, path));
    expect(JSON.parse(bytes.toString()).references).toEqual([]);
    expect(prepareLiveManifest(root, project, n)).toBe(path);
    expect(readFileSync(join(root, path)).equals(bytes)).toBe(true);
    expect(readFileSync(join(root, 'project.json')).equals(before)).toBe(true);
    const changed = JSON.parse(bytes.toString());
    changed.title = 'Unexpected replacement';
    writeFileSync(join(root, path), JSON.stringify(changed));
    expect(() => prepareLiveManifest(root, project, n)).toThrow(expect.objectContaining({ code: 'JOB_PUBLICATION_INVALID' }));
  }
});


test.each(['missing', 'hash'] as const)('a complete original with %s bytes is already a check refusal', defect => {
  const { root, project } = setup();
  const input = (project.inputs as JsonObject[])[0];
  if (defect === 'missing') rmSync(join(root, String(input.path)));
  else input.sha256 = '0'.repeat(64);
  const findings = { dir: root, project, refusals: [] as { code: string; path: string; message: string }[], warnings: [] as { code: string; path: string; message: string }[] };
  checkInputs(findings);
  expect(findings.refusals.map(finding => finding.code)).toEqual([defect === 'missing' ? 'INPUT_FILE_UNREADABLE' : 'INPUT_FILE_CHANGED']);
  expect(() => prepareLiveManifest(root, project, 1)).toThrow(expect.objectContaining({ code: 'JOB_PUBLICATION_INVALID' }));
  expect(existsSync(join(root, 'review-live-v1.json'))).toBe(false);
});

test.each(['missing', 'hash'] as const)('a legacy original with %s bytes retains the existing input warning and publishes without a reference', defect => {
  const { root, project } = setup();
  const input = (project.inputs as JsonObject[])[0];
  delete input.at;
  if (defect === 'missing') rmSync(join(root, String(input.path)));
  else input.sha256 = '0'.repeat(64);
  const findings = { dir: root, project, refusals: [] as { code: string; path: string; message: string }[], warnings: [] as { code: string; path: string; message: string }[] };
  checkInputs(findings);
  expect(findings.refusals).toEqual([]);
  expect(findings.warnings.map(finding => finding.code)).toEqual(['INPUT_WRITER_MISSING']);
  const warnings: typeof findings.warnings = [];
  const before = readFileSync(join(root, 'project.json'));
  const path = prepareLiveManifest(root, project, 1, warnings);
  expect(JSON.parse(readFileSync(join(root, path), 'utf8')).references).toEqual([]);
  expect(warnings).toEqual(findings.warnings);
  expect(readFileSync(join(root, 'project.json')).equals(before)).toBe(true);
});

function generationSetup(): { root: string; project: JsonObject } {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'create-generation-')));
  roots.push(root);
  cpSync(join(import.meta.dir, '../templates/example-chain/checkpoints/3-rig-review'), root, { recursive: true });
  const project = JSON.parse(readFileSync(join(root, 'project.json'), 'utf8')) as JsonObject;
  return { root, project };
}

test('opening a retained rig g2 seals its manifest and preserves both generations and the rig', async () => {
  const { root, project } = generationSetup();
  const { supersedes, manifest } = retainRigPublicationGeneration(root, project, now);
  const model = 'derived/review/v1/out/check/build/skeleton.model.json';
  const paths = [supersedes.path, manifest.path, model];
  const before = paths.map(path => readFileSync(join(root, path)));

  expect(liveManifestPath(root, project, 1)).toBe(manifest.path);
  expect(liveManifestPath(root, project, 1, { id: 'create-v1', revision: 'v1' })).toBe(supersedes.path);
  expect(prepareLiveManifest(root, project, 1)).toBe(manifest.path);
  const context = await readPublished({ root,
    record: { path: 'project.json', sha256: jobHash(readFileSync(join(root, 'project.json'))) },
    result: { path: manifest.path, selector: { kind: 'rig', version: 1 } } });
  expect(context.files).toContainEqual(manifest);
  const host = await openCreateJob(root, { id: 'reviewer', role: 'owner' }, now);
  hosts.push(host);
  const lines = await openDraftPublication(root, host, now, undefined, '1');
  const publication = host.session.status().publication!;
  expect(lines).toContain(`job: rig v1 published (publication ${publication.publicationId})`);
  expect(publication.source).toMatchObject({ selector: { kind: 'rig', version: 1 }, package: { id: 'create-v1', revision: 'v1-g2' } });
  expect(paths.map(path => readFileSync(join(root, path)))).toEqual(before);
});

test('check refuses a retained rig g2 with a mismatched predecessor hash', () => {
  const { root, project } = generationSetup();
  const { supersedes } = retainRigPublicationGeneration(root, project, now);
  const generationFindings = () => checkProject(root, project, { now, readOnly: true }).refusals
    .filter(f => f.path === 'versions[v1].publication_generations')
    .map(({ code, path }) => ({ code, path }));
  expect(generationFindings()).toEqual([]);
  supersedes.sha256 = '0'.repeat(64);
  expect(generationFindings()).toEqual([{ code: 'PUBLICATION_GENERATION_INVALID', path: 'versions[v1].publication_generations' }]);
});

test('an uncommitted replacement intent is discarded against the previous version hash', async () => {
  const { root } = generationSetup();
  const host = await openCreateJob(root, { id: 'reviewer', role: 'owner' }, now);
  hosts.push(host);
  const record = JSON.parse(readFileSync(join(root, 'project.json'), 'utf8')) as JsonObject;
  const next = structuredClone(record);
  (next.versions as JsonObject[])[0].publication_generations = [{ generation: 2 }];
  const result = { path: 'review-live-v1-g2.json', selector: { kind: 'rig' as const, version: 1 } };
  const intent = enqueuePublication(root, readWriterBinding(root)!, result, Buffer.from(JSON.stringify(next)));
  expect(intent.previousVersionHash).toBe(publicationVersionHash(Buffer.from(JSON.stringify(record)), result)!);
  expect(pendingPublications(root, true)).toEqual([]);
  expect(readFileSync(join(jobPrivateRoot(root), 'discarded-intents.jsonl'), 'utf8')).toContain(intent.id);
  expect(JSON.parse(readFileSync(join(root, 'project.json'), 'utf8'))).toEqual(record);
});

test.each(['Retained source is above the producer limit', '', undefined])('Review publication message %p reaches the refusal and pending receipt', async message => {
  const { root, entry } = await bound();
  const before = readFileSync(join(root, 'project.json'));
  await expect(reconcileCreateJob(root, item => publishPending(item, undefined, undefined, async options => {
    const attached = await startJobHost(options);
    return { ...attached, ports: { ...attached.ports, handleJobApi: async () => Response.json({
      schema: entry.identity.apiSchema, ok: false,
      error: { code: 'JOB_SOURCE_UNRETAINABLE', message, detail: 'not an API field' },
    }) } };
  }))).rejects.toMatchObject({ code: 'JOB_PUBLISH_PENDING' });
  const failure = pendingPublications(root)[0]!.failure!;
  expect(failure.code).toBe('JOB_SOURCE_UNRETAINABLE');
  expect(failure.message).toContain('JOB_SOURCE_UNRETAINABLE');
  if (message) expect(failure.message).toContain(message);
  expect(failure.message).not.toContain('not an API field');
  expect(failure.message).not.toContain('undefined');
  expect(readFileSync(join(root, 'project.json'))).toEqual(before);
});

function scenePostSetup(references: 'empty' | 'painting' = 'painting', registered = false) {
  const { root, project } = registered ? generationSetup() : setup();
  const scenePath = 'evidence/scene/s1.json';
  const plates = ['background', 'foreground'].map(role => {
    const path = `${role}.png`;
    const bytes = Buffer.from(`synthetic ${role}`);
    writeFileSync(join(root, path), bytes);
    return { role, path, sha256: jobHash(bytes) };
  });
  mkdirSync(join(root, 'evidence/scene'), { recursive: true });
  mkdirSync(join(root, 'evidence/direction'), { recursive: true });
  const scene = Buffer.from(JSON.stringify({ schema: 'rig-create/scene@1', n: 1, plates }));
  writeFileSync(join(root, scenePath), scene);
  const entry = { n: 1, path: scenePath, sha256: jobHash(scene) };
  project.scenes = [entry];
  const direction = Buffer.from(JSON.stringify({ schema: 'rig-create/direction@2', scene: entry }));
  const directionPath = 'evidence/direction/v2.json';
  writeFileSync(join(root, directionPath), direction);
  (project.versions as JsonObject[]).push({ n: 2, kind: 'post', rig_version: 1, provenance: { direction: { path: directionPath, sha256: jobHash(direction) } } });
  if (references === 'empty') project.inputs = [];
  const save = () => writeFileSync(join(root, 'project.json'), JSON.stringify(project));
  save();
  const read = (path = 'review-live-v2.json') => readPublished({ root,
    record: { path: 'project.json', sha256: jobHash(readFileSync(join(root, 'project.json'))) },
    result: { path, selector: { kind: 'post', version: 2, rigVersion: 1 } } });
  return { root, project, plates, scenePath, directionPath, entry, save, read };
}

test('direction@2 publication seals the committed scene and every plate with its manifest', async () => {
  const f = scenePostSetup();
  const before = readFileSync(join(f.root, 'project.json'));
  const path = prepareLiveManifest(f.root, f.project, 2);
  const manifest = JSON.parse(readFileSync(join(f.root, path), 'utf8'));
  expect(manifest).toMatchObject({ scene: f.scenePath, direction: f.directionPath });
  const expected = { schema: 'rig-review/1', id: 'create-v2', revision: 'v2', title: 'post v2 (rig v1)',
    model: 'derived/review/v1/out/check/build/skeleton.model.json', direction: f.directionPath,
    references: [{ id: 'original-painting', label: 'Original painting', type: 'image', path: 'derived/review/v1/out/painting_in_rig.png', width: 8, height: 16 }],
    animations: [], checkpoints: [], authoring: [], scene: f.scenePath };
  expect(readFileSync(join(f.root, path))).toEqual(Buffer.from(`${JSON.stringify(expected, null, 2)}\n`));
  const context = await f.read();
  for (const file of [f.entry, ...f.plates]) expect(context.files).toContainEqual({ path: file.path, sha256: file.sha256 });
  expect(context.files).toContainEqual({ path, sha256: jobHash(readFileSync(join(f.root, path))) });
  const packageFiles = (((f.project.versions as JsonObject[])[0]!.review_package as JsonObject).files as JsonObject[])
    .map(file => ({ path: `derived/review/v1/${String(file.path)}`, sha256: String(file.sha256) }));
  expect(context.files).toEqual([...packageFiles, { path, sha256: jobHash(readFileSync(join(f.root, path))) },
    { path: f.directionPath, sha256: jobHash(readFileSync(join(f.root, f.directionPath))) }, ...f.plates.map(({ path, sha256 }) => ({ path, sha256 })), { path: f.entry.path, sha256: f.entry.sha256 }]);
  expect(readFileSync(join(f.root, 'project.json'))).toEqual(before);
});

test.each(['@1', 'scene-less'] as const)('%s post manifest and files remain byte-identical to the previous contract', async schema => {
  const f = scenePostSetup();
  const doc = { schema: schema === '@1' ? 'rig-create/direction@1' : 'legacy-direction' };
  const bytes = Buffer.from(JSON.stringify(doc));
  writeFileSync(join(f.root, f.directionPath), bytes);
  ((f.project.versions as JsonObject[])[1]!.provenance as JsonObject).direction = { path: f.directionPath, sha256: jobHash(bytes) };
  f.save();
  const path = prepareLiveManifest(f.root, f.project, 2);
  const expected = { schema: 'rig-review/1', id: 'create-v2', revision: 'v2', title: 'post v2 (rig v1)',
    model: 'derived/review/v1/out/check/build/skeleton.model.json', direction: f.directionPath,
    references: [{ id: 'original-painting', label: 'Original painting', type: 'image', path: 'derived/review/v1/out/painting_in_rig.png', width: 8, height: 16 }],
    animations: [], checkpoints: [], authoring: [] };
  expect(readFileSync(join(f.root, path))).toEqual(Buffer.from(`${JSON.stringify(expected, null, 2)}\n`));
  const context = await f.read();
  const packageFiles = (((f.project.versions as JsonObject[])[0]!.review_package as JsonObject).files as JsonObject[])
    .map(file => ({ path: `derived/review/v1/${String(file.path)}`, sha256: String(file.sha256) }));
  expect(context.files).toEqual([...packageFiles, { path, sha256: jobHash(readFileSync(join(f.root, path))) }, { path: f.directionPath, sha256: jobHash(bytes) }]);
});

for (const [defect, code] of [
  ['scene-missing', 'JOB_PUBLICATION_SCENE_MISSING'], ['scene-hash', 'JOB_PUBLICATION_SCENE_CHANGED'],
  ['plate-missing', 'JOB_PUBLICATION_PLATE_MISSING'], ['plate-hash', 'JOB_PUBLICATION_PLATE_CHANGED'],
  ['unregistered-scene', 'JOB_PUBLICATION_SCENE_CHANGED'], ['direction-scene-hash', 'JOB_PUBLICATION_SCENE_CHANGED'],
  ['reference-missing', 'JOB_PUBLICATION_SCENE_MISSING'],
] as const) {
  test(`${defect} refuses by ${code} before writing and during publication`, async () => {
    const f = scenePostSetup();
    prepareLiveManifest(f.root, f.project, 2);
    const manifest = readFileSync(join(f.root, 'review-live-v2.json'));
    rmSync(join(f.root, 'review-live-v2.json'));
    if (defect === 'scene-missing') rmSync(join(f.root, f.scenePath));
    if (defect === 'scene-hash') writeFileSync(join(f.root, f.scenePath), '{}');
    if (defect === 'plate-missing') rmSync(join(f.root, f.plates[1]!.path));
    if (defect === 'plate-hash') writeFileSync(join(f.root, f.plates[1]!.path), 'moved');
    if (defect === 'unregistered-scene') f.project.scenes = [];
    if (defect === 'direction-scene-hash' || defect === 'reference-missing') {
      const direction: JsonObject = { schema: 'rig-create/direction@2', ...(defect === 'reference-missing' ? {} : { scene: { ...f.entry, sha256: '0'.repeat(64) } }) };
      const bytes = Buffer.from(JSON.stringify(direction));
      writeFileSync(join(f.root, f.directionPath), bytes);
      ((f.project.versions as JsonObject[])[1]!.provenance as JsonObject).direction = { path: f.directionPath, sha256: jobHash(bytes) };
    }
    f.save();
    const before = readFileSync(join(f.root, 'project.json'));
    expect(() => prepareLiveManifest(f.root, f.project, 2)).toThrow(expect.objectContaining({ code }));
    expect(existsSync(join(f.root, 'review-live-v2.json'))).toBe(false);
    writeFileSync(join(f.root, 'review-live-v2.json'), manifest);
    await expect(f.read()).rejects.toMatchObject({ code });
    expect(readFileSync(join(f.root, 'project.json'))).toEqual(before);
    expect(readFileSync(join(f.root, 'review-live-v2.json'))).toEqual(manifest);
  });
}

function sceneGenerationSetup(references: 'empty' | 'painting' = 'painting') {
  const f = scenePostSetup(references, true);
  const previous = { schema: 'rig-review/1', id: 'create-v2', revision: 'v2', title: 'post v2 (rig v1)',
    model: 'derived/review/v1/out/check/build/skeleton.model.json', direction: f.directionPath,
    references: references === 'empty' ? [] : [
      { id: 'original-painting', label: 'Original painting', type: 'image', path: 'inputs/painting.png', width: 128, height: 128 },
    ],
    animations: [], checkpoints: [], authoring: [] };
  const current = { ...previous, revision: 'v2-g2', scene: f.scenePath };
  const { supersedes, manifest } = retainPublicationGeneration(f.root, f.project, 2, previous, current, now);
  return { ...f, current, supersedes, manifest };
}

test.each(['empty', 'painting'] as const)('a retained post g2 seals the scene and preserves %s references and g1 identity', async references => {
  const f = sceneGenerationSetup(references);
  const paths = ['project.json', f.supersedes.path, f.manifest.path];
  const before = paths.map(path => readFileSync(join(f.root, path)));
  expect(liveManifestPath(f.root, f.project, 2)).toBe(f.manifest.path);
  expect(liveManifestPath(f.root, f.project, 2, { id: 'create-v2', revision: 'v2' })).toBe(f.supersedes.path);
  expect(prepareLiveManifest(f.root, f.project, 2)).toBe(f.manifest.path);
  const context = await f.read(f.manifest.path);
  for (const file of [f.manifest, f.entry, ...f.plates]) {
    expect(context.files).toContainEqual({ path: file.path, sha256: file.sha256 });
  }
  expect(paths.map(path => readFileSync(join(f.root, path)))).toEqual(before);
  expect(checkProject(f.root, f.project, { now, readOnly: true }).refusals.map(f => f.code))
    .not.toContain('PUBLICATION_GENERATION_INVALID');
});

test.each(['references', 'model', 'direction', 'title', 'extra'] as const)('retained post g2 refuses an additional %s delta by name', key => {
  const f = sceneGenerationSetup();
  const changed = { ...f.current, [key]: key === 'references' ? [] : 'unexpected' };
  const bytes = Buffer.from(`${JSON.stringify(changed, null, 2)}\n`);
  writeFileSync(join(f.root, f.manifest.path), bytes);
  f.manifest.sha256 = jobHash(bytes);
  expect(() => liveManifestPath(f.root, f.project, 2)).toThrow(expect.objectContaining({ code: 'PUBLICATION_GENERATION_INVALID' }));
});

test('retained post g2 refuses truncated direction bytes with PUBLICATION_GENERATION_INVALID', () => {
  const f = sceneGenerationSetup();
  const paths = ['project.json', f.supersedes.path, f.manifest.path];
  const before = paths.map(path => readFileSync(join(f.root, path)));
  const truncated = Buffer.from('{"schema":');
  writeFileSync(join(f.root, f.directionPath), truncated);
  expect(() => liveManifestPath(f.root, f.project, 2)).toThrow(expect.objectContaining({ code: 'PUBLICATION_GENERATION_INVALID' }));
  const post = (f.project.versions as JsonObject[])[1]!;
  (post.provenance as JsonObject).direction = { path: f.directionPath, sha256: jobHash(truncated) };
  expect(() => liveManifestPath(f.root, f.project, 2)).toThrow(expect.objectContaining({ code: 'PUBLICATION_GENERATION_INVALID' }));
  expect(paths.map(path => readFileSync(join(f.root, path)))).toEqual(before);
});

test('#535 same-id registration replaces only an orphaned retained draft manifest', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'create-draft-orphan-')));
  roots.push(root);
  cpSync(join(import.meta.dir, '../templates/example-chain/checkpoints/1-parts-verdict'), root, { recursive: true });
  const project: JsonObject = JSON.parse(readFileSync(join(root, 'project.json'), 'utf8'));
  const path = prepareDraftManifest(root, project, 'chain');
  const oldManifest = readFileSync(join(root, path));
  const oldDraft = structuredClone((project.drafts as JsonObject[])[0]!);
  (project.drafts as JsonObject[])[0]!.at = '2026-11-15T00:00:00Z';
  writeFileSync(join(root, 'project.json'), JSON.stringify(project));
  prepareDraftManifest(root, project, 'chain');
  expect(readFileSync(join(root, path))).not.toEqual(oldManifest);
  const currentManifest = readFileSync(join(root, path));
  const changed = JSON.parse(currentManifest.toString());
  changed.title = 'tampered current manifest';
  writeFileSync(join(root, path), JSON.stringify(changed));
  expect(() => prepareDraftManifest(root, project, 'chain')).toThrow(expect.objectContaining({ code: 'JOB_PUBLICATION_INVALID' }));
  expect(readFileSync(join(root, path), 'utf8')).toBe(JSON.stringify(changed));

  // An older pending publication still owns the retained manifest, even after re-registration.
  (project.drafts as JsonObject[])[0] = oldDraft;
  writeFileSync(join(root, 'project.json'), JSON.stringify(project));
  const host = await openCreateJob(root, { id: 'synthetic-owner', role: 'owner' }, now);
  hosts.push(host);
  writeFileSync(join(root, path), oldManifest);
  enqueuePublication(root, readWriterBinding(root)!, { path, selector: { kind: 'draft', id: 'chain' } });
  (project.drafts as JsonObject[])[0]!.at = '2026-11-15T00:00:00Z';
  writeFileSync(join(root, 'project.json'), JSON.stringify(project));
  expect(() => prepareDraftManifest(root, project, 'chain')).toThrow(expect.objectContaining({ code: 'JOB_PUBLICATION_INVALID' }));
  expect(readFileSync(join(root, path))).toEqual(oldManifest);
});

test('#679 rig publication carries the build config\'s contour.bust spec and config hash, and Review retains it', async () => {
  const bust = { apex_r: [2, 6], apex_l: [6, 6], alpha: 0.25 };
  const config = { meshes: { rectangle: { contour: { bust } }, other: { contour: { regions: [] } } } };
  const { root, host, entry } = await bound({ config, mesh: true });
  const recordBytes = readFileSync(join(root, 'project.json'));
  const manifestBytes = readFileSync(join(root, entry.result.path));
  const context = await readPublished({ root, record: { path: 'project.json', sha256: entry.recordHash }, result: entry.result }) as unknown as JsonObject;
  const rows = context.chestLandmarks as JsonObject[];
  expect(rows).toEqual([{ slot: 'rectangle', skin: 'default', attachment: 'rectangle', basis: 'setup',
    source: { hash: jobHash(JSON.stringify(chestMesh)), frame: { width: 8, height: 16 },
      configHash: jobHash(readFileSync(join(root, 'derived/review/v1/config.json'))) }, bust }]);
  // Byte-equal to the config the build read; the omitted cleavage stays omitted.
  expect(JSON.stringify(rows[0]!.bust)).toBe(JSON.stringify(bust));
  expect(context.files).toContainEqual({ path: 'derived/review/v1/config.json', sha256: (rows[0]!.source as JsonObject).configHash });
  await reconcilePublication(root, entry, publishPending);
  // Review checks the spec, attachment hash and frame against its retained config and model before it publishes.
  expect((host.session.status().publication as unknown as JsonObject).chestLandmarks).toEqual(rows);
  expect(readFileSync(join(root, 'project.json'))).toEqual(recordBytes);
  expect(readFileSync(join(root, entry.result.path))).toEqual(manifestBytes);
});

test('#679 a rig without a bust spec carries no chest field, and a spec without a setup mesh refuses before publication', async () => {
  const { root: plain, project } = setup();
  const result = { path: prepareLiveManifest(plain, project, 1), selector: { kind: 'rig', version: 1 } as const };
  const read = (root: string) => readPublished({ root, record: { path: 'project.json', sha256: jobHash(readFileSync(join(root, 'project.json'))) }, result });
  expect('chestLandmarks' in await read(plain)).toBe(false);
  const { root: noBust } = setup({ config: { meshes: { rectangle: { contour: { regions: [] } } } }, mesh: true });
  prepareLiveManifest(noBust, project, 1);
  expect('chestLandmarks' in await read(noBust)).toBe(false);
  const { root: region } = setup({ config: { meshes: { rectangle: { contour: { bust: { apex_r: [2, 6], apex_l: [6, 6] } } } } } });
  prepareLiveManifest(region, project, 1);
  const before = readFileSync(join(region, 'project.json'));
  await expect(read(region)).rejects.toMatchObject({ code: 'JOB_PUBLICATION_INVALID' });
  expect(readFileSync(join(region, 'project.json'))).toEqual(before);
});

test.each([
  ['no-bust', '../templates/example-current', 'specs/rig/config.json', 'outputs/rig/run.json'],
  ['adopted', 'fixtures/adopted-animations', 'evidence/v1/registration/config-source.json', undefined],
] as const)('#1049 %s current rig config sealing is independent of chest landmarks', (_kind, fixture, configPath, runPath) => {
  const root = join(import.meta.dir, fixture);
  const bytes = readFileSync(join(root, 'project.json'));
  const project = JSON.parse(bytes.toString('utf8')) as JsonObject;
  expect(currentRigRun(root, project)?.path).toBe(runPath);
  expect(currentRigConfigBinding(root, project)?.path).toBe(runPath ? configPath : undefined);
  const inspection = inspectCurrentPublication(root, project, 'rig', jobHash(bytes));
  expect(inspection.chestLandmarks).toBeUndefined();
  expect(inspection.closureFiles.filter(file => file.path === configPath)).toEqual(runPath
    ? [{ path: configPath, sha256: jobHash(readFileSync(join(root, configPath))) }]
    : []);
});

test('#679 a draft publication carries no chest field, even when its config has a bust spec', () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'create-draft-chest-')));
  roots.push(root);
  cpSync(join(import.meta.dir, '../templates/example-chain/checkpoints/1-parts-verdict'), root, { recursive: true });
  const project = JSON.parse(readFileSync(join(root, 'project.json'), 'utf8')) as JsonObject;
  const before = draftPublishedContext(root, project, 'chain');
  const draftConfig = (project.drafts as JsonObject[])[0]!.config as JsonObject;
  const configPath = join(root, String(draftConfig.path));
  const config = JSON.parse(readFileSync(configPath, 'utf8')) as JsonObject;
  (config.meshes as JsonObject).torso = { contour: { bust: { apex_r: [56, 40], apex_l: [72, 40] } } };
  writeFileSync(configPath, JSON.stringify(config));
  draftConfig.sha256 = jobHash(readFileSync(configPath));
  const after = draftPublishedContext(root, project, 'chain');
  expect('chestLandmarks' in after).toBe(false);
  expect<unknown>({ ...after, files: after.files.map(file => file.path === draftConfig.path ? before.files.find(old => old.path === file.path)! : file) })
    .toEqual(before);
});

test('#743 retry of an unacknowledged pending draft publish uses the stored generation, sends a byte-identical request, and acknowledges once', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'create-743-draft-retry-')));
  roots.push(root);
  cpSync(join(import.meta.dir, '../templates/example-chain/checkpoints/1-parts-verdict'), root, { recursive: true });
  cpSync(join(import.meta.dir, '../templates/example-chain/evidence/diff-components.json'), join(root, 'evidence/diff-components.json'));
  structureSnapshotCommand([root, '--draft', 'chain', '--out', 'evidence/structure-chain.json']);
  advanceCommand(['rigging', root, '--parts-check', 'evidence/parts-check.json', '--parts', 'derived/drafts/chain/input'], now);
  diffClassesCommand([root, '--diff-report', 'evidence/diff-components.json', '--by', 'agent'], now);

  const host = await openCreateJob(root, { id: 'reviewer', role: 'owner' }, now);
  hosts.push(host);
  const project = JSON.parse(readFileSync(join(root, 'project.json'), 'utf8')) as JsonObject;
  const manifestRel = prepareDraftManifest(root, project, 'chain');
  const entry = enqueuePublication(root, readWriterBinding(root)!, { path: manifestRel, selector: { kind: 'draft', id: 'chain' } });

  const publishBodies: string[] = [];
  const startObserve = async (options: JobHostOptions): Promise<JobOwnerHost> => {
    const attached = await startJobHost(options);
    return {
      ...attached,
      ports: {
        ...attached.ports,
        handleJobApi: async request => {
          const cloned = await request.clone().json() as { verb?: string };
          if (cloned.verb === 'publish') publishBodies.push(await request.clone().text());
          return attached.ports.handleJobApi(request);
        },
      },
    };
  };

  await expect(reconcileCreateJob(root, async item => {
    await publishPending(item, undefined, undefined, startObserve);
    rmSync(join(jobPrivateRoot(root), 'acknowledged-publications'), { recursive: true, force: true });
    refuse('JOB_PUBLISH_PENDING', 'project.json: planted unacknowledged publish');
  })).rejects.toMatchObject({ code: 'JOB_PUBLISH_PENDING' });

  const pending = pendingPublications(root)[0]!;
  expect(pending.generation).toBe(0);
  const afterFirst = host.session.status();
  expect(afterFirst.publication?.generation).toBe(1);
  expect(afterFirst.pending).toEqual([]);
  expect(afterFirst.generation).toBe(1);
  expect(existsSync(join(jobPrivateRoot(root), 'acknowledged-publications'))).toBe(false);

  expect(await reconcileCreateJob(root, item => publishPending(item, undefined, undefined, startObserve))).toBe(1);
  expect(publishBodies).toHaveLength(2);
  expect(publishBodies[1]).toBe(publishBodies[0]);
  const parsed = JSON.parse(publishBodies[0]!) as { expectedGeneration: number; idempotencyKey: string; requestId: string };
  expect(parsed.expectedGeneration).toBe(0);
  expect(parsed.idempotencyKey).toBe(jobHash(JSON.stringify([entry.id, entry.recordHash, 0])));
  expect(parsed.requestId).toBe(parsed.idempotencyKey);

  const afterRetry = host.session.status();
  expect(afterRetry.publication?.publicationId).toBe(afterFirst.publication?.publicationId);
  expect(afterRetry.generation).toBe(afterFirst.generation);
  expect(afterRetry.pending).toEqual(afterFirst.pending);
  expect(pendingPublications(root)).toEqual([]);
  const ackDir = join(jobPrivateRoot(root), 'acknowledged-publications');
  expect(existsSync(ackDir)).toBe(true);
  expect(readAcknowledgedPublication(root, host.session.jobId, afterRetry.publication!.publicationId)).toMatchObject({
    publicationId: afterFirst.publication!.publicationId,
    generation: 1,
    requestId: parsed.requestId,
    subjects: [],
  });
});
function idleFramesSetup(): { root: string; project: JsonObject; framesPath: string; framesBytes: Buffer; idle: { path: string; sha256: string }; save: () => void } {
  const { root, project } = setup();
  const framesPath = 'outputs/v1/idle/frames.json';
  const framesBytes = readFileSync(join(import.meta.dir, 'fixtures/rig-registration/idle/frames.json'));
  mkdirSync(dirname(join(root, framesPath)), { recursive: true });
  writeFileSync(join(root, framesPath), framesBytes);
  const idle = { path: framesPath, sha256: jobHash(framesBytes) };
  ((project.versions as JsonObject[])[0] as JsonObject).registration = { idle };
  const save = () => writeFileSync(join(root, 'project.json'), JSON.stringify(project));
  save();
  return { root, project, framesPath, framesBytes, idle, save };
}

test('#734 rig publication with registration.idle writes frames and seals the file, and omits frames when absent or on post', async () => {
  const { root, project, framesPath, idle, save } = idleFramesSetup();
  const before = readFileSync(join(root, 'project.json'));
  const path = prepareLiveManifest(root, project, 1);
  const manifest = JSON.parse(readFileSync(join(root, path), 'utf8')) as JsonObject;
  expect(manifest.frames).toBe(framesPath);
  expect(readFileSync(join(root, 'project.json'))).toEqual(before);

  const context = await readPublished({
    root,
    record: { path: 'project.json', sha256: jobHash(before) },
    result: { path, selector: { kind: 'rig', version: 1 } },
  });
  expect(context.files).toContainEqual(idle);

  const host = await openCreateJob(root, { id: 'reviewer', role: 'owner' }, now);
  hosts.push(host);
  const entry = enqueuePublication(root, readWriterBinding(root)!, { path, selector: { kind: 'rig', version: 1 } });
  await reconcilePublication(root, entry, publishPending);
  expect(host.session.status().publication?.source.selector).toEqual({ kind: 'rig', version: 1 });

  // A rig version whose registration has no idle record writes no frames field.
  rmSync(join(root, path));
  ((project.versions as JsonObject[])[0] as JsonObject).registration = {};
  save();
  const noIdleRecord = readFileSync(join(root, 'project.json'));
  const noIdlePath = prepareLiveManifest(root, project, 1);
  const noIdleManifest = JSON.parse(readFileSync(join(root, noIdlePath), 'utf8')) as JsonObject;
  expect('frames' in noIdleManifest).toBe(false);
  const noIdleContext = await readPublished({
    root,
    record: { path: 'project.json', sha256: jobHash(noIdleRecord) },
    result: { path: noIdlePath, selector: { kind: 'rig', version: 1 } },
  });
  expect(noIdleContext.files.some(file => file.path === framesPath)).toBe(false);

  // A post version writes no frames field even when its parent rig has registration.idle.
  ((project.versions as JsonObject[])[0] as JsonObject).registration = { idle };
  (project.versions as JsonObject[]).push({ n: 2, kind: 'post', rig_version: 1 });
  save();
  const postPath = prepareLiveManifest(root, project, 2);
  const postManifest = JSON.parse(readFileSync(join(root, postPath), 'utf8')) as JsonObject;
  expect('frames' in postManifest).toBe(false);
});

test('#734 reopening an exact old rig publication with or without references stays byte-identical and refuses arbitrary edits', () => {
  const { root, project, framesPath } = idleFramesSetup();
  const path = prepareLiveManifest(root, project, 1);
  const withFramesBytes = readFileSync(join(root, path));
  expect(prepareLiveManifest(root, project, 1)).toBe(path);
  expect(readFileSync(join(root, path))).toEqual(withFramesBytes);

  // Reopening an exact pre-#734 manifest (with references, without frames) keeps its bytes.
  const oldWithRefs = JSON.parse(withFramesBytes.toString('utf8')) as JsonObject;
  delete oldWithRefs.frames;
  const oldWithRefsBytes = Buffer.from(`${JSON.stringify(oldWithRefs, null, 2)}\n`);
  writeFileSync(join(root, path), oldWithRefsBytes);
  expect(prepareLiveManifest(root, project, 1)).toBe(path);
  expect(readFileSync(join(root, path))).toEqual(oldWithRefsBytes);

  // Reopening an exact legacy manifest (without references and without frames) keeps its bytes.
  const oldLegacy = { ...oldWithRefs, references: [] };
  const oldLegacyBytes = Buffer.from(`${JSON.stringify(oldLegacy, null, 2)}\n`);
  writeFileSync(join(root, path), oldLegacyBytes);
  expect(prepareLiveManifest(root, project, 1)).toBe(path);
  expect(readFileSync(join(root, path))).toEqual(oldLegacyBytes);

  // Input-less new publication writes frames and reopens byte-identically.
  rmSync(join(root, path));
  const noInputsProject = { ...project, inputs: [] };
  expect(prepareLiveManifest(root, noInputsProject, 1)).toBe(path);
  const noInputsWithFrames = readFileSync(join(root, path));
  expect(JSON.parse(noInputsWithFrames.toString('utf8'))).toMatchObject({ frames: framesPath, references: [] });
  expect(prepareLiveManifest(root, noInputsProject, 1)).toBe(path);
  expect(readFileSync(join(root, path))).toEqual(noInputsWithFrames);

  // Arbitrary edits to frames are refused and leave existing manifest bytes intact.
  const tamperedManifest = Buffer.from(`${JSON.stringify({ ...oldWithRefs, frames: 'outputs/v1/idle/other.json' }, null, 2)}\n`);
  writeFileSync(join(root, path), tamperedManifest);
  expect(() => prepareLiveManifest(root, project, 1)).toThrow(expect.objectContaining({ code: 'JOB_PUBLICATION_INVALID' }));
  expect(readFileSync(join(root, path))).toEqual(tamperedManifest);
});

for (const defect of ['tampered-bytes', 'missing-file', 'malformed-binding'] as const) {
  test(`#734 ${defect} in registration.idle refuses by JOB_PUBLICATION_FRAMES_CHANGED before writing and during readPublished`, async () => {
    const { root, project, framesPath, save } = idleFramesSetup();
    const manifestPath = prepareLiveManifest(root, project, 1);
    const manifestBytes = readFileSync(join(root, manifestPath));
    rmSync(join(root, manifestPath));

    if (defect === 'tampered-bytes') writeFileSync(join(root, framesPath), '{"spec":"rigc-frames/1","sets":[]}\n');
    if (defect === 'missing-file') rmSync(join(root, framesPath));
    if (defect === 'malformed-binding') {
      ((project.versions as JsonObject[])[0] as JsonObject).registration = { idle: { path: framesPath, sha256: 'not-a-sha256' } };
      save();
    }
    const before = readFileSync(join(root, 'project.json'));
    expect(() => prepareLiveManifest(root, project, 1)).toThrow(expect.objectContaining({ code: 'JOB_PUBLICATION_FRAMES_CHANGED' }));
    expect(existsSync(join(root, manifestPath))).toBe(false);
    expect(readFileSync(join(root, 'project.json'))).toEqual(before);

    writeFileSync(join(root, manifestPath), manifestBytes);
    await expect(readPublished({
      root,
      record: { path: 'project.json', sha256: jobHash(before) },
      result: { path: manifestPath, selector: { kind: 'rig', version: 1 } },
    })).rejects.toMatchObject({ code: 'JOB_PUBLICATION_FRAMES_CHANGED' });
    expect(readFileSync(join(root, 'project.json'))).toEqual(before);
    expect(readFileSync(join(root, manifestPath))).toEqual(manifestBytes);
  });
}
