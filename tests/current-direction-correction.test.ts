import { afterEach, expect, test } from 'bun:test';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { generateCurrentDirectionCorrectionFixture } from '../scripts/generate-current-direction-correction-fixture.ts';
import { currentDirectionIdentity } from '../src/corrections.ts';
import { CURRENT_DIRECTION_PATH, DIRECTION_TIMING_DERIVED_SINCE } from '../src/current-direction.ts';
import { outputSetHash, sha256, treeFiles } from '../src/current.ts';
import { DIRECTION_CORRECTION_SPEC, objects } from '../src/direction.ts';
import { inspectCurrentPublication, prepareCurrentManifest } from '../src/job-publication.ts';
import type { JsonObject } from '../src/templates.ts';
import { checkProject, testClock } from './clock.ts';
import { checkCameraChoiceCutoff, checkCameraOptions } from './current-direction-correction-camera.ts';
import { cloneFixture, findings, FIXTURE_ROOT, refusesByteIdentical, stageCameraReport } from './current-direction-correction-fixture.ts';
import { checkAdoptedDirection, checkCorrectionLifecycle } from './current-direction-correction-lifecycle.ts';
import { checkInvalidCorrectionInputs, checkMigrationFeedback, checkNumberedSelectors, checkTamperedCorrections } from './current-direction-correction-refusals.ts';
import { tempDir } from './helpers.ts';

afterEach(() => testClock.reset());

test('camera options bind distinct retained scene files and can include an unkeyed choice', checkCameraOptions);

test('scene and direction writes date the missing keyed camera choice', checkCameraChoiceCutoff);

test.each([
  { binding: 'matching', modelMatches: true },
  { binding: 'mismatched', modelMatches: false },
])('current direction records and publishes a camera report with a $binding model hash', ({ modelMatches }) => {
  const { f, record, bindings } = stageCameraReport({ modelMatches });
  if (!modelMatches) {
    refusesByteIdentical(f.dir, 'DIRECTION_COMPOSE_CAMERA_MODEL', 1, record);
    return;
  }

  expect(record().exit).toBe(0);
  const project = f.load();
  const checked = checkProject(f.dir, project);
  expect(checked.warnings.map(finding => finding.code)).toContain('SCENE_CAMERA_CHOICE_MISSING');
  expect(checked.refusals.map(finding => finding.code)).not.toContain('SCENE_CAMERA_CHOICE_MISSING');
  expect(((project.current as JsonObject).direction as JsonObject).files).toEqual(expect.arrayContaining(Object.values(bindings).map(binding => expect.objectContaining(binding))));
  const publication = inspectCurrentPublication(f.dir, project, 'direction', sha256(readFileSync(join(f.dir, 'project.json'))));
  expect(publication.closureFiles).toEqual(expect.arrayContaining(Object.values(bindings)));
  const written = prepareCurrentManifest(f.dir, project, 'direction', sha256(readFileSync(join(f.dir, 'project.json'))));
  expect(written.closurePaths).toContain(bindings.report.path);
  const manifestBytes = readFileSync(join(f.dir, written.path));
  expect(manifestBytes.equals(publication.manifestBytes)).toBe(true);
  const manifest = JSON.parse(manifestBytes.toString()) as JsonObject;
  expect(manifest.model).toBe(bindings.model.path);
  expect(manifest.sceneReport).toEqual({
    path: bindings.report.path, sha256: sha256(readFileSync(join(f.dir, bindings.report.path))),
  });
  const fields = Object.keys(manifest);
  expect(fields[fields.indexOf('model') + 1]).toBe('sceneReport');
});

test.each([
  { variant: '/1', baseline: 'd2b38aa9fe6f24c1fbcfe775ef3810df614dc42a67d87ced04aaf613ae1eb1a5' },
  { variant: '/2 without an idle track', baseline: 'ac1e2778a7ba9cc9a75395833a06b68d052f9b264d931cf32846718fa7d2b70f' },
])('current direction manifest keeps its existing bytes for $variant', ({ variant, baseline }) => {
  const f = (() => {
    if (variant === '/1') return cloneFixture();
    const camera = stageCameraReport({ track: 'alternate' });
    expect(camera.record().exit).toBe(0);
    return camera.f;
  })();
  const publication = inspectCurrentPublication(f.dir, f.load(), 'direction', sha256(readFileSync(join(f.dir, 'project.json'))));
  expect(JSON.parse(publication.manifestBytes.toString())).not.toHaveProperty('sceneReport');
  expect(sha256(publication.manifestBytes)).toBe(baseline);
});

test.each([
  { field: 'duration', duration: 3.999999, loop: true },
  { field: 'loop', duration: 4, loop: false },
])('current direction publication refuses an idle camera track with mismatched authored $field', ({ field, duration, loop }) => {
  const { f, record } = stageCameraReport({ duration, loop });
  expect(record().exit).toBe(0);
  refusesByteIdentical(f.dir, 'DIRECTION_TAKE_MISMATCH', 1, () =>
    prepareCurrentManifest(f.dir, f.load(), 'direction', sha256(readFileSync(join(f.dir, 'project.json')))));
  expect(() => inspectCurrentPublication(f.dir, f.load(), 'direction', sha256(readFileSync(join(f.dir, 'project.json')))))
    .toThrow(expect.objectContaining({ message: expect.stringContaining(`camera.tracks.idle.${field}`) }));
});

test('current direction publication refuses a changed scene report seal and a sealed report for a different model', () => {
  const { f, record, bindings } = stageCameraReport();
  expect(record().exit).toBe(0);
  const path = join(f.dir, bindings.report.path);
  const report = readFileSync(path, 'utf8');
  const publish = () => prepareCurrentManifest(f.dir, f.load(), 'direction', sha256(readFileSync(join(f.dir, 'project.json'))));
  writeFileSync(path, report.slice(0, -1) + ' ');
  refusesByteIdentical(f.dir, 'JOB_PUBLICATION_INVALID', 1, publish);

  // Seal the new bytes to isolate the report-to-model binding from the report's file seal.
  writeFileSync(path, report.replace(bindings.model.sha256, '0'.repeat(64)));
  const project = f.load();
  const direction = (project.current as JsonObject).direction as JsonObject;
  const files = treeFiles(f.dir, 'outputs/direction');
  direction.files = files;
  direction.files_sha256 = outputSetHash(files);
  f.save(project);
  refusesByteIdentical(f.dir, 'DIRECTION_COMPOSE_CAMERA_MODEL', 1, publish);
});

test('current-direction correction fixture reproduces byte-for-byte through writers and passes check', () => {
  const generated = generateCurrentDirectionCorrectionFixture(join(tempDir(), 'fresh'));
  for (const [path, bytes] of Object.entries(generated)) {
    const committed = join(FIXTURE_ROOT, path);
    expect(existsSync(committed)).toBe(true);
    expect(readFileSync(committed).equals(bytes)).toBe(true);
  }
  const f = cloneFixture();
  const project = f.load();
  const record = (project.corrections as JsonObject[])[0]!;
  expect(record.schema).toBe(DIRECTION_CORRECTION_SPEC);
  expect(record.on).toMatchObject({
    kind: 'current.direction',
    direction: { path: CURRENT_DIRECTION_PATH },
  });
  expect(record.outcome).toEqual(currentDirectionIdentity(project));
  expect((record.on as JsonObject).record_sha256).not.toBe((record.outcome as JsonObject).record_sha256);
  expect(((record.on as JsonObject).direction as JsonObject).sha256).not.toBe(((record.outcome as JsonObject).direction as JsonObject).sha256);
  expect(findings(f.dir)).toEqual({ dir: f.dir, project, refusals: [], warnings: [] });
});

test('recording without --version binds current.direction, gates direction-review signoff, and resolves after current.direction changes', checkCorrectionLifecycle);

test('current direction without numbered verdicts refuses migration feedback', checkMigrationFeedback);

test('missing, malformed or spec-unbound current.direction and invalid flag combinations refuse byte-identically', checkInvalidCorrectionInputs);

test('check refuses tampered on or outcome hashes and schema downgrades on current.direction records', checkTamperedCorrections);

test('numbered correction selectors refuse byte-identically while stored numbered corrections still read', checkNumberedSelectors);

test('adopted current.direction binds its legacy direction document and resolves against canonical current.direction', checkAdoptedDirection);

test('#1260 check WARNs an earlier recorded direction with a non-derived timing citation and refuses from DIRECTION_TIMING_DERIVED_SINCE', () => {
  const f = cloneFixture();
  const spec = JSON.parse(readFileSync(join(f.dir, CURRENT_DIRECTION_PATH), 'utf8')) as JsonObject;
  spec.citations = {
    ...(spec.citations as JsonObject),
    timing: { derived_from: 'composition', seconds: 4, loop: true },
  };
  const specBytes = `${JSON.stringify(spec, null, 2)}\n`;
  writeFileSync(join(f.dir, CURRENT_DIRECTION_PATH), specBytes);
  const specSha = sha256(specBytes);

  const project = f.load();
  const direction = (project.current as JsonObject).direction as JsonObject;
  direction.built_from = objects(direction.built_from).map(entry =>
    entry.path === CURRENT_DIRECTION_PATH ? { path: CURRENT_DIRECTION_PATH, sha256: specSha } : entry);

  direction.at = new Date(Date.parse(DIRECTION_TIMING_DERIVED_SINCE) - 1000).toISOString();
  const earlier = checkProject(f.dir, project);
  expect(earlier.warnings).toContainEqual(expect.objectContaining({
    code: 'DIRECTION_TIMING_NOT_DERIVED',
    path: 'direction.citations.timing',
    message: expect.stringContaining('post_timing'),
  }));
  expect(earlier.refusals.map(finding => finding.code)).not.toContain('DIRECTION_TIMING_NOT_DERIVED');

  direction.at = DIRECTION_TIMING_DERIVED_SINCE;
  const fromCutoff = checkProject(f.dir, project);
  expect(fromCutoff.refusals).toContainEqual(expect.objectContaining({
    code: 'DIRECTION_TIMING_NOT_DERIVED',
    path: 'direction.citations.timing',
    message: expect.stringContaining('post_timing'),
  }));
  expect(fromCutoff.warnings.map(finding => finding.code)).not.toContain('DIRECTION_TIMING_NOT_DERIVED');
});

test('#1293 check refuses a non-stale invalid derived citation by code and points at rig-create next', () => {
  expect(DIRECTION_TIMING_DERIVED_SINCE).toBe('2026-11-30T05:00:00Z');
  const f = cloneFixture();
  const spec = JSON.parse(readFileSync(join(f.dir, CURRENT_DIRECTION_PATH), 'utf8')) as JsonObject;
  spec.citations = {
    ...(spec.citations as JsonObject),
    timing: { derived_from: 'composition', seconds: 4, loop: true },
  };
  const specBytes = `${JSON.stringify(spec, null, 2)}\n`;
  writeFileSync(join(f.dir, CURRENT_DIRECTION_PATH), specBytes);
  const specSha = sha256(specBytes);

  const project = f.load();
  const direction = (project.current as JsonObject).direction as JsonObject;
  direction.built_from = objects(direction.built_from).map(entry =>
    entry.path === CURRENT_DIRECTION_PATH ? { path: CURRENT_DIRECTION_PATH, sha256: specSha } : entry);
  direction.at = DIRECTION_TIMING_DERIVED_SINCE;

  const report = checkProject(f.dir, project);
  expect(report.warnings.filter(finding => finding.code === 'OUTPUT_STALE')).toEqual([]);
  const refusal = report.refusals.find(finding => finding.code === 'DIRECTION_TIMING_NOT_DERIVED');
  expect(refusal).toBeDefined();
  expect(refusal?.path).toBe('direction.citations.timing');
  expect(refusal?.message).toContain('rig-create next');
  expect(refusal?.message).not.toContain('direction write');
});
