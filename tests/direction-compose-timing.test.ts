import { afterEach, expect, test } from 'bun:test';
import { appendFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Finding } from '../src/check.ts';
import { directionHash, directionPostIdentity, objects, readDirection } from '../src/direction.ts';
import { composeInventory } from '../src/direction-compose.ts';
import { prepareLiveManifest, readPublished } from '../src/job-publication.ts';
import { composeRunFixture } from './direction-compose-fixture.ts';
import { checkDirections, directionCommand } from './clock.ts';
import type { JsonObject } from '../src/templates.ts';
import { cleanup, fixture, rejected } from './direction-compose-test-fixture.ts';

afterEach(cleanup);

test('direction@3 freezes a two-plate idle, fills the rig seal and checks without scene write', () => {
  const f = fixture(); expect(f.publish().exit).toBe(0);
  const p = f.load(); const doc = readDirection(f.dir, p, 2, true);
  expect((doc.rig as JsonObject).acceptance).toBeDefined();
  expect(doc.camera).toBeUndefined(); expect(doc.timing).toBeUndefined(); expect(doc.scene).toBeUndefined(); expect(p.scenes).toBeUndefined();
  expect(directionPostIdentity(f.dir, p, 2).model).toEqual(doc.model);
  expect(directionCommand(['check', '2', f.dir, '--json']).exit).toBe(0);
  const ctx = { dir: f.dir, project: p, refusals: [], warnings: [] }; checkDirections(ctx);
  expect(ctx.refusals).toEqual([]); expect(ctx.warnings).toEqual([]);
  expect(readFileSync(join(f.dir, 'outputs/v2/compose/check/build/skeleton.atlas'), 'utf8')).toBe('synthetic atlas');
});

test('direction@3 binds a tiled wind take to a shorter owner timing and track period', () => {
  const f = fixture(undefined, false, true);
  expect(f.publish().exit).toBe(0);
  expect(readDirection(f.dir, f.load(), 2, true).take).toEqual({ duration: 12, loop: true });
});

test('DIRECTION_COMPOSE_DURATION names the mismatched tiled source period and the current re-ask and record commands', () => {
  const f = fixture(undefined, false, true);
  objects(f.report.characters)[0]!.idle_duration = 5;
  f.put('compose-out/scene.json', f.report);
  expect(() => {
    f.publish();
    return readDirection(f.dir, f.load(), 2, true);
  }).toThrow(expect.objectContaining({
    code: 'DIRECTION_COMPOSE_DURATION',
    message: expect.stringMatching(/post_timing.seconds=4.*report.characters\[0\]\.idle_duration=5.*rig-create interview-options post_timing.*rig-create interview-answer post_timing.*--sha256 <sha256 printed by interview-options for this set>.*--owner-chat.*direction write --file <retained direction intent JSON with the corrected take and citations>.*rig-create record direction --from <compose-output> --direction specs\/direction\/direction.json/),
  }));
});

test.each(['with_idle', 'idle_repeats', 'repeats'])('DIRECTION_COMPOSE_CHOICE_MISMATCH names a mismatched report field %s', field => {
  const f = fixture(undefined, false, true);
  const row = field === 'repeats' ? f.report : objects(f.report.characters)[0]!;
  delete row[field];
  f.put('compose-out/scene.json', f.report);
  expect(() => {
    f.publish();
    return readDirection(f.dir, f.load(), 2, true);
  }).toThrow(expect.objectContaining({
    code: 'DIRECTION_COMPOSE_CHOICE_MISMATCH',
    message: expect.stringContaining(field),
  }));
});

test.each([
  { binding: 'matching', modelMatches: true },
  { binding: 'mismatched', modelMatches: false },
])('direction@3 validates and publishes a camera report with a $binding model hash', async ({ modelMatches }) => {
  const f = fixture();
  const backdrop = f.value.plates[0]!.name;
  f.scene.camera = { backdrop, tracks: { idle: [{ t: 0, pan: [0, 0], zoom: 1 }, { t: 4, pan: [0, 0], zoom: 1 }] } };
  f.put('compose.scene.json', f.scene);
  f.put('compose-out/compose-run.json', composeRunFixture(f.dir, f.load(), 1, f.scene));
  const modelSha = directionHash(readFileSync(join(f.dir, 'compose-out/check/build/skeleton.model.json')));
  const report = f.put('compose-out/scene.json', { ...f.report, spec: 'spine-parts-scene-report/2',
    camera: { backdrop, model_sha256: modelMatches ? modelSha : '0'.repeat(64) } });
  if (!modelMatches) {
    rejected(f, 'DIRECTION_COMPOSE_CAMERA_MODEL');
    return;
  }

  expect(f.publish().exit).toBe(0);
  const project = f.load();
  const ctx = { dir: f.dir, project, refusals: [], warnings: [] as Finding[] };
  checkDirections(ctx);
  expect(ctx.refusals).toEqual([]);
  expect(ctx.warnings).toContainEqual(expect.objectContaining({
    code: 'SCENE_CAMERA_CHOICE_MISSING', path: 'compose.scene.json',
  }));
  const doc = readDirection(f.dir, project, 2);
  const reportBinding = { path: 'outputs/v2/compose/scene.json', sha256: report.sha256 };
  const modelBinding = { path: 'outputs/v2/compose/check/build/skeleton.model.json', sha256: modelSha };
  expect(composeInventory(project, doc)).toEqual(expect.arrayContaining([reportBinding, modelBinding]));
  const path = prepareLiveManifest(f.dir, project, 2);
  const pub = await readPublished({ root: f.dir,
    record: { path: 'project.json', sha256: directionHash(readFileSync(join(f.dir, 'project.json'))) },
    result: { path, selector: { kind: 'post', version: 2, rigVersion: 1 } },
  });
  const direction = pub.files.find(file => file.path === 'evidence/direction/v2.json')!;
  const directionBytes = readFileSync(join(f.dir, direction.path));
  expect(direction.sha256).toBe(directionHash(directionBytes));
  expect(JSON.parse(directionBytes.toString())).toMatchObject({ compose: { report: reportBinding }, model: modelBinding });
  expect(pub.files).toContainEqual(modelBinding);
  appendFileSync(join(f.dir, reportBinding.path), '\n');
  expect(() => prepareLiveManifest(f.dir, project, 2)).toThrow(expect.objectContaining({ code: 'DIRECTION_COMPOSE_HASH' }));
});

test.each(['camera', 'timing'])('#1692 a missing numbered %s citation refuses the composed direction', field => {
  const f = fixture();
  delete (f.doc.citations as JsonObject)[field];
  rejected(f, 'DIRECTION_COMPOSE_SCHEMA');
});
