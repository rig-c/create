import { afterEach, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { objects, readDirection } from '../src/direction.ts';
import { composeRunFixture } from './direction-compose-fixture.ts';
import { directionCommand } from './clock.ts';
import type { JsonObject } from '../src/templates.ts';
import { cleanup, fixture, rejected, saveRun } from './direction-compose-test-fixture.ts';

afterEach(cleanup);

for (const [field, value] of [['extra', true], ['camera', {}], ['scene', {}]]) test(`DIRECTION_COMPOSE_SCHEMA rejects closed-document extra ${field}`, () => {
  const f = fixture(); f.doc[String(field)] = value; rejected(f, 'DIRECTION_COMPOSE_SCHEMA');
});

test('SCENE_ACCEPTANCE_STALE refuses an absent rig seal', () => {
  const f = fixture(); const p = f.load(); p.signoffs = objects(p.signoffs).filter(s => s.stage !== 'rig-review'); f.save(p); rejected(f, 'SCENE_ACCEPTANCE_STALE');
});

test('DIRECTION_COMPOSE_PLATE_UNREGISTERED refuses an unregistered plate', () => {
  const f = fixture(); const p = f.load(); p.inputs = []; f.save(p); rejected(f, 'DIRECTION_COMPOSE_PLATE_UNREGISTERED');
});

test('DIRECTION_COMPOSE_CHOICE_MISMATCH refuses order differing from the owner choice', () => {
  const f = fixture(); f.scene.order = ['front', 'actor', 'back']; f.put('compose.scene.json', f.scene);
  f.run = composeRunFixture(f.dir, f.load(), 1, f.scene); saveRun(f);
  rejected(f, 'DIRECTION_COMPOSE_CHOICE_MISMATCH');
});

test('COMPOSE_VALUE_INVALID refuses a plain-number scalar track key in the cited compose value', () => {
  const f = fixture();
  const p = f.load();
  const items = ((p.interview as JsonObject).post as JsonObject).items as JsonObject[];
  const composition = items.find(i => i.id === 'post_composition')!.guide as JsonObject;
  const choice = composition.choice as JsonObject;
  const setBinding = choice.set as JsonObject;
  const set = JSON.parse(readFileSync(join(f.dir, String(setBinding.path)), 'utf8')) as JsonObject;
  const badValue = structuredClone(f.value) as JsonObject;
  objects(objects(badValue.idle_tracks)[1]!.keys)[1]!.v = 6;
  objects(objects(set.asks)[0]!.options).find(o => o.id === 'keep')!.fragment = { compose: badValue };
  choice.set = f.put(String(setBinding.path), set);
  composition.value = { compose: badValue };
  f.save(p);
  rejected(f, 'COMPOSE_VALUE_INVALID');
});

test('DIRECTION_COMPOSE_PLACEMENT refuses a nonzero shift for the zero-shift scene', () => {
  const f = fixture(); objects(f.report.characters)[0]!.shift = [1, 0]; f.put('compose-out/scene.json', f.report); rejected(f, 'DIRECTION_COMPOSE_PLACEMENT');
});

test.each([
  { label: 'default scale', scale: undefined, shift: [9, 13] },
  { label: 'scale 1.5', scale: 1.5, shift: [24, -7] },
] as const)('direction@3 accepts an off-centre shift at $label', ({ scale, shift }) => {
  const f = fixture({ offset: [11, -5], scale, rigSize: [60, 40], shift: [...shift] });
  expect(f.publish().exit).toBe(0);
  expect(directionCommand(['check', '2', f.dir, '--json']).exit).toBe(0);
});

test.each([
  { axis: 'x', label: 'default scale', scale: undefined, expected: [9, 13], reported: [10, 13] },
  { axis: 'y', label: 'default scale', scale: undefined, expected: [9, 13], reported: [9, 14] },
  { axis: 'x', label: 'scale 1.5', scale: 1.5, expected: [24, -7], reported: [25, -7] },
] as const)('DIRECTION_COMPOSE_PLACEMENT refuses a one-pixel $axis shift mismatch at $label', ({ scale, expected, reported }) => {
  const f = fixture({ offset: [11, -5], scale, rigSize: [60, 40], shift: [...reported] });
  f.publish();
  expect(() => readDirection(f.dir, f.load(), 2, true)).toThrow(expect.objectContaining({
    code: 'DIRECTION_COMPOSE_PLACEMENT',
    message: expect.stringContaining(`outputs/v2/compose/scene.json.characters[0].shift: expected shift ${JSON.stringify(expected)} from the cited placement, reported ${JSON.stringify(reported)}`),
  }));
});

test('DIRECTION_COMPOSE_PLACEMENT refuses a report without rig_size', () => {
  const f = fixture();
  delete objects(f.report.characters)[0]!.rig_size;
  f.put('compose-out/scene.json', f.report);
  rejected(f, 'DIRECTION_COMPOSE_PLACEMENT');
});

test('DIRECTION_COMPOSE_PLACEMENT refuses a scene composed one pixel off the owner choice', () => {
  const f = fixture({ offset: [40, 0], rigSize: [64, 48], shift: [41, 0] });
  objects(f.scene.characters)[0]!.offset = [41, 0];
  objects(f.report.characters)[0]!.offset = [41, 0];
  f.put('compose.scene.json', f.scene);
  f.put('compose-out/scene.json', f.report);
  f.run = composeRunFixture(f.dir, f.load(), 1, f.scene);
  saveRun(f);
  rejected(f, 'DIRECTION_COMPOSE_PLACEMENT');
});

test('DIRECTION_COMPOSE_PLACEMENT refuses model stage differing from the cited canvas', () => {
  const f = fixture(); f.model.stage = { x: -64, y: 0, width: 128, height: 48 }; f.put('compose-out/check/build/skeleton.model.json', f.model); rejected(f, 'DIRECTION_COMPOSE_PLACEMENT');
});

for (const target of ['take', 'answer']) test(`DIRECTION_COMPOSE_LOOP refuses false ${target} without reading an idle loop field`, () => {
  const f = fixture();
  if (target === 'take') (f.doc.take as JsonObject).loop = false;
  else { const p = f.load(); const items = ((p.interview as JsonObject).post as JsonObject).items as JsonObject[]; ((items.find(i => i.id === 'post_timing')!.guide as JsonObject).value as JsonObject).loop = false; f.save(p); }
  rejected(f, 'DIRECTION_COMPOSE_LOOP');
});

for (const target of ['take', 'model', 'answer']) test(`DIRECTION_COMPOSE_DURATION refuses mismatched ${target}`, () => {
  const f = fixture();
  if (target === 'take') (f.doc.take as JsonObject).duration = 5;
  else if (target === 'model') { objects(f.model.animations)[0]!.duration = 5; f.put('compose-out/check/build/skeleton.model.json', f.model); }
  else { const p = f.load(); const items = ((p.interview as JsonObject).post as JsonObject).items as JsonObject[]; ((items.find(i => i.id === 'post_timing')!.guide as JsonObject).value as JsonObject).seconds = 5; f.save(p); }
  rejected(f, 'DIRECTION_COMPOSE_DURATION');
});

test('DIRECTION_COMPOSE_GREEN reads the producer refusal without recomputing it', () => {
  const f = fixture(); f.put('compose-out/check/check.json', { PASS: false, gate_spine_html_green: true }); rejected(f, 'DIRECTION_COMPOSE_GREEN');
});

test('DIRECTION_COMPOSE_RUN refuses a different producer run spec', () => {
  const f = fixture(); f.put('compose-out/compose-run.json', { spec: 'other/1' }); rejected(f, 'DIRECTION_COMPOSE_RUN');
});
