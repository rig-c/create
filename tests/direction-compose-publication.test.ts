import { afterEach, expect, test } from 'bun:test';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { directionHash, objects, readDirection } from '../src/direction.ts';
import { composeInventory } from '../src/direction-compose.ts';
import { prepareLiveManifest, readPublished, REVIEW_REFUSED_JOB_PATH } from '../src/job-publication.ts';
import { composeRunFixture } from './direction-compose-fixture.ts';
import { checkDirections, directionCommand, testClock } from './clock.ts';
import { seedRetainedDirectionPost } from './numbered-seed.ts';
import { roots, cleanup, fixture, rejected, saveRun } from './direction-compose-test-fixture.ts';

afterEach(cleanup);

test('direction@3 publishes the compose model, atlas and pages without the character package', async () => {
  const { jobPath } = await import('../node_modules/@rig-c/review/src/job-api.ts');
  const f = fixture();
  f.put('compose-out/check/extremes/a:idle/extremes.json', { extremes: [] });
  expect(f.publish().exit).toBe(0);
  const recordBefore = readFileSync(join(f.dir, 'project.json'));
  const p = f.load();
  const docBefore = readDirection(f.dir, p, 2);
  const inventoryBefore = structuredClone(composeInventory(p, docBefore));
  expect(inventoryBefore.map(row => row.path)).toEqual([
    'outputs/v2/compose/check/build/page.png',
    'outputs/v2/compose/check/build/skeleton.atlas',
    'outputs/v2/compose/check/build/skeleton.model.json',
    'outputs/v2/compose/check/check.json',
    'outputs/v2/compose/check/extremes/a:idle/extremes.json',
    'outputs/v2/compose/compose-run.json',
    'outputs/v2/compose/scene.json',
  ]);
  expect(() => jobPath('outputs/v2/compose/check/extremes/a:idle/extremes.json')).toThrow();
  const path = prepareLiveManifest(f.dir, p, 2);
  const manifest = JSON.parse(readFileSync(join(f.dir, path), 'utf8'));
  expect(manifest.model).toBe('outputs/v2/compose/check/build/skeleton.model.json');
  expect(manifest.scene).toBeUndefined();
  const pub = await readPublished({
    root: f.dir,
    record: { path: 'project.json', sha256: directionHash(readFileSync(join(f.dir, 'project.json'))) },
    result: { path, selector: { kind: 'post', version: 2, rigVersion: 1 } },
  });
  expect(pub.files).toEqual([
    { path: 'outputs/v2/compose/check/build/page.png', sha256: directionHash(readFileSync(join(f.dir, 'outputs/v2/compose/check/build/page.png'))) },
    { path: 'outputs/v2/compose/check/build/skeleton.atlas', sha256: directionHash(readFileSync(join(f.dir, 'outputs/v2/compose/check/build/skeleton.atlas'))) },
    { path: 'outputs/v2/compose/check/build/skeleton.model.json', sha256: directionHash(readFileSync(join(f.dir, 'outputs/v2/compose/check/build/skeleton.model.json'))) },
    { path: 'evidence/direction/v2.json', sha256: directionHash(readFileSync(join(f.dir, 'evidence/direction/v2.json'))) },
    { path: 'review-live-v2.json', sha256: directionHash(readFileSync(join(f.dir, 'review-live-v2.json'))) },
  ]);
  for (const file of pub.files) {
    expect(REVIEW_REFUSED_JOB_PATH.test(file.path)).toBe(false);
    expect(jobPath(file.path)).toBe(file.path);
  }
  expect(pub.files.some(file => file.path.startsWith('derived/review/'))).toBe(false);
  expect(pub.parts).toBeNull();
  expect(pub.partIds).toEqual([]);
  expect(readFileSync(join(f.dir, 'project.json'))).toEqual(recordBefore);
  const pAfter = f.load();
  expect(composeInventory(pAfter, readDirection(f.dir, pAfter, 2))).toEqual(inventoryBefore);
});

test('direction@3 writes and checks a composed idle with empty scene tracks', () => {
  const f = fixture(undefined, true);
  expect(f.publish().exit).toBe(0);
  expect(directionCommand(['check', '2', f.dir, '--json']).exit).toBe(0);
  const ctx = { dir: f.dir, project: f.load(), refusals: [], warnings: [] };
  checkDirections(ctx);
  expect(ctx.refusals).toEqual([]);
  expect(ctx.warnings).toEqual([]);
});

test('DIRECTION_COMPOSE_CHOICE_MISMATCH refuses a scene without animations for an empty-track citation', () => {
  const f = fixture(undefined, true);
  delete f.scene.animations;
  f.put('compose.scene.json', f.scene);
  f.run = composeRunFixture(f.dir, f.load(), 1, f.scene);
  saveRun(f);
  f.publish();
  expect(() => readDirection(f.dir, f.load(), 2, true)).toThrow(expect.objectContaining({
    code: 'DIRECTION_COMPOSE_CHOICE_MISMATCH',
    message: expect.stringContaining('"animations": {"idle": {"duration": 4, "tracks": []}}'),
  }));
});

test.each([
  { citation: 'empty', emptyTracks: true },
  { citation: 'nonempty', emptyTracks: false },
])('DIRECTION_COMPOSE_CHOICE_MISMATCH refuses a track present on only one side with a $citation citation', ({ emptyTracks }) => {
  const f = fixture(undefined, emptyTracks);
  const tracks = emptyTracks
    ? [{ bone: 'back', property: 'translate', keys: [{ t: 0, v: [0, 0] }, { t: 4, v: [0, 0] }] }]
    : [];
  f.scene.animations = { idle: { duration: 4, tracks } };
  f.put('compose.scene.json', f.scene);
  f.run = composeRunFixture(f.dir, f.load(), 1, f.scene);
  saveRun(f);
  rejected(f, 'DIRECTION_COMPOSE_CHOICE_MISMATCH');
});

test('DIRECTION_COMPOSE_DURATION refuses a mismatched scene idle duration with empty tracks', () => {
  const f = fixture(undefined, true);
  f.scene.animations = { idle: { duration: 5, tracks: [] } };
  f.put('compose.scene.json', f.scene);
  f.run = composeRunFixture(f.dir, f.load(), 1, f.scene);
  saveRun(f);
  rejected(f, 'DIRECTION_COMPOSE_DURATION');
});

test('JOB_PUBLICATION_INVALID refuses a declared build file whose name contains : before anything is written', async () => {
  const f = fixture();
  f.put('compose-out/check/build/a:idle.png', 'synthetic bad build file');
  expect(f.publish().exit).toBe(0);
  const before = readFileSync(join(f.dir, 'project.json'));
  const p = f.load();
  let failure: unknown;
  try {
    prepareLiveManifest(f.dir, p, 2);
  } catch (error) {
    failure = error;
  }
  expect(failure).toMatchObject({ code: 'JOB_PUBLICATION_INVALID' });
  expect((failure as Error).message).toContain('outputs/v2/compose/check/build/a:idle.png');
  expect((failure as Error).message).toContain('[\\:%?#]');
  expect(existsSync(join(f.dir, 'review-live-v2.json'))).toBe(false);
  expect(readFileSync(join(f.dir, 'project.json'))).toEqual(before);
  await expect(
    readPublished({
      root: f.dir,
      record: { path: 'project.json', sha256: directionHash(before) },
      result: { path: 'review-live-v2.json', selector: { kind: 'post', version: 2, rigVersion: 1 } },
    }),
  ).rejects.toMatchObject({
    code: 'JOB_PUBLICATION_INVALID',
    message: expect.stringContaining('outputs/v2/compose/check/build/a:idle.png'),
  });
  const { clockedCli } = await import('./helpers.ts');
  const { jobHostStateRoot, jobPrivateRoot, readWriterBinding } = await import('../src/job-outbox.ts');
  const open = Bun.spawnSync([process.execPath, ...clockedCli(), 'job', 'open', f.dir,
    '--rig', '2', '--reviewer', 'reviewer', '--role', 'owner'], { cwd: f.dir, stdout: 'pipe', stderr: 'pipe', timeout: 10_000 });
  expect(open.exitCode).toBe(1);
  expect(open.stdout.toString()).toBe('');
  expect(open.stderr.toString()).toContain('JOB_PUBLICATION_INVALID:');
  expect(open.stderr.toString()).toContain('outputs/v2/compose/check/build/a:idle.png');
  expect(readWriterBinding(f.dir)).toBeNull();
  expect(existsSync(jobHostStateRoot(f.dir))).toBe(false);
  expect(existsSync(jobPrivateRoot(f.dir))).toBe(false);
  expect(existsSync(join(f.dir, 'review-live-v2.json'))).toBe(false);
  expect(readFileSync(join(f.dir, 'project.json'))).toEqual(before);
});

test('explicit rig and uncomposed post preflight still require the parent review package', async () => {
  const { assertRequestedRig } = await import('../src/job-host.ts');
  const { sceneFixture } = await import('./scene-fixture.ts');
  const { DIRECTION_SCENE_SPEC } = await import('../src/direction.ts');
  const { currentScene, sceneReference } = await import('../src/scene.ts');
  const f = sceneFixture();
  roots.push(f.dir);
  expect(f.writeScene().exit).toBe(0);
  const doc = { ...f.doc, schema: DIRECTION_SCENE_SPEC,
    rig: { version: 1, model: f.modelBinding }, scene: sceneReference(currentScene(f.load())!) };
  f.write('evidence/input.json', JSON.stringify(doc));
  expect(seedRetainedDirectionPost(['write', '2', f.dir, '--file', 'evidence/input.json', '--rig', '1'], testClock.now()).exit).toBe(0);
  const project = f.load();
  delete objects(project.versions).find(version => version.n === 1)!.review_package;
  f.save(project);
  for (const version of ['1', '2']) {
    expect(() => assertRequestedRig(f.dir, version)).toThrow(expect.objectContaining({
      code: 'JOB_PUBLICATION_INVALID',
      message: expect.stringContaining('versions[v1].review_package: retained package identity is missing'),
    }));
  }
});

test('direction@3 publishes through the pinned Review inspection and live job host', async () => {
  const { loadReview } = await import('../node_modules/@rig-c/review/src/manifest.ts');
  const { openCreateJob, openDraftPublication } = await import('../src/job-host.ts');
  const { jobHash, jobHostStateRoot, jobPrivateRoot, pendingPublications } = await import('../src/job-outbox.ts');
  const f = fixture();
  f.put('compose-out/check/extremes/a:idle/extremes.json', { extremes: [] });
  let host: Awaited<ReturnType<typeof openCreateJob>> | undefined;
  try {
    host = await openCreateJob(f.dir, { id: 'reviewer', role: 'owner' }, testClock.now());
    f.put('evidence/compose-direction.json', f.doc);
    const seeded = seedRetainedDirectionPost(['write', '2', f.dir, '--file', 'evidence/compose-direction.json', '--rig', '1', '--compose-out', 'compose-out', '--compose-scene', 'compose.scene.json'], testClock.now());
    expect(seeded.exit).toBe(0);
    expect(seeded.stdout).toContain('direction: v2 committed without publishing');
    const recordPath = join(f.dir, 'project.json');
    const committed = readFileSync(recordPath);
    expect(objects(f.load().versions).at(-1)).toMatchObject({ n: 2, kind: 'post', rig_version: 1 });
    expect(host.session.status()).toMatchObject({ generation: 0, publication: null, pending: [] });
    expect(pendingPublications(f.dir)).toEqual([]);
    const manifest = join(f.dir, 'review-live-v2.json');
    expect(existsSync(manifest)).toBe(false);

    const lines = await openDraftPublication(f.dir, host, testClock.now(), undefined, '2');
    const status = host.session.status();
    expect(status).toMatchObject({ generation: 1, pending: [] });
    expect(status.publication).not.toBeNull();
    const publication = status.publication!;
    expect(lines).toEqual([`job: post v2 published (publication ${publication.publicationId})`]);
    const pkg = await loadReview(manifest);
    expect(pkg.scene).toBeUndefined();
    expect(pkg.direction).toEqual({
      file: { path: 'evidence/direction/v2.json', sha256: jobHash(readFileSync(join(f.dir, 'evidence/direction/v2.json'))) },
      model: { path: 'outputs/v2/compose/check/build/skeleton.model.json', sha256: jobHash(readFileSync(join(f.dir, 'outputs/v2/compose/check/build/skeleton.model.json'))) },
      rigVersion: 1, composed: true, camera: { space: 'rig-world-y-up', keys: [] }, take: { duration: 4, loop: true }, timing: [],
    });
    expect(publication.source.projectHash).toBe(jobHash(committed));
    expect(publication.source.selector).toEqual({ kind: 'post', version: 2, rigVersion: 1 });
    expect(publication.source.model).toEqual(pkg.direction?.model);
    expect(publication.source.direction).toEqual(pkg.direction?.file);
    expect(publication.visual).toEqual({ status: 'available' });
    expect(readFileSync(recordPath)).toEqual(committed);
    expect(pendingPublications(f.dir)).toEqual([]);
  } finally {
    host?.stop();
    rmSync(jobPrivateRoot(f.dir), { recursive: true, force: true });
    rmSync(jobHostStateRoot(f.dir), { recursive: true, force: true });
  }
});
