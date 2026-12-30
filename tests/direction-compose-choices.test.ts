import { afterEach, expect, test } from 'bun:test';
import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { objects, readDirection } from '../src/direction.ts';
import { composeScenePath } from '../src/direction-compose.ts';
import { composeRunFixture } from './direction-compose-fixture.ts';
import type { JsonObject } from '../src/templates.ts';
import { cleanup, fixture, rejected, saveRun } from './direction-compose-test-fixture.ts';

afterEach(cleanup);

for (const field of ['canvas', 'plates', 'character', 'tracks']) test(`DIRECTION_COMPOSE_CHOICE_MISMATCH binds the exact owner ${field}`, () => {
  const f = fixture();
  if (field === 'canvas') { f.scene.canvas = { width: 63, height: 48 }; f.report.canvas = f.scene.canvas; f.put('compose-out/scene.json', f.report); }
  if (field === 'plates') { objects(f.scene.plates)[0]!.at = [-1, 0]; objects(f.report.plates)[0]!.at = [-1, 0]; f.put('compose-out/scene.json', f.report); }
  if (field === 'character') { objects(f.scene.characters)[0]!.scale = 0.5; objects(f.report.characters)[0]!.scale = 0.5; f.put('compose-out/scene.json', f.report); }
  if (field === 'tracks') { const idle = (f.scene.animations as JsonObject).idle as JsonObject; objects(objects(idle.tracks)[0]!.keys)[1]!.v = [4, 0]; }
  f.put('compose.scene.json', f.scene);
  f.run = composeRunFixture(f.dir, f.load(), 1, f.scene); saveRun(f);
  expect(() => {
    f.publish();
    return readDirection(f.dir, f.load(), 2, true);
  }).toThrow(expect.objectContaining({
    code: 'DIRECTION_COMPOSE_CHOICE_MISMATCH',
    message: expect.stringMatching(/keep.*evidence\/scene-choice-1\.json/),
  }));
});

test('DIRECTION_COMPOSE_CITATION refuses composition words outside the recorded choice', () => {
  const f = fixture(); ((f.doc.citations as JsonObject).composition as JsonObject).quote = 'Unrecorded words'; rejected(f, 'DIRECTION_COMPOSE_CITATION');
});

test('SCENE_CHOICE_MISSING refuses unchosen composition values even when the text matches', () => {
  const f = fixture(); const p = f.load(); const items = ((p.interview as JsonObject).post as JsonObject).items as JsonObject[];
  delete (items.find(i => i.id === 'post_composition')!.guide as JsonObject).choice; f.save(p); rejected(f, 'SCENE_CHOICE_MISSING');
});

test('direction@3 accepts a resolved delegated composition through the existing authority reader', () => {
  const f = fixture(); const p = f.load(); const items = ((p.interview as JsonObject).post as JsonObject).items as JsonObject[];
  const answer = items.find(i => i.id === 'post_composition')!.guide as JsonObject; const choice = answer.choice as JsonObject;
  const set = JSON.parse(readFileSync(join(f.dir, String((choice.set as JsonObject).path)), 'utf8')) as JsonObject;
  const option = objects(objects(set.asks)[0]!.options).find(o => o.id === 'auto')!;
  const shown = { label: option.label!, effect: option.effect! };
  choice.set = f.put(String((choice.set as JsonObject).path), set); choice.picks = [{ ask: 'post_composition', option_id: 'auto', shown }];
  answer.delegated = true; answer.asks = [{ id: 'post_composition', state: 'delegated' }]; answer.verbatim = `${shown.label}\n${shown.effect}`; delete answer.value;
  answer.agent_decision = { by: 'agent', at: answer.at!, reasoning: 'Use the synthetic two-plate composition.', value: { compose: f.value }, fragments: [{ ask: 'post_composition', fragment: { compose: f.value } }] };
  ((f.doc.citations as JsonObject).composition as JsonObject) = { guide: 'post_composition', asks: ['post_composition'], delegated: true };
  f.save(p); expect(f.publish().exit).toBe(0);
  expect(() => readDirection(f.dir, f.load(), 2, true)).not.toThrow();
});

test('DIRECTION_COMPOSE_HASH detects changed frozen model bytes at check', () => {
  const f = fixture(); f.publish(); f.put('outputs/v2/compose/check/build/skeleton.model.json', 'changed');
  expect(() => readDirection(f.dir, f.load(), 2)).toThrow(expect.objectContaining({ code: 'DIRECTION_COMPOSE_HASH' }));
});

test('DIRECTION_COMPOSE_FILE detects a missing compose scene input at check', () => {
  const f = fixture(); f.publish(); rmSync(join(f.dir, composeScenePath(2)));
  expect(() => readDirection(f.dir, f.load(), 2)).toThrow(expect.objectContaining({ code: 'DIRECTION_COMPOSE_FILE' }));
});

test('DIRECTION_COMPOSE_INVENTORY binds atlas and pages as well as the model', () => {
  const f = fixture(); f.publish(); const p = f.load(); const post = objects(p.versions).find(v => v.n === 2)!;
  post.outputs = objects(post.outputs).filter(o => o.path !== 'outputs/v2/compose/check/build/page.png'); f.save(p);
  expect(() => readDirection(f.dir, p, 2)).toThrow(expect.objectContaining({ code: 'DIRECTION_COMPOSE_INVENTORY' }));
});
