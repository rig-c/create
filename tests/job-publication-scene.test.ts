import { expect, test } from 'bun:test';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { jobHash } from '../src/job-outbox.ts';
import { liveManifestPath, prepareLiveManifest, readPublished } from '../src/job-publication.ts';
import { checkProject } from '../src/check.ts';
import type { JsonObject } from '../src/templates.ts';
import { retainPublicationGeneration } from './publication-generation-fixture.ts';
import { registerCleanup, now, setup, generationSetup } from './helpers/job-publication.ts';

registerCleanup();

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
