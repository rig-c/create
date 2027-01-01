import { expect } from 'bun:test';
import { cpSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DIRECTION_SCENE_SPEC, directionHash, objects, validateDirectionCitations } from '../src/direction.ts';
import { currentScene, sceneReference } from '../src/scene.ts';
import { reviewPackageHash } from '../src/signoff-target.ts';
import type { JsonObject } from '../src/templates.ts';
import { TEST_NOW, checkProject, advanceCommand, directionCommand, planCommand, signoffCommand, testClock } from './clock.ts';
import { setup, refuses, checked } from './direction-retained-fixture.ts';
import { plantLegacyReopen } from './fixtures.ts';
import { seedRetainedDirectionPost, seedRetainedReviewPackage, seedRetainedScene } from './numbered-seed.ts';
import { sceneFixture } from './scene-fixture.ts';

/** A reopen of the filled example to post or post-interview voids its direction-review sign-off and acceptance (#220). */
const POST_LAPSES = [['REOPEN_SIGNOFF_LAPSED', 'signoffs[10]'], ['REOPEN_VERDICT_LAPSED', 'versions[v4].verdicts[0]']];

export async function checkSeededDocument() {
  const { fixture } = await import('./fixtures.ts');
  const { collectItems } = await import('../src/check.ts');
  const dir = fixture(() => {}, 'example-numbered/example-project.json');
  testClock.set(TEST_NOW);
  writeFileSync(join(dir, 'words.txt'), 'Revisit the synthetic post.');
  plantLegacyReopen(dir, 'post', { by: 'user', wordsFile: join(dir, 'words.txt') });
  testClock.set(TEST_NOW + 60 * 60_000);
  directionCommand(['--adopt', dir]);
  const p = JSON.parse(readFileSync(join(dir, 'project.json'), 'utf8')) as JsonObject;
  const f = setup();
  testClock.set(TEST_NOW + 70 * 60_000);
  const doc = f.doc;
  doc.rig = { version: 2, model: { path: 'derived/review/v2/out/check/build/skeleton.model.json', sha256: directionHash(readFileSync(join(dir, 'derived/review/v2/out/check/build/skeleton.model.json'))) } };
  doc.schema = DIRECTION_SCENE_SPEC;
  doc.scene = sceneReference(currentScene(p)!);
  const items = collectItems(p, { collection: null });
  for (const [section, id] of [['camera', 'camera_depth'], ['timing', 'post_timing']]) {
    const item = items.find(i => i.id === id)!;
    (doc.citations as JsonObject)[section!] = { guide: id!, asks: [id!], quote: (item.raw as JsonObject).verbatim as string };
  }
  writeFileSync(join(dir, 'evidence/input-direction.json'), JSON.stringify(doc));
  seedRetainedDirectionPost(['write', '5', dir, '--file', 'evidence/input-direction.json', '--rig', '2'], testClock.now());
  const report = checkProject(dir);
  expect(report.refusals).toEqual([]);
  expect(report.warnings.map(w => [w.code, w.path])).toEqual(POST_LAPSES);
  expect(seedRetainedReviewPackage(['2', dir, '--config', 'evidence/v2/review-config.json', '--from', 'outputs/v2/out']).exit).toBe(0);
  writeFileSync(join(dir, 'derived/review/v2/out/check/build/skeleton.model.json'), 'changed compiled input');
  expect(checked(dir)).toContain('SCENE_MODEL_MISMATCH');
  writeFileSync(join(dir, 'evidence/direction/v5.json'), 'changed direction bytes');
  expect(checked(dir)).toContain('DIRECTION_HASH');
}

export async function checkFixedCameraProject() {
  const { fixture } = await import('./fixtures.ts');
  const { collectItems } = await import('../src/check.ts');
  const dir = fixture(() => {}, 'example-numbered/example-project.json');
  testClock.set(TEST_NOW);
  writeFileSync(join(dir, 'words.txt'), 'Revisit the synthetic post answers.');
  plantLegacyReopen(dir, 'post-interview', { by: 'user', wordsFile: join(dir, 'words.txt') });
  const changed = JSON.parse(readFileSync(join(dir, 'project.json'), 'utf8')) as JsonObject;
  const camera = objects(((changed.interview as JsonObject).post as JsonObject).items).find(i => i.id === 'camera_depth')!;
  camera.history = [...objects(camera.history), camera.guide as JsonObject];
  camera.guide = { not_applicable: true, because: 'No camera motion requested', verbatim: 'Keep the view fixed.', by: 'user', at: new Date(TEST_NOW + 60 * 60_000).toISOString() };
  writeFileSync(join(dir, 'project.json'), JSON.stringify(changed));
  const plan = changed.plan as JsonObject;
  const step = objects(plan.steps).find(candidate => candidate.id === 'camera')!;
  testClock.set(TEST_NOW + 60 * 60_000 + 1_000);
  expect(planCommand(['remove', 'camera', dir, '--by', 'agent']).exit).toBe(0);
  testClock.set(testClock.now() + 1_000);
  expect(planCommand(['add', 'camera', dir, '--by', 'agent', '--phase', String(step.phase), '--order', String(step.order),
    '--does', String(step.does), '--produces', String(step.produces), '--rests-on', (step.rests_on as string[]).join(','),
    '--bar', String(step.bar)]).exit).toBe(0);
  const replaced = (JSON.parse(readFileSync(join(dir, 'project.json'), 'utf8')) as JsonObject).plan as JsonObject;
  expect(replaced.replaced).toEqual([...objects(plan.replaced), expect.objectContaining({ step, action: 'removed' })]);
  testClock.set(TEST_NOW + 24 * 60 * 60_000);
  signoffCommand(['post-interview', dir, '--by', 'user', '--verbatim-file', join(dir, 'words.txt')]);
  expect(advanceCommand(['direction', dir]).exit).toBe(0);
  testClock.set(TEST_NOW + 48 * 60 * 60_000);
  directionCommand(['--adopt', dir]);
  const p = JSON.parse(readFileSync(join(dir, 'project.json'), 'utf8')) as JsonObject;
  const f = setup();
  testClock.set(TEST_NOW + 48 * 60 * 60_000 + 10 * 60_000);
  const doc = f.doc;
  doc.rig = { version: 2, model: { path: 'derived/review/v2/out/check/build/skeleton.model.json', sha256: directionHash(readFileSync(join(dir, 'derived/review/v2/out/check/build/skeleton.model.json'))) } };
  (doc.camera as JsonObject).keys = [objects((doc.camera as JsonObject).keys)[0]!];
  doc.schema = DIRECTION_SCENE_SPEC;
  doc.scene = sceneReference(currentScene(p)!);
  const items = collectItems(p, { collection: null });
  for (const [section, id] of [['camera', 'camera_depth'], ['timing', 'post_timing']]) {
    const item = items.find(i => i.id === id)!;
    (doc.citations as JsonObject)[section!] = { guide: id!, asks: [id!], quote: (item.raw as JsonObject).verbatim as string };
  }
  const input = join(dir, 'evidence/input-direction.json');
  writeFileSync(input, JSON.stringify(doc));
  expect(seedRetainedDirectionPost(['write', '5', dir, '--file', 'evidence/input-direction.json', '--rig', '2'], testClock.now()).exit).toBe(0);
  expect(existsSync(join(dir, 'evidence/direction/v5.json'))).toBe(true);
  const report = checkProject(dir);
  expect(report.refusals).toEqual([]);
  expect(report.ok).toBe(true);
  expect(report.warnings.map(w => [w.code, w.path])).toEqual(POST_LAPSES);
  ((doc.camera as JsonObject).keys as JsonObject[]).push({ time: 4, box: { x: 0, y: 0, width: 10, height: 10 }, easing: 'hold' });
  refuses('DIRECTION_CITATION', () => validateDirectionCitations(dir, JSON.parse(readFileSync(join(dir, 'project.json'), 'utf8')) as JsonObject, doc, true));
}

export function preserveLegacyAcceptances() {
  const f = sceneFixture();
  const p = f.load();
  const legacy = { ...objects(p.versions)[0]!, n: 3, at: '2026-11-02T08:00:00Z', verdicts: [{ review: 'direction-review', verdict: 'accepted', by: 'user', at: '2026-11-02T09:00:00Z', verbatim: 'Accept the synthetic legacy rig' }] };
  const laterLegacy = structuredClone(legacy);
  laterLegacy.n = 5;
  laterLegacy.at = '2026-11-03T08:00:00Z';
  laterLegacy.verdicts[0]!.at = '2026-11-03T09:00:00Z';
  const rig = structuredClone(objects(p.versions)[0]!);
  rig.n = 15;
  p.versions = [legacy, laterLegacy, rig];
  const approval = objects(p.signoffs).find(v => v.stage === 'rig-review')!;
  approval.target = { version: 15, verdict: 'versions[2].verdicts[0]', review_package: { path: 'versions[2].review_package', sha256: reviewPackageHash(rig.review_package as JsonObject) } };
  f.save(p);
  cpSync(join(f.dir, 'derived/review/v1'), join(f.dir, 'derived/review/v15'), { recursive: true });
  const sceneArgs = f.args();
  sceneArgs[sceneArgs.indexOf('--rig') + 1] = '15';
  expect(seedRetainedScene(sceneArgs, testClock.now()).exit).toBe(0);
  f.doc.schema = DIRECTION_SCENE_SPEC;
  f.doc.scene = sceneReference(currentScene(f.load())!);
  (f.doc.rig as JsonObject).model = { ...f.modelBinding, path: 'derived/review/v15/out/check/build/skeleton.model.json' };
  (f.doc.rig as JsonObject).version = 15;
  writeFileSync(join(f.dir, 'evidence/input.json'), JSON.stringify(f.doc));
  expect(seedRetainedDirectionPost(['write', '16', f.dir, '--file', 'evidence/input.json', '--rig', '15'], testClock.now()).exit).toBe(0);
  expect(objects(f.load().versions).slice(0, 3)).toEqual([legacy, laterLegacy, rig]);
  expect(checked(f.dir)).toEqual([]);
}
