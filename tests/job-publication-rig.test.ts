import { expect, test } from 'bun:test';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { openCreateJob, publishPending } from '../src/job-host.ts';
import { enqueuePublication, jobHash, readWriterBinding, reconcilePublication } from '../src/job-outbox.ts';
import { inspectCurrentPublication, prepareLiveManifest, readPublished } from '../src/job-publication.ts';
import { currentRigConfigBinding, currentRigRun } from '../src/current.ts';
import type { JsonObject } from '../src/templates.ts';
import { registerCleanup, hosts, now, chestMesh, setup, bound } from './helpers/job-publication.ts';

registerCleanup();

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
