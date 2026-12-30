import { checkExampleParts } from '../scripts/generate-example-parts.ts';
import { seedRetainedDraft } from './numbered-seed.ts';
import { expect, test } from 'bun:test';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { JOB_API_SCHEMA, JOB_API_V3_SCHEMA, startJobHost, type JobHostOptions, type JobOwnerHost } from '@rig-c/review/job-host';
import { openCreateJob, publishPending, reconcileCreateJob } from '../src/job-host.ts';
import { enqueuePublication, jobHash, jobPrivateRoot, pendingPublications, readAcknowledgedPublication, readWriterBinding, reconcilePublication } from '../src/job-outbox.ts';
import { jobRuntimeExecArgv } from '../src/job-writer.ts';
import { draftPublicationContext, draftPublishedContext, prepareDraftManifest, readPublished } from '../src/job-publication.ts';
import { structureSnapshotCommand } from '../src/structure-snapshot.ts';
import { diffClassesCommand } from '../src/diff-classes.ts';
import { advanceCommand } from '../src/progress-writers.ts';
import { refuse } from '../src/refusal.ts';
import type { JsonObject } from '../src/templates.ts';
import { parsePassedTestNames, SOURCE_ONLY_TESTS, validateSourceOnlyList, type SourceOnlyTestEntry } from './source-only.ts';
import { registerCleanup, roots, hosts, now, mockedOwnerHost } from './helpers/job-publication.ts';

registerCleanup();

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
