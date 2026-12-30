import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { startJobHost } from '@rig-c/review/job-host';
import { openCreateJob, openDraftPublication, publishPending, reconcileCreateJob } from '../src/job-host.ts';
import { enqueuePublication, jobHash, jobPrivateRoot, pendingPublications, publicationVersionHash, readWriterBinding } from '../src/job-outbox.ts';
import { liveManifestPath, prepareLiveManifest, readPublished } from '../src/job-publication.ts';
import { checkProject } from '../src/check.ts';
import type { JsonObject } from '../src/templates.ts';
import { retainRigPublicationGeneration } from './publication-generation-fixture.ts';
import { registerCleanup, hosts, now, bound, generationSetup } from './helpers/job-publication.ts';

registerCleanup();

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
