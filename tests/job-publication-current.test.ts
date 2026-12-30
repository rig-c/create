import { expect, test } from 'bun:test';
import { cpSync, mkdtempSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { EXAMPLE_NOW } from '../scripts/example-time.ts';
import { startJobHost, type JobHostOptions, type JobOwnerHost } from '@rig-c/review/job-host';
import { openCreateJob, openCurrentPublication, publishPending, reconcileCreateJob } from '../src/job-host.ts';
import { acquireJobLock, enqueuePublication, failPublication, jobHash, jobPrivateRoot, pendingPublications, readAcknowledgedPublication, readWriterBinding, retireRefusedPublications } from '../src/job-outbox.ts';
import { jobRuntimeExecArgv } from '../src/job-writer.ts';
import { CURRENT_LIVE_MANIFEST } from '../src/job-publication.ts';
import { checkProject } from '../src/check.ts';
import { registerCleanup, roots, hosts } from './helpers/job-publication.ts';

registerCleanup();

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
